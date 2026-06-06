/**
 * autoStopRecuperativeBilling
 *
 * Runs daily at 6:30 AM PT (AFTER recurringBillingRun at 6:00 AM).
 * For each resident at day 90+:
 * 1. Generates final prorated invoice for unbilled days (days since last invoice through day 90)
 * 2. Only after success, sets recurring_enabled = false
 * 3. Creates SystemAlert and sends email to accounting/app managers
 * 4. Idempotent — prevents duplicate invoices/alerts on repeated runs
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
   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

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

function daysBetweenInclusive(start, end) {
  return Math.floor((end - start) / (1000 * 60 * 60 * 24)) + 1;
}

function calcRecuperativeDays(allProfiles) {
  const recoupProfiles = allProfiles.filter(
    p => p.billing_type === "recuperative" && (p.recoup_start_date || p.start_date)
  );
  if (recoupProfiles.length === 0) return null;
  const dates = recoupProfiles.map(p => new Date(p.recoup_start_date || p.start_date));
  const earliest = new Date(Math.min(...dates));
  // Calculate inclusive days: Jan 22 to Apr 21 = 90 days (0-indexed floor returns 89, +1 for inclusive)
  return Math.floor((Date.now() - earliest) / 86400000) + 1;
}

function calcDueDate(invoiceDateStr, terms) {
   const termDays = { due_on_receipt: 0, net_10: 10, net_15: 15, net_30: 30, net_45: 45, net_60: 60, net_90: 90 };
   const days = (typeof terms === 'number') ? terms : (termDays[terms] ?? 30);
   const [y, m, d] = invoiceDateStr.split('-').map(Number);
   return toLocalDateStr(new Date(y, m - 1, d + days));
}

// ─── Apply hold adjustment (calendar-day based) ───────────────────────────────
function applyHoldAdjustmentToFinalInvoice(periodStartStr, periodEndStr, holdEvents, holdAdjustmentType, dailyRate) {
  const pStart = parseLocalDate(periodStartStr);
  const pEnd = parseLocalDate(periodEndStr);
  const baseAmount = Math.round(dailyRate * daysBetweenInclusive(pStart, pEnd) * 100) / 100;
  const baseDays = daysBetweenInclusive(pStart, pEnd);

  if (!holdAdjustmentType || holdAdjustmentType === 'none') {
    return { adjustedAmount: baseAmount, adjustedDays: baseDays, wasAdjusted: false, notes: null };
  }

  if (holdAdjustmentType === 'recuperative_rules') {
    // Calendar-day based: first hold day = billed, subsequent hold days = $0, return day = billed
    let billableDays = baseDays;

    const overlapping = (holdEvents || []).filter(h => {
      const hStartDate = parseLocalDate(h.hold_start.slice(0, 10)); // extract date only
      const hEndDate = h.hold_end ? parseLocalDate(h.hold_end.slice(0, 10)) : null;
      return hStartDate <= pEnd && (hEndDate === null || hEndDate >= pStart);
    });

    for (const h of overlapping) {
      const hStartDate = parseLocalDate(h.hold_start.slice(0, 10));
      const hEndDate = h.hold_end ? parseLocalDate(h.hold_end.slice(0, 10)) : null;

      // Clip to period
      const holdDayStart = new Date(Math.max(hStartDate.getTime(), pStart.getTime()));
      const holdDayEnd = hEndDate ? new Date(Math.min(hEndDate.getTime(), pEnd.getTime())) : pEnd;

      // Deduct days: exclude first hold day and return day (both billed at full rate)
      // For a hold from Apr 17 to Apr 20:
      // - Apr 17 (first day): billed = don't deduct
      // - Apr 18, 19 (middle days): $0 = deduct
      // - Apr 20 (return day): billed = don't deduct
      if (holdDayStart <= holdDayEnd) {
        const firstHoldDay = holdDayStart;
        const returnDay = holdDayEnd;
        const middleDaysStart = new Date(firstHoldDay.getTime() + 86400000); // day after first hold day

        if (middleDaysStart <= returnDay) {
          const middleDays = daysBetweenInclusive(middleDaysStart, returnDay) - 1; // exclude return day
          billableDays -= Math.max(0, middleDays);
        }
      }
    }

    const adjustedDays = Math.max(0, billableDays);
    const adjustedAmount = Math.round(dailyRate * adjustedDays * 100) / 100;
    const wasAdjusted = Math.abs(adjustedAmount - baseAmount) > 0.01;

    return {
      adjustedAmount,
      adjustedDays,
      wasAdjusted,
      notes: wasAdjusted ? `Hold adjustment applied: recuperative rules (first and return days billed, middle days $0)` : null,
    };
  }

  return { adjustedAmount: baseAmount, adjustedDays: baseDays, wasAdjusted: false, notes: null };
}

async function sendViaPingram(apiKey, recipientEmail, subject, htmlBody) {
  const res = await fetch('https://api.pingram.io/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({
      type: 'sacseniorcarecrm_sms',
      to: { id: recipientEmail, number: '+10000000000', email: recipientEmail },
      email: {
        subject,
        html: htmlBody,
        senderName: 'Billing System',
        senderEmail: 'noreply@sacseniorcarecrm.com',
      },
    }),
  });
  return res.ok;
}

async function claimInvoiceNumber(base44, { llc_id, customer_id, date, resident_id, billing_profile_id, facility_id, payer_alias_id }) {
  let llcs = await base44.asServiceRole.entities.LLC.filter({ llc_id });
  if (!llcs || llcs.length === 0) throw new Error(`LLC not found for llc_id: ${llc_id}`);
  const llc = llcs[0];
  const llcCode = (llc.llc_id || llc.name || llc_id).toString().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
  const year = date.slice(0, 4);
  const prefix = `${llcCode}-INV-${year}-`;

  const allInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({ llc_id });
  let maxSeq = 0;
  for (const inv of allInvoices) {
    if (inv.number?.startsWith(prefix)) {
      const seq = parseInt(inv.number.slice(prefix.length), 10);
      if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
  }

  for (let attempt = 0; attempt < 10; attempt++) {
    const invoiceNumber = `${prefix}${(maxSeq + 1 + attempt).toString().padStart(4, '0')}`;
    if (allInvoices.some(inv => inv.number === invoiceNumber)) continue;
    const draft = await base44.asServiceRole.entities.AccountingInvoice.create({
      llc_id, customer_id, number: invoiceNumber, date, status: 'draft',
      invoice_type: 'standard', total: 0, subtotal: 0, tax: 0, balance: 0, amount_paid: 0,
      ...(resident_id && { resident_id }),
      ...(billing_profile_id && { billing_profile_id }),
      ...(facility_id && { facility_id }),
      ...(payer_alias_id && { payer_alias_id }),
    });
    return { id: draft.id, invoice_number: invoiceNumber };
  }
  throw new Error('Could not claim unique invoice number after retries.');
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    let isAdmin = false;
    try {
      const user = await base44.auth.me();
      isAdmin = user?.role === 'admin';
    } catch {
      isAdmin = true;
    }
    if (!isAdmin) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const pingramApiKey = Deno.env.get('PINGRAM_API_KEY');
    const testMode = Deno.env.get('TEST_MODE') === 'true';
    const testEmailOverride = Deno.env.get('TEST_EMAIL_OVERRIDE') || null;

    // Load data in parallel
    const allProfiles = await base44.asServiceRole.entities.BillingProfile.list();
    const recupProfiles = allProfiles.filter(
      p => p.billing_type === "recuperative" && p.status === "active" && p.recurring_enabled
    );

    if (recupProfiles.length === 0) {
      return Response.json({ processed: 0, message: "No active recuperative profiles to check." });
    }

    const profilesByResident = {};
    for (const p of recupProfiles) {
      if (!profilesByResident[p.resident_id]) profilesByResident[p.resident_id] = [];
      profilesByResident[p.resident_id].push(p);
    }

    const residentIds = Object.keys(profilesByResident);
    const [residents, payerAliases, customers, allInvoices, allFacilities, allUsers, allHoldEvents] = await Promise.all([
      base44.asServiceRole.entities.Resident.filter({ id: { $in: residentIds } }),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.AccountingCustomer.list(),
      base44.asServiceRole.entities.AccountingInvoice.filter({ resident_id: { $in: residentIds } }),
      base44.asServiceRole.entities.Facility.list(),
      base44.asServiceRole.entities.User.list(),
      base44.asServiceRole.entities.ResidentHoldEvent.filter({ status: { $in: ['active', 'returned'] } }),
    ]);

    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));
    const facilityMap = Object.fromEntries(allFacilities.map(f => [f.id, f]));
    const notifyUsers = allUsers.filter(u =>
      u.email && (u.functional_role === 'accounting_manager' || u.functional_role === 'app_manager')
    );

    const holdsByResident = {};
    for (const h of allHoldEvents) {
      if (!holdsByResident[h.resident_id]) holdsByResident[h.resident_id] = [];
      holdsByResident[h.resident_id].push(h);
    }

    const processed = [];
    const skipped = [];
    const exceptions = [];

    for (const residentId in profilesByResident) {
      const resident = residentMap[residentId];
      const resident_name = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown Resident";
      const residentHolds = holdsByResident[residentId] || [];

      // Idempotency check: if alert already exists for this resident today, skip
      const existingAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
        resident_id: residentId,
        alert_type: "recuperative_auto_stop",
        triggered_at: { $gte: new Date(Date.now() - 86400000).toISOString() },
      });
      if (existingAlerts.length > 0) {
        skipped.push({ resident_id: residentId, reason: "Already processed today (idempotency)" });
        continue;
      }

      const allResidentProfiles = allProfiles.filter(p => p.resident_id === residentId);
      const days = calcRecuperativeDays(allResidentProfiles);

      if (days === null || days < 90) {
        skipped.push({ resident_id: residentId, reason: days === null ? "No recoup start date" : `Only ${days}d used` });
        continue;
      }

      const recupProfile = profilesByResident[residentId][0];
      const facility = facilityMap[resident?.assigned_facility_id];
      const facilityName = facility?.name || "Unknown Facility";

      // Find last invoice for this profile
      const profileInvoices = (allInvoices || [])
        .filter(inv => inv.billing_profile_id === recupProfile.id && inv.status !== 'void')
        .sort((a, b) => new Date(b.period_end || b.date) - new Date(a.period_end || a.date));

      let finalInvoiceAmount = null;
      let finalInvoiceNumber = null;

      // Generate final prorated invoice if there are unbilled days
      if (profileInvoices.length > 0) {
        const lastInvoice = profileInvoices[0];
        const lastPeriodEnd = lastInvoice.period_end || lastInvoice.date;
        const lastInvoiceEndDate = parseLocalDate(lastPeriodEnd);
        const recoupStartDate = parseLocalDate(recupProfile.recoup_start_date || recupProfile.start_date);
        const daysSinceStart = days; // already calculated as days from earliest recoup_start to now
        const day90Date = new Date(new Date(recoupStartDate).getTime() + 89 * 86400000);

        // Check if there are unbilled days between last invoice and day 90
        if (lastInvoiceEndDate < day90Date) {
          const unbilledStart = new Date(lastInvoiceEndDate.getTime() + 86400000);
          const unbilledEnd = day90Date;
          const unbilledDays = daysBetweenInclusive(unbilledStart, unbilledEnd);

          if (unbilledDays > 0) {
            try {
              const alias = recupProfile.payer_alias_id
                ? payerAliases.find(a => a.id === recupProfile.payer_alias_id)
                : null;

              const customer = alias
                ? customers.find(c => c.canonical_key === alias.canonical)
                : null;

              if (!alias || !customer) {
                throw new Error(`Cannot resolve payer alias/customer for profile ${recupProfile.id}`);
              }

              const dailyRate = recupProfile.rate_type === 'daily' ? recupProfile.rate_amount : (recupProfile.rate_amount / 30);

              // Apply hold adjustment using the same logic as recurringBillingRun
              const holdAdj = applyHoldAdjustmentToFinalInvoice(
                toLocalDateStr(unbilledStart),
                toLocalDateStr(unbilledEnd),
                residentHolds,
                alias.hold_adjustment_type || 'none',
                dailyRate
              );

              const finalAmount = holdAdj.adjustedAmount;
              const invoiceDate = toLocalDateStr(new Date());

              // Idempotency check: ensure no invoice exists for this period
              const existingFinal = await base44.asServiceRole.entities.AccountingInvoice.filter({
                billing_profile_id: recupProfile.id,
                period_start: toLocalDateStr(unbilledStart),
                period_end: toLocalDateStr(unbilledEnd),
                status: { $nin: ['void'] },
              });

              if (existingFinal.length === 0) {
                // Derive LLC from facility
                const llcId = facility?.llc_id;
                if (!llcId) throw new Error(`Cannot resolve LLC for facility`);

                const claimRes = await claimInvoiceNumber(base44, {
                  llc_id: llcId,
                  customer_id: customer.id,
                  date: invoiceDate,
                  resident_id: residentId,
                  billing_profile_id: recupProfile.id,
                  facility_id: facility?.id,
                  payer_alias_id: alias.id,
                });

                // Fix B: alias.payment_terms_days is source of truth; recupProfile.pay_terms is fallback.
                const dueDate = calcDueDate(invoiceDate, alias?.payment_terms_days ?? recupProfile.pay_terms ?? 30);
                const rateSuffix = recupProfile.rate_type === 'daily' ? ` @ $${dailyRate.toFixed(2)}/d` : '';
                const invoiceNotes = `Final invoice — Recuperative auto-stop at Day 90 — ${holdAdj.wasAdjusted ? `${holdAdj.adjustedDays}/${unbilledDays}d (hold-adj)` : `${unbilledDays}d`}${rateSuffix}${holdAdj.notes ? ` | ${holdAdj.notes}` : ''}`;

                await base44.asServiceRole.entities.AccountingInvoice.update(claimRes.id, {
                  date: invoiceDate,
                  due_date: dueDate,
                  period_start: toLocalDateStr(unbilledStart),
                  period_end: toLocalDateStr(unbilledEnd),
                  subtotal: finalAmount,
                  tax: 0,
                  total: finalAmount,
                  balance: finalAmount,
                  amount_paid: 0,
                  status: 'open',
                  invoice_type: 'standard',
                  delivery_status: 'not_sent',
                  notes: invoiceNotes,
                  last_edited_at: new Date().toISOString(),
                });

                await base44.asServiceRole.entities.InvoiceLineItem.create({
                  invoice_id: claimRes.id,
                  description: `Final recuperative invoice — ${toLocalDateStr(unbilledStart)}–${toLocalDateStr(unbilledEnd)} | ${holdAdj.wasAdjusted ? `${holdAdj.adjustedDays}/${unbilledDays}d (hold-adj)` : `${unbilledDays}d`}${rateSuffix}`,
                  quantity: holdAdj.adjustedDays,
                  unit_price: dailyRate,
                  amount: finalAmount,
                  period_start: toLocalDateStr(unbilledStart),
                  period_end: toLocalDateStr(unbilledEnd),
                });

                finalInvoiceAmount = finalAmount;
                finalInvoiceNumber = claimRes.invoice_number;
                console.log(`[autoStopRecuperativeBilling] ✓ Final invoice ${claimRes.invoice_number} created for ${resident_name} | ${unbilledDays}d | $${finalAmount}`);
              }
            } catch (invErr) {
              console.error(`[autoStopRecuperativeBilling] Final invoice generation failed for ${resident_name}:`, invErr.message);
              exceptions.push({
                resident_id: residentId,
                resident_name,
                exception_type: 'invoice_creation_failed',
                error_reason: invErr.message,
              });
              continue; // Skip disabling profile — require manual intervention
            }
          }
        }
      }

      // Only after invoice succeeds (or no invoice needed), disable the profile
      const day90Date = new Date(new Date(recupProfile.recoup_start_date || recupProfile.start_date).getTime() + 89 * 86400000);
      await base44.asServiceRole.entities.BillingProfile.update(recupProfile.id, {
        billing_active: false,
        recurring_enabled: false,
        status: 'ended',
        end_date: toLocalDateStr(day90Date),
      });

      // Create system alert
      const alertTitle = `MasterCare Recup billing automatically stopped — Day 90 reached`;
      const alertDescription = `MasterCare Recup billing automatically stopped — Day 90 reached for ${resident_name}. Long-Term profile requires manual rate update before billing resumes.${finalInvoiceNumber ? ` Final invoice ${finalInvoiceNumber} generated for $${finalInvoiceAmount}.` : ''}`;

      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: "billing_setup",
        alert_type: "recuperative_auto_stop",
        severity: "warning",
        resident_id: residentId,
        triggered_at: new Date().toISOString(),
        triggered_by_action: "autoStopRecuperativeBilling",
        grace_period_minutes: 0,
        title: alertTitle,
        description: alertDescription,
        context_key: `recup_stop_${recupProfile.id}`,
        notify_roles: ['accounting_manager', 'resident_services_coordinator'],
      });

      // Send email to accounting managers and app managers
      if (notifyUsers.length > 0 && pingramApiKey) {
        const subject = `[ALERT] MasterCare Recup Auto-Stop — ${resident_name}`;
        const html = `
<p><strong>MasterCare Recuperative Billing Auto-Stop Notification</strong></p>
<p>Recuperative billing has been automatically stopped after reaching Day 90 for the following resident:</p>
<table style="border-collapse: collapse; width: 100%;">
  <tr><td style="padding: 4px 8px; font-weight: bold;">Resident:</td><td style="padding: 4px 8px;">${resident_name}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Facility:</td><td style="padding: 4px 8px;">${facilityName}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Days Used:</td><td style="padding: 4px 8px;">90</td></tr>
  ${finalInvoiceNumber ? `<tr><td style="padding: 4px 8px; font-weight: bold;">Final Invoice:</td><td style="padding: 4px 8px;">${finalInvoiceNumber} — $${finalInvoiceAmount}</td></tr>` : ''}
</table>
<p><strong style="color: red;">Action Required:</strong> Long-Term profile requires manual rate update before billing resumes.</p>
<br/>
<p><em>Billing System — SAC Senior Care CRM</em></p>
`;

        for (const u of notifyUsers) {
          const recipient = testMode && testEmailOverride ? testEmailOverride : u.email;
          await sendViaPingram(pingramApiKey, recipient, subject, html);
        }
      }

      processed.push({
        resident_id: residentId,
        resident_name,
        profile_id: recupProfile.id,
        days_used: days,
        final_invoice: finalInvoiceNumber ? { number: finalInvoiceNumber, amount: finalInvoiceAmount } : null,
      });

      console.log(`[autoStopRecuperativeBilling] ✓ Stopped ${resident_name} at ${days}d`);
    }

    console.log(`[autoStopRecuperativeBilling] processed=${processed.length}, skipped=${skipped.length}, exceptions=${exceptions.length}`);
    return Response.json({ processed: processed.length, skipped: skipped.length, exceptions: exceptions.length, details: { processed, skipped, exceptions } });

  } catch (error) {
    console.error("[autoStopRecuperativeBilling] ERROR:", error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});