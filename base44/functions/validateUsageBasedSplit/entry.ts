/**
 * validateUsageBasedSplit
 *
 * Finds a usage_based resident with a transfer INSIDE the billing window
 * (two real assignment segments across different facilities in the same period).
 * Returns full segment breakdown, proration math, continuity checks, and LLC derivation.
 * No invoices created — dry-run only.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function parseLocalDate(s) { const [y,m,d]=s.split('-').map(Number); return new Date(y,m-1,d); }
function toLocalDateStr(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function daysBetweenInclusive(a,b) { return Math.floor((b-a)/86400000)+1; }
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

function deriveSegments(assignments, pStartStr, pEndStr, facilityMap, bedMap, roomMap) {
  const pS=parseLocalDate(pStartStr), pE=parseLocalDate(pEndStr);
  const sorted=[...assignments].sort((a,b)=>new Date(a.start_date)-new Date(b.start_date));
  const segs=[];
  let cur=new Date(pS);

  for (const a of sorted) {
    const aS=parseLocalDate(a.start_date);
    const aE=a.end_date?parseLocalDate(a.end_date):null;

    if(cur<aS&&cur<=pE) {
      const gE=new Date(Math.min(new Date(aS.getTime()-86400000).getTime(),pE.getTime()));
      if(cur<=gE) {
        segs.push({facility_id:'unknown',facility_name:'Unknown (gap)',period_start:toLocalDateStr(cur),period_end:toLocalDateStr(gE),days:daysBetweenInclusive(cur,gE),is_gap:true});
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
    segs.push({facility_id:'unknown',facility_name:'Unknown (trailing gap)',period_start:toLocalDateStr(cur),period_end:toLocalDateStr(pE),days:daysBetweenInclusive(cur,pE),is_gap:true});
  }
  return segs;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const [allProfiles, allAliases, allResidents, allAssignments, allBeds, allRooms, allFacilities] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.filter({ status: 'active', billing_active: true, recurring_enabled: true }),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.Resident.list('-created_date', 500),
      base44.asServiceRole.entities.Assignment.filter({ status: { $in: ['active','completed'] } }),
      base44.asServiceRole.entities.Bed.list(),
      base44.asServiceRole.entities.Room.list(),
      base44.asServiceRole.entities.Facility.list(),
    ]);

    const aliasMap = Object.fromEntries(allAliases.map(a=>[a.id,a]));
    const residentMap = Object.fromEntries(allResidents.map(r=>[r.id,r]));
    const facilityMap = Object.fromEntries(allFacilities.map(f=>[f.id,f]));
    const bedMap = Object.fromEntries(allBeds.map(b=>[b.id,b]));
    const roomMap = Object.fromEntries(allRooms.map(r=>[r.id,r]));

    const assignsByResident = {};
    for(const a of allAssignments){
      if(!assignsByResident[a.resident_id]) assignsByResident[a.resident_id]=[];
      assignsByResident[a.resident_id].push(a);
    }

    // Collect usage_based profiles
    const usageProfiles = allProfiles.filter(p => {
      const alias = aliasMap[p.payer_alias_id];
      return alias && alias.billing_type === 'usage_based' && p.next_invoice_date;
    });

    // Helper: step next_invoice_date back one period to reconstruct prior windows
    function stepBack(dateStr, frequency, isReverse) {
      const [y,m,d] = dateStr.split('-').map(Number);
      if (frequency === 'semi_monthly') {
        if (d <= 15) { const ld = getLastDayOfMonth(y, m-1||12); return `${m===1?y-1:y}-${String(m===1?12:m-1).padStart(2,'0')}-${String(ld).padStart(2,'0')}`; }
        return `${y}-${String(m).padStart(2,'0')}-15`;
      }
      let pm = m-1, py = y; if(pm<1){pm=12;py--;}
      const ld = getLastDayOfMonth(py,pm);
      return `${py}-${String(pm).padStart(2,'0')}-${String(Math.min(d,ld)).padStart(2,'0')}`;
    }

    // Find one with a transfer inside the billing window — scan next period + up to 4 prior periods
    let found = null;
    for (const profile of usageProfiles) {
      const alias = aliasMap[profile.payer_alias_id];
      const isReverse = alias.billing_period_direction === 'reverse';
      const frequency = profile.recurring_frequency || 'monthly';

      const assigns = assignsByResident[profile.resident_id] || [];
      if (assigns.length < 2) continue;

      // Try next period, then walk back up to 4 periods
      let invoiceDateCursor = profile.next_invoice_date;
      for (let attempt = 0; attempt < 5; attempt++) {
        const { ps, pe } = computeCalendarPeriod(invoiceDateCursor, frequency, isReverse);
        const pStartStr = toLocalDateStr(ps);
        const pEndStr = toLocalDateStr(pe);

        const segs = deriveSegments(assigns, pStartStr, pEndStr, facilityMap, bedMap, roomMap);
        const realSegs = segs.filter(s => !s.is_gap);
        const uniqueFacs = new Set(realSegs.map(s => s.facility_id));

        if (realSegs.length >= 2 && uniqueFacs.size >= 2) {
          found = { profile, alias, pStartStr, pEndStr, ps, pe, assigns, segs };
          break;
        }
        invoiceDateCursor = stepBack(invoiceDateCursor, frequency, isReverse);
      }
      if (found) break;
    }

    if (!found) {
      return Response.json({
        error: 'No usage_based resident found with a transfer inside the billing window.',
        hint: 'All usage_based residents with recurring billing enabled have only one facility assignment in their next billing period.',
        profiles_checked: usageProfiles.length,
      });
    }

    const { profile, alias, pStartStr, pEndStr, ps, pe, assigns, segs } = found;
    const resident = residentMap[profile.resident_id];
    const dailyRate = profile.rate_type==='daily' ? profile.rate_amount : (profile.rate_amount/30);
    const totalPeriodDays = daysBetweenInclusive(ps, pe);
    const holdAdjType = alias.hold_adjustment_type || 'none';

    // Build full segment output
    const segmentResults = segs.map((seg, idx) => {
      const baseAmount = Math.round(dailyRate * seg.days * 100) / 100;
      const llcId = facilityMap[seg.facility_id]?.llc_id || null;
      return {
        segment_index: idx + 1,
        type: seg.is_gap ? 'gap_fill' : 'assignment',
        facility_id: seg.facility_id,
        facility_name: seg.facility_name,
        llc_id: llcId,
        assignment_id: seg.assignment_id || null,
        period_start: seg.period_start,
        period_end: seg.period_end,
        days: seg.days,
        proration: `${seg.days} / ${totalPeriodDays} days = ${Math.round(seg.days/totalPeriodDays*10000)/100}%`,
        daily_rate: Math.round(dailyRate * 100) / 100,
        amount: baseAmount,
      };
    });

    const totalAmount = Math.round(segmentResults.reduce((s,sg)=>s+sg.amount,0)*100)/100;
    const totalSegDays = segmentResults.reduce((s,sg)=>s+sg.days,0);
    const expectedFullAmount = Math.round(dailyRate * totalPeriodDays * 100) / 100;

    // Continuity checks — between every adjacent pair
    const continuity = [];
    for (let i=1; i<segs.length; i++) {
      const prevEnd = parseLocalDate(segs[i-1].period_end);
      const currStart = parseLocalDate(segs[i].period_start);
      const expectedNext = new Date(prevEnd.getTime()+86400000);
      const diffDays = Math.round((currStart.getTime() - expectedNext.getTime()) / 86400000);
      continuity.push({
        between: `seg ${i} (ends ${segs[i-1].period_end}) → seg ${i+1} (starts ${segs[i].period_start})`,
        gap_days: diffDays,
        verdict: diffDays === 0 ? '✅ contiguous' : diffDays < 0 ? '❌ overlap' : `❌ gap of ${diffDays} day(s)`,
      });
    }
    const allClean = continuity.every(c=>c.gap_days===0);

    // Transfers that fell inside the period
    const transfersInsidePeriod = assigns
      .filter(a => a.end_date && a.end_date >= pStartStr && a.end_date <= pEndStr)
      .map(a => {
        const bed=bedMap[a.bed_id]; const room=bed?roomMap[bed.room_id]:null; const fac=room?facilityMap[room.facility_id]:null;
        return { assignment_id: a.id, transfer_date: a.end_date, old_facility: fac?.name||'?', old_facility_id: fac?.id||'?', old_llc_id: fac?.llc_id||'?' };
      });

    // Full assignment history for traceability
    const assignmentHistory = assigns
      .sort((a,b)=>a.start_date.localeCompare(b.start_date))
      .map(a => {
        const bed=bedMap[a.bed_id]; const room=bed?roomMap[bed.room_id]:null; const fac=room?facilityMap[room.facility_id]:null;
        return { assignment_id:a.id, start_date:a.start_date, end_date:a.end_date||'(active)', status:a.status, facility_id:fac?.id||'?', facility_name:fac?.name||'?', llc_id:fac?.llc_id||'?' };
      });

    return Response.json({
      validation_type: 'usage_based_transfer_inside_period',
      llc_source: 'assignment → bed → room → facility → facility.llc_id (resident.llc_id NOT used)',
      resident: { id: resident?.id, name: resident ? `${resident.first_name} ${resident.last_name}` : '?' },
      payer_alias: { id: alias.id, alias: alias.alias, canonical: alias.canonical, billing_type: alias.billing_type, hold_adjustment_type: holdAdjType, proration_allowed: alias.proration_allowed },
      billing_profile: { id: profile.id, rate_type: profile.rate_type, rate_amount: profile.rate_amount, daily_rate: Math.round(dailyRate*100)/100 },
      period: { start: pStartStr, end: pEndStr, total_days: totalPeriodDays },
      transfers_inside_period: transfersInsidePeriod,
      assignment_history: assignmentHistory,
      segments: segmentResults,
      totals: {
        segment_count: segs.length,
        real_segments: segs.filter(s=>!s.is_gap).length,
        total_days_across_segments: totalSegDays,
        days_match: totalSegDays === totalPeriodDays ? `✅ ${totalSegDays} = ${totalPeriodDays}` : `❌ ${totalSegDays} ≠ ${totalPeriodDays}`,
        total_amount: totalAmount,
        expected_full_month_amount: expectedFullAmount,
        amounts_sum_correctly: Math.abs(totalAmount - expectedFullAmount) < 0.02 ? '✅ yes' : `⚠ diff = ${Math.abs(totalAmount - expectedFullAmount).toFixed(2)}`,
      },
      continuity: {
        verdict: allClean ? '✅ no gaps, no overlaps' : '❌ issues found',
        checks: continuity,
      },
    });

  } catch (error) {
    console.error('[validateUsageBasedSplit] fatal:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});