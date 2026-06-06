/**
 * validatePhase3BillingPaths
 *
 * Finds real residents with:
 *  - A calendar_based (Private Pay) profile with a transfer before the next billing period
 *  - A usage_based (MasterCare/etc) profile with a transfer inside a billed period
 *
 * For each, runs the exact same logic as recurringBillingRun (both paths) in DRY-RUN mode
 * (no invoices created). Then checks existing invoices for idempotency.
 *
 * Returns real system output only.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function parseLocalDate(s) { const [y,m,d]=s.split('-').map(Number); return new Date(y,m-1,d); }
function toLocalDateStr(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function daysBetweenInclusive(a,b) { return Math.floor((b-a)/(86400000))+1; }
function getLastDayOfMonth(y,m) { return new Date(y,m,0).getDate(); }

function computeCalendarPeriod(nextInvoiceDateStr, frequency, isReverse) {
  const [y,m,d] = nextInvoiceDateStr.split('-').map(Number);
  if (!isReverse) {
    let nm=m+1,ny=y; if(nm>12){nm=1;ny++;}
    if (frequency==='semi_monthly') {
      if(d<=15) return {ps:new Date(y,m-1,16),pe:new Date(y,m-1,getLastDayOfMonth(y,m))};
      return {ps:new Date(ny,nm-1,1),pe:new Date(ny,nm-1,15)};
    }
    const ld=getLastDayOfMonth(ny,nm);
    return {ps:new Date(ny,nm-1,1),pe:new Date(ny,nm-1,ld)};
  }
  const pe=new Date(y,m-1,d);
  const ps=frequency==='semi_monthly'?(d<=15?new Date(y,m-1,1):new Date(y,m-1,16)):new Date(y,m-1,1);
  return {ps,pe};
}

// ── CALENDAR_BASED: assignment active on period_start ─────────────────────────
function resolveCalendarFacility(assignments, periodStartStr, bedMap, roomMap, facilityMap, fallbackFacilityId) {
  const pStart = parseLocalDate(periodStartStr);
  const active = assignments
    .filter(a => {
      const aS = parseLocalDate(a.start_date);
      const aE = a.end_date ? parseLocalDate(a.end_date) : null;
      return aS <= pStart && (aE === null || aE >= pStart);
    })
    .sort((a,b)=>new Date(b.start_date)-new Date(a.start_date));
  if (active.length>0) {
    const bed=bedMap[active[0].bed_id]; const room=bed?roomMap[bed.room_id]:null;
    const fac=room?facilityMap[room.facility_id]:null;
    if(fac) return {facility_id:fac.id, facility_name:fac.name, assignment_id:active[0].id, assignment_start:active[0].start_date};
  }
  const fb=facilityMap[fallbackFacilityId];
  return {facility_id:fallbackFacilityId||'unknown',facility_name:fb?.name||'Unknown (fallback)',assignment_id:null,assignment_start:null};
}

// ── USAGE_BASED: derive segments within period ────────────────────────────────
function deriveSegments(assignments, pStartStr, pEndStr, fallbackId, facilityMap, bedMap, roomMap) {
  const pS=parseLocalDate(pStartStr), pE=parseLocalDate(pEndStr);
  assignments.sort((a,b)=>new Date(a.start_date)-new Date(b.start_date));
  const segs=[];
  let cur=new Date(pS);
  for (const a of assignments) {
    const aS=parseLocalDate(a.start_date);
    const aE=a.end_date?parseLocalDate(a.end_date):null;
    if(cur<aS&&cur<=pE) {
      const gE=new Date(Math.min(new Date(aS.getTime()-86400000).getTime(),pE.getTime()));
      if(cur<=gE) {
        const fb=facilityMap[fallbackId];
        segs.push({facility_id:fallbackId||'unknown',facility_name:fb?.name||'Unknown',period_start:toLocalDateStr(cur),period_end:toLocalDateStr(gE),days:daysBetweenInclusive(cur,gE),is_gap:true});
        cur=new Date(aS);
      }
    }
    const sS=new Date(Math.max(aS.getTime(),cur.getTime()));
    const sE=aE?new Date(Math.min(aE.getTime(),pE.getTime())):new Date(pE);
    if(sS<=pE&&sS<=sE) {
      const bed=bedMap[a.bed_id]; const room=bed?roomMap[bed.room_id]:null; const fac=room?facilityMap[room.facility_id]:null;
      segs.push({facility_id:fac?.id||'unknown',facility_name:fac?.name||'Unknown',period_start:toLocalDateStr(sS),period_end:toLocalDateStr(sE),days:daysBetweenInclusive(sS,sE),is_gap:false,assignment_id:a.id,assignment_start:a.start_date,assignment_end:a.end_date||null});
      cur=new Date(sE.getTime()+86400000);
    }
  }
  if(cur<=pE) {
    const fb=facilityMap[fallbackId];
    segs.push({facility_id:fallbackId||'unknown',facility_name:fb?.name||'Unknown',period_start:toLocalDateStr(cur),period_end:toLocalDateStr(pE),days:daysBetweenInclusive(cur,pE),is_gap:true});
  }
  return segs;
}

// ── Hold adjustment using hold_adjustment_type ────────────────────────────────
function applyHold(seg, holds, holdAdjType, dailyRate) {
  const base=Math.round(dailyRate*seg.days*100)/100;
  if(!holdAdjType||holdAdjType==='none') return {base,adjusted:base,days:seg.days,wasAdjusted:false,notes:null};
  const sS=parseLocalDate(seg.period_start);
  const sE=new Date(parseLocalDate(seg.period_end).getTime()+86400000);
  const overlapping=(holds||[]).filter(h=>{
    const hs=new Date(h.hold_start); const he=h.hold_end?new Date(h.hold_end):new Date();
    if(holdAdjType==='hospitalization_only'&&!['admitted_hospital','discharged_snf'].includes(h.hold_reason)) return false;
    return hs<sE&&he>sS;
  });
  if(!overlapping.length) return {base,adjusted:base,days:seg.days,wasAdjusted:false,notes:null};
  const msBase=seg.days*86400000;
  if(holdAdjType==='recuperative_rules') {
    let ded=0;
    for(const h of overlapping){
      const hs=new Date(h.hold_start),he=h.hold_end?new Date(h.hold_end):new Date();
      const clS=new Date(Math.max(hs.getTime(),sS.getTime())),clE=new Date(Math.min(he.getTime(),sE.getTime()));
      const cutoff=new Date(hs.getTime()+86400000);
      const uS=new Date(Math.max(cutoff.getTime(),clS.getTime()));
      if(uS<clE) ded+=clE-uS;
    }
    const adjMs=Math.max(0,msBase-ded);
    const adjDays=Math.round((adjMs/86400000)*100)/100;
    const adjAmt=Math.round(dailyRate*adjDays*100)/100;
    return {base,adjusted:adjAmt,days:adjDays,wasAdjusted:Math.abs(adjAmt-base)>0.01,notes:`Recuperative rules: ${overlapping.map(h=>h.hold_reason).join(',')} — first 24h billed, remainder $0`};
  }
  if(holdAdjType==='long_term_rules') {
    let adjMs=msBase;
    for(const h of overlapping){
      const hs=new Date(h.hold_start),he=h.hold_end?new Date(h.hold_end):new Date();
      const clS=new Date(Math.max(hs.getTime(),sS.getTime())),clE=new Date(Math.min(he.getTime(),sE.getTime()));
      const t1=new Date(hs.getTime()+15*86400000),t2=new Date(hs.getTime()+31*86400000);
      const clip=(a,b)=>Math.max(0,Math.min(b.getTime(),clE.getTime())-Math.max(a.getTime(),clS.getTime()));
      adjMs-=clip(t1,t2)*0.5; adjMs-=clip(t2,clE);
    }
    const adjDays=Math.round((Math.max(0,adjMs/86400000))*100)/100;
    const adjAmt=Math.round(dailyRate*adjDays*100)/100;
    return {base,adjusted:adjAmt,days:adjDays,wasAdjusted:Math.abs(adjAmt-base)>0.01,notes:`Long-term rules: ${overlapping.map(h=>h.hold_reason).join(',')} — 100% d0–15, 50% d15–31, $0 after`};
  }
  return {base,adjusted:base,days:seg.days,wasAdjusted:false,notes:`hold_adjustment_type=${holdAdjType} — no adjustment applied in simulation`};
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Load all the data we need
    const [allProfiles, allAliases, allResidents, allAssignments, allBeds, allRooms, allFacilities, allHolds, allInvoices] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.filter({ status: 'active', billing_active: true }),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.Resident.list('-created_date', 500),
      base44.asServiceRole.entities.Assignment.filter({ status: { $in: ['active','completed'] } }),
      base44.asServiceRole.entities.Bed.list(),
      base44.asServiceRole.entities.Room.list(),
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.ResidentHoldEvent.filter({ status: { $in: ['active','returned'] } }),
      base44.asServiceRole.entities.AccountingInvoice.filter({ status: { $nin: ['void'] }, invoice_type: 'standard' }),
    ]);

    const aliasMap = Object.fromEntries(allAliases.map(a=>[a.id,a]));
    const residentMap = Object.fromEntries(allResidents.map(r=>[r.id,r]));
    const facilityMap = Object.fromEntries(allFacilities.map(f=>[f.id,f]));
    const bedMap = Object.fromEntries(allBeds.map(b=>[b.id,b]));
    const roomMap = Object.fromEntries(allRooms.map(r=>[r.id,r]));

    // Index assignments and holds by resident
    const assignsByResident = {};
    for(const a of allAssignments){
      if(!assignsByResident[a.resident_id]) assignsByResident[a.resident_id]=[];
      assignsByResident[a.resident_id].push(a);
    }
    const holdsByResident = {};
    for(const h of allHolds){
      if(!holdsByResident[h.resident_id]) holdsByResident[h.resident_id]=[];
      holdsByResident[h.resident_id].push(h);
    }

    // ── Find a resident with a TRANSFER (multiple completed+active assignments) ──
    // that has both calendar_based and/or usage_based profiles with recurring_enabled
    const recurringProfiles = allProfiles.filter(p=>p.recurring_enabled&&p.next_invoice_date&&p.payer_alias_id);

    // Group recurring profiles by resident
    const profilesByResident = {};
    for(const p of recurringProfiles){
      if(!profilesByResident[p.resident_id]) profilesByResident[p.resident_id]=[];
      profilesByResident[p.resident_id].push(p);
    }

    // Score residents by transfer activity (more assignments = more interesting)
    const residentScores = [];
    for(const [residentId, profiles] of Object.entries(profilesByResident)){
      const resident = residentMap[residentId];
      if(!resident) continue;
      const assigns = assignsByResident[residentId]||[];
      // Skip only if no assignments at all (cannot resolve facility/LLC)
      if(assigns.length === 0) continue;
      const hasTransfer = assigns.length >= 2;
      const calProfiles = profiles.filter(p=>aliasMap[p.payer_alias_id]?.billing_type==='calendar_based');
      const usageProfiles = profiles.filter(p=>aliasMap[p.payer_alias_id]?.billing_type==='usage_based'||!aliasMap[p.payer_alias_id]?.billing_type);
      residentScores.push({ residentId, resident, profiles, assigns, hasTransfer, calProfiles, usageProfiles, score: (hasTransfer?10:0)+(calProfiles.length*3)+(usageProfiles.length*2) });
    }
    residentScores.sort((a,b)=>b.score-a.score);

    // Pick best candidates for calendar_based and usage_based
    const calCandidate = residentScores.find(r=>r.calProfiles.length>0);
    const usageCandidate = residentScores.find(r=>r.usageProfiles.length>0);

    // ── Helper: resolve bed→room→facility chain ──
    function getFacilityForBed(bedId) {
      const bed=bedMap[bedId]; const room=bed?roomMap[bed.room_id]:null; return room?facilityMap[room.facility_id]:null;
    }

    const results = { validation_date: new Date().toISOString(), calendar_based: null, usage_based: null };

    // ────────────────────────────────────────────────────────────────────────────
    // CALENDAR_BASED VALIDATION
    // ────────────────────────────────────────────────────────────────────────────
    if (calCandidate) {
      const { residentId, resident, assigns, calProfiles } = calCandidate;
      const profile = calProfiles[0];
      const alias = aliasMap[profile.payer_alias_id];
      const isReverse = alias.billing_period_direction === 'reverse';
      const frequency = profile.recurring_frequency || 'monthly';
      const { ps, pe } = computeCalendarPeriod(profile.next_invoice_date, frequency, isReverse);
      const periodStartStr = toLocalDateStr(ps);
      const periodEndStr = toLocalDateStr(pe);
      const totalDays = daysBetweenInclusive(ps, pe);
      const dailyRate = profile.rate_type==='daily' ? profile.rate_amount : (profile.rate_amount/30);
      const fullAmount = Math.round(dailyRate*totalDays*100)/100;

      // Resolve facility from assignment active on period_start
      const facilityResolution = resolveCalendarFacility(assigns, periodStartStr, bedMap, roomMap, facilityMap, resident.assigned_facility_id);

      // All assignment history for context
      const assignmentHistory = assigns.map(a=>{
        const fac=getFacilityForBed(a.bed_id);
        return {assignment_id:a.id,start_date:a.start_date,end_date:a.end_date||'(active)',status:a.status,facility_id:fac?.id||'?',facility_name:fac?.name||'?'};
      }).sort((a,b)=>a.start_date.localeCompare(b.start_date));

      // Idempotency check: does this invoice already exist?
      const existingInvoices = allInvoices.filter(i=>i.billing_profile_id===profile.id&&i.period_start===periodStartStr&&i.period_end===periodEndStr);

      // LLC derived from resolved facility (assignment→facility chain), NOT from resident.llc_id
      const calLlcId = facilityMap[facilityResolution.facility_id]?.llc_id || null;

      results.calendar_based = {
        resident: { id: residentId, name: `${resident.first_name} ${resident.last_name}`, assigned_facility: facilityMap[resident.assigned_facility_id]?.name||resident.assigned_facility_id },
        payer_alias_config: { id: alias.id, alias: alias.alias, canonical: alias.canonical, billing_type: alias.billing_type, prepaid: alias.prepaid, proration_allowed: alias.proration_allowed, hold_adjustment_type: alias.hold_adjustment_type },
        billing_profile: { id: profile.id, rate_type: profile.rate_type, rate_amount: profile.rate_amount, daily_rate: Math.round(dailyRate*100)/100, recurring_frequency: frequency, next_invoice_date: profile.next_invoice_date },
        period: { period_start: periodStartStr, period_end: periodEndStr, total_days: totalDays },
        facility_resolution: facilityResolution,
        invoice_preview: { facility_id: facilityResolution.facility_id, facility_name: facilityResolution.facility_name, llc_id: calLlcId, amount: fullAmount, split: false, prorated: false, hold_adjusted: false, note: 'Full calendar period, facility from assignment active on period_start. LLC derived from facility.llc_id.' },
        assignment_history: assignmentHistory,
        idempotency_check: { existing_invoices_for_this_period: existingInvoices.length, existing_invoice_numbers: existingInvoices.map(i=>i.number), would_skip: existingInvoices.length > 0 },
      };
    } else {
      results.calendar_based = { error: 'No resident found with calendar_based profile and recurring billing enabled' };
    }

    // ────────────────────────────────────────────────────────────────────────────
    // USAGE_BASED VALIDATION — specifically requires a transfer INSIDE the billing window
    // (two assignment segments both contributing days within the same period)
    // ────────────────────────────────────────────────────────────────────────────

    // Find a usage_based candidate whose assignments produce ≥2 real (non-gap) segments in the period
    let usageSplitCandidate = null;
    let usageSplitProfile = null;
    let usageSplitAlias = null;
    let usageSplitPeriodStart = null;
    let usageSplitPeriodEnd = null;
    let usageSplitSegments = null;

    for (const candidate of residentScores.filter(r=>r.usageProfiles.length>0)) {
      const { residentId, resident, assigns, usageProfiles } = candidate;
      for (const profile of usageProfiles) {
        const alias = aliasMap[profile.payer_alias_id];
        if (!alias) continue;
        const isReverse = alias.billing_period_direction === 'reverse';
        const frequency = profile.recurring_frequency || 'monthly';
        const { ps, pe } = computeCalendarPeriod(profile.next_invoice_date, frequency, isReverse);
        const pStartStr = toLocalDateStr(ps);
        const pEndStr = toLocalDateStr(pe);

        const segs = deriveSegments(assigns, pStartStr, pEndStr, null, facilityMap, bedMap, roomMap);
        const realSegs = segs.filter(s => !s.is_gap);

        // We need ≥2 real segments from different facilities within this single period
        const uniqueFacilities = new Set(realSegs.map(s => s.facility_id));
        if (realSegs.length >= 2 && uniqueFacilities.size >= 2) {
          usageSplitCandidate = candidate;
          usageSplitProfile = profile;
          usageSplitAlias = alias;
          usageSplitPeriodStart = pStartStr;
          usageSplitPeriodEnd = pEndStr;
          usageSplitSegments = segs;
          break;
        }
      }
      if (usageSplitCandidate) break;
    }

    // If no real-transfer candidate found, fall back to best usage candidate (single segment)
    if (!usageSplitCandidate && usageCandidate) {
      const { usageProfiles } = usageCandidate;
      const profile = usageProfiles[0];
      const alias = aliasMap[profile.payer_alias_id];
      const isReverse = alias.billing_period_direction === 'reverse';
      const frequency = profile.recurring_frequency || 'monthly';
      const { ps, pe } = computeCalendarPeriod(profile.next_invoice_date, frequency, isReverse);
      usageSplitCandidate = usageCandidate;
      usageSplitProfile = profile;
      usageSplitAlias = alias;
      usageSplitPeriodStart = toLocalDateStr(ps);
      usageSplitPeriodEnd = toLocalDateStr(pe);
      usageSplitSegments = deriveSegments(usageCandidate.assigns, usageSplitPeriodStart, usageSplitPeriodEnd, null, facilityMap, bedMap, roomMap);
    }

    if (usageSplitCandidate) {
      const { residentId, resident, assigns } = usageSplitCandidate;
      const profile = usageSplitProfile;
      const alias = usageSplitAlias;
      const periodStartStr = usageSplitPeriodStart;
      const periodEndStr = usageSplitPeriodEnd;
      const segments = usageSplitSegments;
      const dailyRate = profile.rate_type==='daily' ? profile.rate_amount : (profile.rate_amount/30);
      const residentHolds = holdsByResident[residentId]||[];
      const holdAdjType = alias.hold_adjustment_type || 'none';
      const prorateAllowed = alias.proration_allowed !== false;

      const totalPeriodDays = daysBetweenInclusive(parseLocalDate(periodStartStr), parseLocalDate(periodEndStr));

      const segmentResults = segments.map((seg, idx)=>{
        const holdAdj = prorateAllowed
          ? applyHold(seg, residentHolds, holdAdjType, dailyRate)
          : { base: Math.round(dailyRate*seg.days*100)/100, adjusted: Math.round(dailyRate*seg.days*100)/100, days: seg.days, wasAdjusted: false, notes: null };
        const existingForSeg = allInvoices.filter(i=>i.billing_profile_id===profile.id&&i.period_start===seg.period_start&&i.period_end===seg.period_end);
        const segLlcId = facilityMap[seg.facility_id]?.llc_id || null;
        return {
          segment_index: idx + 1,
          ...seg,
          llc_id: segLlcId,
          daily_rate: Math.round(dailyRate*100)/100,
          base_amount: holdAdj.base,
          adjusted_amount: holdAdj.adjusted,
          hold_adjusted: holdAdj.wasAdjusted,
          hold_notes: holdAdj.notes,
          proration_check: `${seg.days} of ${totalPeriodDays} days = ${Math.round(seg.days/totalPeriodDays*10000)/100}%`,
          idempotency: { existing: existingForSeg.length, would_skip: existingForSeg.length>0 },
        };
      });

      const totalBase = Math.round(segmentResults.reduce((s,sg)=>s+sg.base_amount,0)*100)/100;
      const totalAdjusted = Math.round(segmentResults.reduce((s,sg)=>s+sg.adjusted_amount,0)*100)/100;
      const totalSegDays = segmentResults.reduce((s,sg)=>s+sg.days,0);

      // ── Continuity checks ──────────────────────────────────────────────────
      const continuityChecks = [];
      for (let i=1; i<segments.length; i++) {
        const prevEnd = parseLocalDate(segments[i-1].period_end);
        const currStart = parseLocalDate(segments[i].period_start);
        const expectedNext = new Date(prevEnd.getTime()+86400000);
        const diffDays = Math.round((currStart - expectedNext) / 86400000);
        continuityChecks.push({
          between: `segment ${i} → segment ${i+1}`,
          prev_end: segments[i-1].period_end,
          next_start: segments[i].period_start,
          gap_days: diffDays,
          status: diffDays === 0 ? '✅ contiguous' : diffDays < 0 ? '❌ overlap' : `❌ gap of ${diffDays} day(s)`,
        });
      }
      const allContiguous = continuityChecks.every(c=>c.gap_days===0);

      const assignmentHistory = assigns.map(a=>{
        const fac=getFacilityForBed(a.bed_id);
        return {assignment_id:a.id,start_date:a.start_date,end_date:a.end_date||'(active)',status:a.status,facility_id:fac?.id||'?',facility_name:fac?.name||'?',llc_id:fac?.llc_id||'?'};
      }).sort((a,b)=>a.start_date.localeCompare(b.start_date));

      const transfersInsidePeriod = assigns.filter(a => {
        if (!a.end_date) return false;
        return a.end_date >= periodStartStr && a.end_date <= periodEndStr;
      }).map(a => ({
        assignment_id: a.id,
        transfer_date: a.end_date,
        old_facility: getFacilityForBed(a.bed_id)?.name || '?',
      }));

      const hasRealSplit = segmentResults.filter(s=>!s.is_gap).length >= 2 &&
        new Set(segmentResults.filter(s=>!s.is_gap).map(s=>s.facility_id)).size >= 2;

      // Per-segment LLC is derived from segment.facility_id → facilityMap.llc_id (never from resident)
      results.usage_based = {
        validation_type: hasRealSplit ? 'transfer_inside_period' : 'single_segment_no_transfer',
        resident: { id: residentId, name: `${resident.first_name} ${resident.last_name}` },
        payer_alias_config: { id: alias.id, alias: alias.alias, canonical: alias.canonical, billing_type: alias.billing_type||'usage_based', proration_allowed: alias.proration_allowed, hold_adjustment_type: holdAdjType },
        billing_profile: { id: profile.id, rate_type: profile.rate_type, rate_amount: profile.rate_amount, daily_rate: Math.round(dailyRate*100)/100, recurring_frequency: profile.recurring_frequency||'monthly', next_invoice_date: profile.next_invoice_date },
        period: { period_start: periodStartStr, period_end: periodEndStr, total_days: totalPeriodDays },
        transfers_inside_period: transfersInsidePeriod,
        holds_in_period: residentHolds.map(h=>({reason:h.hold_reason,start:h.hold_start,end:h.hold_end||'(active)'})),
        assignment_history: assignmentHistory,
        segments: segmentResults,
        totals: {
          segment_count: segments.length,
          real_segments: segmentResults.filter(s=>!s.is_gap).length,
          total_days_across_segments: totalSegDays,
          period_total_days: totalPeriodDays,
          days_match: totalSegDays === totalPeriodDays ? `✅ ${totalSegDays} = ${totalPeriodDays}` : `❌ ${totalSegDays} ≠ ${totalPeriodDays}`,
          base_amount: totalBase,
          adjusted_amount: totalAdjusted,
          total_hold_deduction: Math.round((totalBase-totalAdjusted)*100)/100,
          expected_full_month_amount: Math.round(dailyRate * totalPeriodDays * 100) / 100,
          amounts_match_full_period: Math.abs(totalBase - Math.round(dailyRate * totalPeriodDays * 100) / 100) < 0.02 ? '✅ yes' : '⚠ prorated (expected for transfers)',
        },
        continuity: {
          all_contiguous: allContiguous ? '✅ no gaps or overlaps' : '❌ issues found',
          checks: continuityChecks,
        },
      };
    } else {
      results.usage_based = { error: 'No resident found with usage_based profile and recurring billing enabled' };
    }

    return Response.json(results);

  } catch (error) {
    console.error('[validatePhase3BillingPaths] fatal:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});