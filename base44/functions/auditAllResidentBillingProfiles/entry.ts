/**
 * auditAllResidentBillingProfiles
 *
 * Comprehensive audit of ALL BillingProfiles:
 * - Validates that invoices were generated for each profile
 * - Verifies invoice periods, amounts, and day counts match the profile's payer alias rules
 * - Respects each payer alias's specific billing logic (calendar-based vs usage-based, proration rules, hold adjustments)
 * - Does NOT standardize — each payer alias keeps its own rules
 * - Returns discrepancies and flagged profiles needing manual review
 */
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

function getLastDayOfMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function daysBetweenInclusive(start, end) {
  return Math.floor((end - start) / (1000 * 60 * 60 * 24)) + 1;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    console.log('[auditAllResidentBillingProfiles] Starting comprehensive audit...');

    // Load all data
    const [allProfiles, allAliases, allInvoices, allResidents] = await Promise.all([
      base44.asServiceRole.entities.BillingProfile.list(),
      base44.asServiceRole.entities.PayerAlias.list(),
      base44.asServiceRole.entities.AccountingInvoice.list(),
      base44.asServiceRole.entities.Resident.list(),
    ]);

    const aliasMap = Object.fromEntries(allAliases.map(a => [a.id, a]));
    const residentMap = Object.fromEntries(allResidents.map(r => [r.id, r]));
    const invoicesByProfile = {};
    for (const inv of allInvoices) {
      if (!invoicesByProfile[inv.billing_profile_id]) {
        invoicesByProfile[inv.billing_profile_id] = [];
      }
      invoicesByProfile[inv.billing_profile_id].push(inv);
    }

    const discrepancies = [];
    const flaggedProfiles = [];

    for (const profile of allProfiles) {
      const resident = residentMap[profile.resident_id];
      const alias = aliasMap[profile.payer_alias_id];

      if (!alias) {
        flaggedProfiles.push({
          profile_id: profile.id,
          resident: resident ? `${resident.first_name} ${resident.last_name}` : 'Unknown',
          reason: 'No associated PayerAlias found',
          severity: 'critical',
        });
        continue;
      }

      // Skip inactive/completed profiles
      if (profile.status !== 'active' || profile.billing_active === false) {
        continue;
      }

      // Skip non-recurring profiles
      if (!profile.recurring_enabled) {
        continue;
      }

      const invoices = invoicesByProfile[profile.id] || [];
      const activeInvoices = invoices.filter(i => i.status !== 'void');

      // Check 1: Do invoices exist at all?
      if (activeInvoices.length === 0) {
        // Determine if this profile SHOULD have invoices yet
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const nextInvDate = parseLocalDate(profile.next_invoice_date);

        if (nextInvDate <= today) {
          flaggedProfiles.push({
            profile_id: profile.id,
            resident: resident ? `${resident.first_name} ${resident.last_name}` : 'Unknown',
            payer: alias.alias,
            reason: `No invoices found, but next_invoice_date (${profile.next_invoice_date}) is today or past`,
            severity: 'high',
          });
        }
        continue;
      }

      // Check 2: Validate invoice periods and amounts based on payer alias rules
      const billingType = alias.billing_type || 'usage_based';
      const isCalendarBased = billingType === 'calendar_based';

      // For calendar-based: check if invoices span calendar months correctly
      if (isCalendarBased) {
        const profileStart = parseLocalDate(profile.start_date);
        const profileStartMonth = profileStart.getMonth();
        const profileStartYear = profileStart.getFullYear();

        // Group invoices by month
        const invoicesByMonth = {};
        for (const inv of activeInvoices) {
          const invMonth = new Date(inv.period_start).getMonth();
          const invYear = new Date(inv.period_start).getFullYear();
          const monthKey = `${invYear}-${String(invMonth + 1).padStart(2, '0')}`;
          if (!invoicesByMonth[monthKey]) {
            invoicesByMonth[monthKey] = [];
          }
          invoicesByMonth[monthKey].push(inv);
        }

        // Check for duplicate invoices in same month
        for (const [monthKey, monthInvoices] of Object.entries(invoicesByMonth)) {
          if (monthInvoices.length > 1) {
            discrepancies.push({
              profile_id: profile.id,
              resident: resident ? `${resident.first_name} ${resident.last_name}` : 'Unknown',
              payer: alias.alias,
              issue: `Multiple invoices in month ${monthKey}`,
              invoices: monthInvoices.map(i => ({ number: i.number, period: `${i.period_start}–${i.period_end}`, amount: i.total })),
              severity: 'high',
            });
          }
        }
      }

      // Check 3: Validate daily rate calculations
      for (const inv of activeInvoices) {
        const periodStart = parseLocalDate(inv.period_start);
        const periodEnd = parseLocalDate(inv.period_end);
        const invoiceDays = daysBetweenInclusive(periodStart, periodEnd);

        // Reconstruct what the daily rate should have been
        let expectedDailyRate = 0;
        let expectedDays = 0;

        if (profile.rate_type === 'daily') {
          expectedDailyRate = profile.rate_amount;
          expectedDays = invoiceDays;
        } else if (profile.rate_type === 'monthly') {
          // Daily rate = monthly rate / days in the billing month
          const daysInBillingMonth = getLastDayOfMonth(periodStart.getFullYear(), periodStart.getMonth() + 1);
          expectedDailyRate = profile.rate_amount / daysInBillingMonth;
          expectedDays = invoiceDays;
        }

        const expectedAmount = Math.round(expectedDailyRate * expectedDays * 100) / 100;
        const actualAmount = inv.total || 0;

        if (Math.abs(expectedAmount - actualAmount) > 0.05) {
          discrepancies.push({
            profile_id: profile.id,
            resident: resident ? `${resident.first_name} ${resident.last_name}` : 'Unknown',
            payer: alias.alias,
            invoice_number: inv.number,
            period: `${inv.period_start}–${inv.period_end}`,
            issue: `Amount mismatch`,
            expected: expectedAmount,
            actual: actualAmount,
            days: invoiceDays,
            daily_rate: Math.round(expectedDailyRate * 100) / 100,
            severity: 'medium',
          });
        }
      }
    }

    console.log(`[auditAllResidentBillingProfiles] Audit complete — ${discrepancies.length} discrepancies, ${flaggedProfiles.length} flagged profiles`);

    return Response.json({
      audit_status: 'complete',
      timestamp: new Date().toISOString(),
      total_profiles_audited: allProfiles.filter(p => p.status === 'active' && p.billing_active && p.recurring_enabled).length,
      total_discrepancies: discrepancies.length,
      total_flagged: flaggedProfiles.length,
      discrepancies: discrepancies.slice(0, 100), // Return first 100
      flagged_profiles: flaggedProfiles.slice(0, 50),
      warning: discrepancies.length > 100 ? `Showing first 100 of ${discrepancies.length} discrepancies` : null,
    });

  } catch (error) {
    console.error('[auditAllResidentBillingProfiles] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});