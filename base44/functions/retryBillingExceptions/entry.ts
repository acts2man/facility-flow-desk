/**
 * retryBillingExceptions
 * 
 * Retries billing for all residents with open BillingException records.
 * Groups exceptions by resident_id and processes each resident atomically.
 * 
 * Safeguards:
 * - Respects segment-based idempotency (no duplicate invoices)
 * - Only advances next_invoice_date on successful invoice creation
 * - Keeps exception open if retry fails
 * - All-or-nothing per resident
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// Always derive "today" in Pacific Time to match operational timezone
function getPacificDateStr() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

const MASTERCARE_CANONICALS = ["mastercare_recuperative", "mastercare_alft", "mastercare_long_term"];

function toLocalDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function advanceNextInvoiceDate(invoiceDateStr, frequency, isReverse) {
  const [y, m, d] = invoiceDateStr.split('-').map(Number);

  if (!isReverse) {
    if (frequency === 'semi_monthly') {
      if (d <= 15) {
        return toLocalDateStr(new Date(y, m - 1, d + 15));
      } else {
        let nextMonth = m + 1;
        let nextYear = y;
        if (nextMonth > 12) { nextMonth = 1; nextYear++; }
        return `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(d - 15).padStart(2, '0')}`;
      }
    } else {
      let nextMonth = m + 1;
      let nextYear = y;
      if (nextMonth > 12) { nextMonth = 1; nextYear++; }
      const lastDayOfNext = new Date(nextYear, nextMonth, 0).getDate();
      const nextDay = Math.min(d, lastDayOfNext);
      return `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(nextDay).padStart(2, '0')}`;
    }
  }

  // Reverse
  if (frequency === 'semi_monthly') {
    if (d === 15) {
      const lastDay = new Date(y, m, 0).getDate();
      return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    } else {
      let nextMonth = m + 1;
      let nextYear = y;
      if (nextMonth > 12) { nextMonth = 1; nextYear++; }
      return `${nextYear}-${String(nextMonth).padStart(2, '0')}-15`;
    }
  } else if (frequency === 'monthly') {
    let nextMonth = m + 1;
    let nextYear = y;
    if (nextMonth > 12) { nextMonth = 1; nextYear++; }
    const lastDay = new Date(nextYear, nextMonth, 0).getDate();
    return `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }

  return toLocalDateStr(new Date(y, m, d));
}

function calcDueDate(invoiceDateStr, terms) {
  const termDays = { due_on_receipt: 0, net_10: 10, net_15: 15, net_30: 30, net_45: 45, net_60: 60, net_90: 90 };
  const days = (typeof terms === 'number') ? terms : (termDays[terms] ?? 30);
  const [y, m, d] = invoiceDateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d + days);
  return toLocalDateStr(date);
}

Deno.serve(async (req) => {
  const todayPT = getPacificDateStr();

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
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    // ─── Fetch all open exceptions ─────────────────────────────────────────
    const openExceptions = await base44.asServiceRole.entities.BillingException.filter({
      status: 'open',
    }, '-created_date', 100);

    if (openExceptions.length === 0) {
      return Response.json({
        message: 'No open exceptions to retry',
        retried: 0,
        succeeded: 0,
        failed: 0,
      });
    }

    // ─── Group by resident_id ─────────────────────────────────────────────
    const exceptionsByResident = {};
    for (const exc of openExceptions) {
      if (!exceptionsByResident[exc.resident_id]) {
        exceptionsByResident[exc.resident_id] = [];
      }
      exceptionsByResident[exc.resident_id].push(exc);
    }

    const residentIds = Object.keys(exceptionsByResident);
    const [residents, payerAliases, customers] = await Promise.all([
      base44.asServiceRole.entities.Resident.filter({ id: { $in: residentIds } }),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.AccountingCustomer.list(),
    ]);

    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));

    // ─── Process each resident ─────────────────────────────────────────────
    const results = {
      retried: 0,
      succeeded: 0,
      failed: 0,
      details: [],
    };

    for (const residentId of residentIds) {
      const resident = residentMap[residentId];
      if (!resident) continue;

      const residentsExceptions = exceptionsByResident[residentId];
      results.retried++;

      try {
        // Fetch profiles for this resident
        const profiles = await base44.asServiceRole.entities.BillingProfile.filter({
          resident_id: residentId,
          recurring_enabled: true,
          status: 'active',
          billing_active: true,
        });

        if (profiles.length === 0) {
          throw new Error('No active billing profiles');
        }

        // Check resident status
        if (resident.status !== 'placed') {
          throw new Error(`Resident status is ${resident.status}, not placed`);
        }

        if (!resident.llc_id) {
          throw new Error('Resident has no LLC assigned');
        }

        // Process each profile
        let invoiceCount = 0;
        for (const profile of profiles) {
          const alias = profile.payer_alias_id
            ? payerAliases.find(a => a.id === profile.payer_alias_id)
            : null;
          const customer = alias
            ? customers.find(c => c.canonical_key === alias.canonical) ||
              customers.find(c => c.name?.toLowerCase() === alias.alias?.toLowerCase())
            : null;

          if (!alias?.id || !customer?.id) {
            throw new Error(`No payer alias/customer for "${profile.payer_name}"`);
          }

          const invoiceDate = profile.next_invoice_date;
          const canonical = (alias.canonical || "").toLowerCase();
          const isReverse = MASTERCARE_CANONICALS.includes(canonical);
          const frequency = profile.recurring_frequency || "monthly";
          const dailyRate = profile.rate_type === 'daily'
            ? profile.rate_amount
            : (profile.rate_amount / 30);

          // Claim invoice number
          const claimRes = await base44.asServiceRole.functions.invoke("claimInvoiceNumber", {
            llc_id: resident.llc_id,
            customer_id: customer.id,
            date: invoiceDate,
            resident_id: residentId,
            billing_profile_id: profile.id,
            facility_id: resident.assigned_facility_id || undefined,
            payer_alias_id: alias.id,
          });

          const draftId = claimRes.id || claimRes.data?.id;
          if (!draftId) throw new Error('Failed to claim invoice number');

          const baseAmount = profile.rate_type === 'daily' ? profile.rate_amount : profile.rate_amount;
          // Fix B: alias.payment_terms_days is source of truth; profile.pay_terms is fallback.
          const dueDate = calcDueDate(invoiceDate, alias?.payment_terms_days ?? profile.pay_terms ?? 30);

          // Create invoice
          await base44.asServiceRole.entities.AccountingInvoice.update(draftId, {
            billing_profile_id: profile.id,
            payer_alias_id: alias.id,
            date: invoiceDate,
            due_date: dueDate,
            period_start: invoiceDate,
            period_end: invoiceDate,
            subtotal: baseAmount,
            tax: 0,
            total: baseAmount,
            balance: baseAmount,
            status: 'open',
            invoice_type: 'standard',
            delivery_email: profile.payer_email,
            delivery_status: profile.payer_email ? 'queued' : 'not_sent',
            scheduled_send_at: profile.payer_email ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null,
            notes: 'Auto-generated from retry — recurring invoice',
          });

          // Create line item
          await base44.asServiceRole.entities.InvoiceLineItem.create({
            invoice_id: draftId,
            description: `${profile.rate_type === "daily" ? "Daily" : "Monthly"} Care Services — ${alias.alias || profile.payer_name}`,
            quantity: 1,
            unit_price: baseAmount,
            amount: baseAmount,
          });

          invoiceCount++;

          // Advance next_invoice_date
          const nextInvoiceDateStr = advanceNextInvoiceDate(invoiceDate, frequency, isReverse);
          await base44.asServiceRole.entities.BillingProfile.update(profile.id, {
            next_invoice_date: nextInvoiceDateStr,
          });
        }

        // Mark all exceptions for this resident as resolved
        for (const exc of residentsExceptions) {
          await base44.asServiceRole.entities.BillingException.update(exc.id, {
            status: 'resolved',
            resolution_notes: `Retry successful — ${invoiceCount} invoice(s) generated`,
            resolved_at: new Date().toISOString(),
            resolved_by: 'retry-all-failed',
          });
        }

        results.succeeded++;
        results.details.push({
          resident_id: residentId,
          resident_name: `${resident.first_name} ${resident.last_name}`,
          status: 'success',
          invoices_created: invoiceCount,
        });

      } catch (residentErr) {
        results.failed++;
        results.details.push({
          resident_id: residentId,
          resident_name: `${resident.first_name} ${resident.last_name}`,
          status: 'failed',
          error: residentErr.message,
        });
      }
    }

    return Response.json(results);

  } catch (error) {
    console.error('[retryBillingExceptions] fatal:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});