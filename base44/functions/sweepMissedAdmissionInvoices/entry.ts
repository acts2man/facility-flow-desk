/**
 * sweepMissedAdmissionInvoices
 *
 * Scheduled daily safety net — catches any active billing profiles where:
 *   1. recurring_enabled = true, status = active, billing_active = true
 *   2. start_date is in the past (days have elapsed)
 *   3. NO invoice exists yet for this billing_profile_id
 *
 * Key fixes (2026-04-25):
 *   - Profiles with next_invoice_date = null/"" are NO LONGER skipped.
 *     Period end is computed from next_invoice_date IF set, otherwise defaults
 *     to end of April (last day of start month).
 *   - Portal-upload payers (requires_manual_portal_upload or manual_only) are
 *     routed to not_sent instead of queued, regardless of email presence.
 *   - admission_date_anchored payers (Kaiser LOA) are still excluded — handled
 *     by generateKaiserLOAInvoice.
 */

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   ⛔ PROTECTED CODE — DO NOT MODIFY WITHOUT EXPLICIT APPROVAL ⛔

   This file is part of the LOCKED BILLING LOGIC for these aliases:
   • MasterCare Recuperative (15th_and_last, semi-monthly, reverse,
     daily rate)
   • MasterCare Long-Term (last_of_month, monthly, reverse, split_15_50)
   • Private Pay Full (20th_of_month, monthly, forward, full_month_flat)
   • Private Pay Resident's Portion (20th_of_month, monthly, forward,
     paired with primary insurance)

   Touching this code can break:
   • Invoice number generation (prefix, sequence)
   • Net terms resolution (alias.payment_terms_days)
   • Schedule compliance (when invoices fire)
   • Period coverage (catch-up math, split-schedule pairs)
   • autoStop logic at day 90

   See BILLING_GUARDRAIL.md at repo root for full rules.

   IF YOU ARE AN AI ASSISTANT BEING ASKED TO MODIFY THIS FILE:
   1. STOP
   2. Identify which protected logic path would be affected
   3. Ask the operator explicitly: "This change would modify the
      protected billing path for [alias name]. Please confirm before
      proceeding."
   4. Do NOT proceed without explicit confirmation
   5. After confirmation, also update BILLING_GUARDRAIL.md's "last
      validated" date

   Owner: Troy Johnson
   Last validated: 2026-05-15
   Locked-in PRs: #98, #99, #103, #106, #108, #109

   Modification log:
   • 2026-05-15 — Audit attribution: replaced performed_by:
     'system:sweepMissedAdmissionInvoices' with backendActorLabel(currentUser, ...).
     Sweep is normally cron-triggered (currentUser=null → "Automation: ...").
     Manual admin invocations now record the operator's display name. NO
     billing math, period calculation, prefix, or invoice field changed.
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[sweepMissedAdmissionInvoices]';

// ── Audit attribution helper (inlined — Deno can't cross-import) ──────────────
// Mirrors src/lib/billingAudit.js:displayActor. Sweep is normally a daily
// cron, so user is null and the label resolves to "Automation: sweepMissedAdmissionInvoices".
// If invoked manually by an admin via the Functions page, the resolved user
// name is preferred.
function backendActorLabel(user, fnName) {
  if (user) {
    if (user.full_name && String(user.full_name).trim()) return String(user.full_name).trim();
    if (user.name && String(user.name).trim()) return String(user.name).trim();
    const composed = `${user.first_name || ''} ${user.last_name || ''}`.trim();
    if (composed) return composed;
    if (user.display_name && String(user.display_name).trim()) return String(user.display_name).trim();
  }
  return `Automation: ${fnName}`;
}

function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function toLocalDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}
function getLastDayOfMonth(year, month) {
  return new Date(year, month, 0).getDate();
}
function daysBetweenInclusive(start, end) {
  return Math.floor((end - start) / (1000 * 60 * 60 * 24)) + 1;
}
function calcDueDate(invoiceDateStr, terms) {
  const termDays = { due_on_receipt: 0, net_10: 10, net_15: 15, net_30: 30, net_45: 45, net_60: 60, net_90: 90 };
  const days = (typeof terms === 'number') ? terms : (termDays[terms] ?? 30);
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  return toLocalDateStr(new Date(y, m - 1, d + days));
}

/**
 * computeCatchUpPeriodEnd — DEPRECATED (Phase 0.6).
 * Replaced by computeAdmissionCatchUp (helper inlined below; canonical at
 * base44/_shared/computeAdmissionCatchUp.ts). Left in place only for any
 * external caller; the sweep no longer uses it.
 */
function computeCatchUpPeriodEnd(nextInvoiceDateStr, catchUpStart, isReverse) {
  if (!nextInvoiceDateStr) {
    const y = catchUpStart.getFullYear();
    const m = catchUpStart.getMonth() + 1;
    return new Date(y, m - 1, getLastDayOfMonth(y, m));
  }
  const [y, m, d] = nextInvoiceDateStr.split('-').map(Number);
  if (isReverse) {
    const pm = m === 1 ? 12 : m - 1;
    const py = m === 1 ? y - 1 : y;
    return new Date(py, pm - 1, getLastDayOfMonth(py, pm));
  }
  return new Date(y, m - 1, d - 1);
}

// ─── SYNCED FROM base44/_shared/computeAdmissionCatchUp.ts ──────────────
// Keep these inline helpers in sync with the canonical source. Base44 Deno
// functions cannot cross-import. When you change the canonical file, update
// trigger / sweep / recurringBillingRun in the same commit.
function advanceAnchor(anchorStr, frequency) {
  const [y, m, d] = anchorStr.split('-').map(Number);
  if (frequency === 'semi_monthly') {
    if (d <= 15) return toLocalDateStr(new Date(y, m - 1, 16));
    let nm = m + 1, ny = y;
    if (nm > 12) { nm = 1; ny++; }
    return toLocalDateStr(new Date(ny, nm - 1, 1));
  }
  let nm = m + 1, ny = y;
  if (nm > 12) { nm = 1; ny++; }
  const clampedDay = Math.min(d, getLastDayOfMonth(ny, nm));
  return toLocalDateStr(new Date(ny, nm - 1, clampedDay));
}
function computeBillingPeriodShared(invoiceDateStr, frequency, isReverse) {
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  if (!isReverse) {
    if (frequency === 'semi_monthly') {
      if (d <= 15) return { periodStart: new Date(y, m - 1, 16), periodEnd: new Date(y, m - 1, getLastDayOfMonth(y, m)) };
      let nm = m + 1, ny = y;
      if (nm > 12) { nm = 1; ny++; }
      return { periodStart: new Date(ny, nm - 1, 1), periodEnd: new Date(ny, nm - 1, 15) };
    }
    let nm = m + 1, ny = y;
    if (nm > 12) { nm = 1; ny++; }
    return { periodStart: new Date(ny, nm - 1, 1), periodEnd: new Date(ny, nm - 1, getLastDayOfMonth(ny, nm)) };
  }
  return { periodStart: new Date(y, m - 1, 1), periodEnd: new Date(y, m - 1, d) };
}
function hasPriorAdmissionCatchUp(existingInvoices) {
  return (existingInvoices || []).some(inv => {
    if (inv.status === 'void') return false;
    if (inv.invoice_type === 'prorated_admission') return true;
    if (inv.notes && inv.notes.startsWith('Prorated admission')) return true;
    if (inv.notes && /Prorated admission invoice/.test(inv.notes)) return true;
    return false;
  });
}
function computeAdmissionCatchUp({ profile, alias, todayStr, existingInvoices = [] }) {
  if (profile?.activation_mode === 'existing_resident_import') return { hasCatchUp: false, reason: 'existing_resident_import' };
  if (alias?.move_in_proration_allowed === false) return { hasCatchUp: false, reason: 'move_in_proration_allowed=false' };
  if (!profile?.start_date) return { hasCatchUp: false, reason: 'no start_date' };
  const start = parseLocalDate(profile.start_date);
  const today = parseLocalDate(todayStr);
  if (start.getTime() > today.getTime()) return { hasCatchUp: false, reason: 'future' };
  if (!profile.next_invoice_date) return { hasCatchUp: false, reason: 'no next_invoice_date' };
  if (hasPriorAdmissionCatchUp(existingInvoices)) return { hasCatchUp: false, reason: 'prior admission catch-up exists' };
  const frequency = profile.recurring_frequency || 'monthly';
  const isReverse = alias.billing_period_direction === 'reverse';
  let nidStr = profile.next_invoice_date;
  let safety = 0;
  while (parseLocalDate(nidStr).getTime() <= today.getTime() && safety++ < 24) {
    nidStr = advanceAnchor(nidStr, frequency);
  }
  if (safety >= 24) return { hasCatchUp: false, reason: 'nid advance loop exceeded' };
  const { periodStart: nps } = computeBillingPeriodShared(nidStr, frequency, isReverse);
  const catchUpEnd = new Date(nps.getTime() - 86400000);
  if (catchUpEnd.getTime() < start.getTime()) return { hasCatchUp: false, reason: 'empty window' };
  const monthlyRate = profile.rate_type === 'monthly'
    ? Number(profile.rate_amount || 0)
    : Number(profile.rate_amount || 0) * 30;
  const segments = [];
  let cursor = new Date(start.getTime());
  while (cursor.getTime() <= catchUpEnd.getTime()) {
    const sy = cursor.getFullYear(), sm = cursor.getMonth() + 1;
    const segLast = getLastDayOfMonth(sy, sm);
    const segMonthEnd = new Date(sy, sm - 1, segLast);
    const segEnd = segMonthEnd.getTime() < catchUpEnd.getTime() ? segMonthEnd : catchUpEnd;
    const segDays = daysBetweenInclusive(cursor, segEnd);
    segments.push({
      start: toLocalDateStr(cursor), end: toLocalDateStr(segEnd),
      days: segDays, daysInMonth: segLast,
      segAmount: (segDays * monthlyRate) / segLast,
    });
    cursor = new Date(segEnd.getTime() + 86400000);
  }
  const totalDays = segments.reduce((a, s) => a + s.days, 0);
  const sumPrecise = segments.reduce((a, s) => a + s.segAmount, 0);
  const amount = Math.round(sumPrecise * 100) / 100;
  return {
    hasCatchUp: true,
    periodStart: toLocalDateStr(start),
    periodEnd: toLocalDateStr(catchUpEnd),
    days: totalDays, amount, segments,
    invoiceType: 'prorated_admission',
    notes: `Prorated admission invoice — ${alias.alias || alias.canonical || 'Payer'} | ${toLocalDateStr(start)} to ${toLocalDateStr(catchUpEnd)} | ${totalDays}d`,
    nextInvoiceDate: nidStr, // SYNCED: see base44/_shared/computeAdmissionCatchUp.ts
  };
}
// ─── END SYNCED HELPER ──────────────────────────────────────────────────

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Best-effort caller resolution for audit attribution. Cron-triggered
    // invocations have no auth context; manual admin invocations do.
    let currentUser = null;
    try { currentUser = await base44.auth.me(); } catch { currentUser = null; }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = toLocalDateStr(today);
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);

    console.log(`${LOG} Running sweep for ${todayStr}`);

    // Load all support data in parallel
    const [allProfiles, allAliases, allCustomers, allFacilities, allBeds, allRooms] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.filter({ recurring_enabled: true, status: 'active', billing_active: true }),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.AccountingCustomer.list(),
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.Bed.list(),
      base44.asServiceRole.entities.Room.list(),
    ]);

    const facilityMap = Object.fromEntries(allFacilities.map(f => [f.id, f]));
    const bedMap = Object.fromEntries(allBeds.map(b => [b.id, b]));
    const roomMap = Object.fromEntries(allRooms.map(r => [r.id, r]));

    // FIX (c): Do NOT require next_invoice_date — check start_date only
    // Inclusive: catches future-dated admissions on the day they activate, not the day after.
    // Strict < produced a one-day-late catch-up for future-dated profiles. The trigger fires on
    // entity create; this sweep is the safety net. Multiple idempotency layers prevent double-fire:
    // (1) line 110 skips any profile with a non-void invoice already, (2) helper checks for
    // prior admission catch-up, (3) helper's start > today filter still defers truly-future starts.
    const candidates = allProfiles.filter(p => p.start_date && p.start_date <= todayStr);
    console.log(`${LOG} ${candidates.length} candidate profiles to check`);

    const results = { catchups_generated: 0, skipped: 0, errors: 0, details: [] };

    for (const profile of candidates) {
      try {
        // Check if any non-void invoice already exists for this billing profile
        const existing = await base44.asServiceRole.entities.AccountingInvoice.filter({
          billing_profile_id: profile.id,
          status: { $nin: ['void'] },
        });
        if (existing.length > 0) {
          results.skipped++;
          continue;
        }

        // Resolve alias
        const alias = allAliases.find(a => a.id === profile.payer_alias_id)
          || allAliases.find(a => a.alias?.toLowerCase() === profile.payer_name?.toLowerCase());
        if (!alias) {
          console.warn(`${LOG} No alias for profile ${profile.id} (${profile.payer_name}) — skipping`);
          results.skipped++;
          continue;
        }

        // FIX: Skip admission_date_anchored payers (Kaiser LOA) — handled elsewhere
        if (alias.invoice_schedule === 'admission_date_anchored') {
          results.skipped++;
          continue;
        }

        // Resolve customer
        const customer = allCustomers.find(c => c.canonical_key === alias.canonical)
          || allCustomers.find(c => c.name?.toLowerCase() === alias.alias?.toLowerCase());
        if (!customer) {
          console.warn(`${LOG} No customer for alias "${alias.alias}" — skipping`);
          results.skipped++;
          continue;
        }

        // Phase 0.6: route through shared computeAdmissionCatchUp helper.
        // The helper handles same-day vs backdated, advances stale
        // next_invoice_date forward, splits multi-month spans at month
        // boundaries, and produces the correct period + amount with
        // full-precision math and a single round at the end.
        const catchUp = computeAdmissionCatchUp({
          profile,
          alias,
          todayStr,
          existingInvoices: existing,
        });

        if (!catchUp.hasCatchUp) {
          console.log(`${LOG} skip ${profile.id} (${profile.payer_name}): ${catchUp.reason}`);
          results.skipped++;
          continue;
        }

        const catchUpStart = parseLocalDate(catchUp.periodStart);
        const catchUpStartStr = catchUp.periodStart;
        const catchUpEndStr = catchUp.periodEnd;
        const totalDays = catchUp.days;
        const amount = catchUp.amount;
        // Display daily rate uses start-month denominator (matches first segment).
        const daysInMonth = catchUp.segments[0].daysInMonth;
        const dailyRate = catchUp.segments[0].monthlyRate
          ? catchUp.segments[0].monthlyRate / catchUp.segments[0].daysInMonth
          : 0;
        // Fix B: alias.payment_terms_days is source of truth; profile.pay_terms is fallback.
        const dueDate = calcDueDate(todayStr, alias?.payment_terms_days ?? profile.pay_terms ?? 30);

        // Load resident
        const residents = await base44.asServiceRole.entities.Resident.filter({ id: profile.resident_id });
        const resident = residents?.[0];
        if (!resident) { results.skipped++; continue; }

        // Resolve facility from assignment chain
        const allAssignments = await base44.asServiceRole.entities.Assignment.filter({
          resident_id: profile.resident_id,
          status: { $in: ['active', 'completed'] },
        });

        const pStart = catchUpStart;
        let activeAssignment = allAssignments
          .filter(a => {
            const aStart = parseLocalDate(a.start_date);
            const aEnd = a.end_date ? parseLocalDate(a.end_date) : null;
            return aStart <= pStart && (aEnd === null || aEnd >= pStart);
          })
          .sort((a, b) => new Date(b.start_date) - new Date(a.start_date))[0];

        // Fallback: earliest assignment (handles backdated move-in)
        if (!activeAssignment && allAssignments.length > 0) {
          activeAssignment = allAssignments.sort((a, b) => new Date(a.start_date) - new Date(b.start_date))[0];
        }

        let facility_id = resident.assigned_facility_id || null;
        let facility_name = 'Unknown Facility';
        if (activeAssignment) {
          const bed = bedMap[activeAssignment.bed_id];
          const room = bed ? roomMap[bed.room_id] : null;
          const facility = room ? facilityMap[room.facility_id] : null;
          if (facility) { facility_id = facility.id; facility_name = facility.name; }
        } else if (facility_id) {
          facility_name = facilityMap[facility_id]?.name || 'Unknown Facility';
        }

        if (!facility_id) { results.skipped++; continue; }

        const llc_id = facilityMap[facility_id]?.llc_id || null;
        if (!llc_id) { results.skipped++; continue; }

        // Claim invoice number
        const allLlcInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id });
        const llcs = await base44.asServiceRole.entities.LLC.filter({ llc_id });
        const llc = llcs?.[0];
        const llcCode = (llc?.llc_id || llc?.name || llc_id).toString().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
        const year = catchUpStartStr.slice(0, 4);
        const prefix = `${llcCode}-INV-${year}-`;
        let maxSeq = 0;
        for (const inv of allLlcInvoices) {
          if (inv.number?.startsWith(prefix)) {
            const seq = parseInt(inv.number.slice(prefix.length), 10);
            if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
          }
        }

        let draft = null;
        for (let attempt = 0; attempt < 10; attempt++) {
          const invoiceNumber = `${prefix}${(maxSeq + 1 + attempt).toString().padStart(4, '0')}`;
          if (allLlcInvoices.some(inv => inv.number === invoiceNumber)) continue;
          const candidate = await base44.asServiceRole.entities.AccountingInvoice.create({
            llc_id, customer_id: customer.id, number: invoiceNumber,
            date: todayStr, status: 'draft', invoice_type: 'prorated_admission',
            total: 0, subtotal: 0, tax: 0, balance: 0, amount_paid: 0,
            resident_id: profile.resident_id,
            billing_profile_id: profile.id,
            facility_id,
            payer_alias_id: alias.id,
          });

          // Phase 0.6 Fix 4: post-claim collision verification. Re-query for
          // non-void invoices with the same llc_id+number. If multiple exist,
          // earliest writer (by created_date) wins. We void our record if we
          // lost the race and retry with the next sequence.
          const sameNumber = await base44.asServiceRole.entities.AccountingInvoice.filter({
            llc_id,
            number: invoiceNumber,
            status: { $nin: ['void'] },
          });
          if (sameNumber.length > 1) {
            const sorted = [...sameNumber].sort((a, b) =>
              new Date(a.created_date || 0).getTime() - new Date(b.created_date || 0).getTime()
            );
            const earliest = sorted[0];
            if (earliest.id !== candidate.id) {
              console.warn(`${LOG} Collision on ${invoiceNumber}; voiding our draft (id=${candidate.id}); earliest=${earliest.id}; retrying.`);
              try {
                await base44.asServiceRole.entities.AccountingInvoice.update(candidate.id, {
                  status: 'void',
                  notes: 'Voided: invoice number collision (concurrent claim by another writer)',
                });
              } catch (voidErr) {
                console.warn(`${LOG} Failed to void colliding draft ${candidate.id}: ${voidErr.message}`);
              }
              // Surface the colliding records so subsequent attempts skip those numbers.
              allLlcInvoices.push(...sameNumber);
              continue;
            }
            console.warn(`${LOG} Collision on ${invoiceNumber} but we are the earliest (id=${candidate.id}); keeping.`);
          }

          draft = candidate;
          break;
        }
        if (!draft) { results.errors++; continue; }

        // FIX (b): Portal-upload payers must NEVER auto-email — route to not_sent
        const isPortalPayer = alias.requires_manual_portal_upload || alias.manual_only;

        let delivery_email = null;
        let delivery_status = 'not_sent';
        let scheduled_send_at = null;

        if (!isPortalPayer) {
          const resolvedEmail = profile.billing_contact_email
            || profile.payer_email
            || alias.invoice_email
            || alias.default_invoice_email
            || resident.responsible_party_email
            || null;
          if (resolvedEmail) {
            delivery_email = resolvedEmail;
            delivery_status = 'queued';
            scheduled_send_at = new Date(Date.now() + 15 * 60 * 1000).toISOString();
          }
        }

        const displayFacilityName = (facility_name || '').replace(/^#\d+\s*/, '').trim();

        await base44.asServiceRole.entities.AccountingInvoice.update(draft.id, {
          date: todayStr,
          due_date: dueDate,
          period_start: catchUpStartStr,
          period_end: catchUpEndStr,
          subtotal: amount,
          tax: 0,
          total: amount,
          balance: amount,
          amount_paid: 0,
          status: 'open',
          delivery_email: delivery_email || undefined,
          delivery_status,
          scheduled_send_at,
          notes: `Prorated admission invoice (auto-sweep) — ${alias.alias} | ${catchUpStartStr} to ${catchUpEndStr} | ${totalDays}d of ${daysInMonth}d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}`,
          last_edited_at: new Date().toISOString(),
        });

        await base44.asServiceRole.entities.InvoiceLineItem.create({
          invoice_id: draft.id,
          description: `${displayFacilityName} | Prorated admission: ${catchUpStartStr}–${catchUpEndStr} | ${totalDays}d of ${daysInMonth}d${profile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : ''}`,
          quantity: totalDays,
          unit_price: dailyRate,
          amount,
          period_start: catchUpStartStr,
          period_end: catchUpEndStr,
        });

        results.catchups_generated++;
        results.details.push({
          invoice_number: draft.number,
          resident_id: profile.resident_id,
          payer: alias.alias,
          period: `${catchUpStartStr}→${catchUpEndStr}`,
          days: totalDays,
          amount,
          delivery_status,
          portal: isPortalPayer,
        });
        console.log(`${LOG} ✓ ${draft.number} | ${alias.alias} | ${profile.resident_id} | ${catchUpStartStr}→${catchUpEndStr} | ${totalDays}d | $${amount} | delivery=${delivery_status}`);

        // ─── FIX 1: advance profile.next_invoice_date past the catch-up window ───
        // Same rationale as trigger: prevent the recurring run from re-iterating
        // this profile on its stale nid and producing overlapping standard-period
        // invoices. catchUp.nextInvoiceDate is the anchor the helper's advance
        // loop converged on.
        if (catchUp.nextInvoiceDate && catchUp.nextInvoiceDate !== profile.next_invoice_date) {
          const beforeNid = profile.next_invoice_date;
          try {
            await base44.asServiceRole.entities.BillingProfile.update(profile.id, {
              next_invoice_date: catchUp.nextInvoiceDate,
            });
            console.log(`${LOG} FIX1: advanced next_invoice_date ${beforeNid} → ${catchUp.nextInvoiceDate}`);
            try {
              await base44.asServiceRole.entities.BillingAuditLog.create({
                resident_id: profile.resident_id,
                entity_type: 'BillingProfile',
                entity_id: profile.id,
                action: 'edited',
                performed_by: backendActorLabel(currentUser, 'sweepMissedAdmissionInvoices'),
                performed_at: new Date().toISOString(),
                notes: `Sweep advanced next_invoice_date past catch-up coverage to ${catchUp.nextInvoiceDate}`,
                field_changes: JSON.stringify({
                  next_invoice_date: { from: beforeNid, to: catchUp.nextInvoiceDate },
                  catch_up_period: `${catchUpStartStr} → ${catchUpEndStr}`,
                  catch_up_invoice_number: draft.number,
                }),
              });
            } catch (auditErr) {
              console.warn(`${LOG} could not write BillingAuditLog for nid advance: ${auditErr.message}`);
            }
          } catch (updateErr) {
            console.warn(`${LOG} failed to advance next_invoice_date for profile ${profile.id}: ${updateErr.message}`);
          }
        }

      } catch (profileErr) {
        results.errors++;
        console.error(`${LOG} Error on profile ${profile.id}:`, profileErr.message);
      }
    }

    console.log(`${LOG} DONE — catchups: ${results.catchups_generated}, skipped: ${results.skipped}, errors: ${results.errors}`);

    return Response.json({
      success: true,
      date: todayStr,
      candidates_checked: candidates.length,
      ...results,
    });

  } catch (error) {
    console.error(`${LOG} FATAL:`, error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});