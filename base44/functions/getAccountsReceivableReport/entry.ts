/**
 * getAccountsReceivableReport
 * 
 * Returns open invoices with aging buckets (0–30, 31–60, 61–90, 90+).
 * Groups by resident, payer, or facility.
 * 
 * Payload:
 *   group_by: 'resident' | 'payer' | 'facility' (default: 'resident')
 *   llc_id: optional filter
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function getAgingBucket(invoiceDateStr) {
  const invoiceDate = new Date(invoiceDateStr);
  const today = new Date();
  const daysOld = Math.floor((today - invoiceDate) / (1000 * 60 * 60 * 24));

  if (daysOld <= 30) return '0-30 days';
  if (daysOld <= 60) return '31-60 days';
  if (daysOld <= 90) return '61-90 days';
  return '90+ days';
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const { group_by = 'resident', llc_id } = body;

    // Fetch all open invoices
    const query = { status: { $in: ['open', 'overdue'] } };
    if (llc_id) query.llc_id = llc_id;

    const openInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter(query);

    // Group invoices
    const groups = {};

    for (const invoice of openInvoices) {
      const groupKey =
        group_by === 'payer'
          ? invoice.payer_alias_id || 'Unknown'
          : group_by === 'facility'
          ? invoice.facility_id || 'Unknown'
          : invoice.resident_id || 'Unknown';

      if (!groups[groupKey]) {
        groups[groupKey] = {
          key: groupKey,
          invoices: [],
          total_balance: 0,
          aging: { '0-30 days': 0, '31-60 days': 0, '61-90 days': 0, '90+ days': 0 },
        };
      }

      const agingBucket = getAgingBucket(invoice.date);
      groups[groupKey].invoices.push({
        invoice_id: invoice.id,
        invoice_number: invoice.number,
        date: invoice.date,
        due_date: invoice.due_date,
        amount: invoice.total,
        balance: invoice.balance,
        status: invoice.status,
        aging_bucket: agingBucket,
      });
      groups[groupKey].total_balance += invoice.balance || 0;
      groups[groupKey].aging[agingBucket] += invoice.balance || 0;
    }

    // Resolve group names (resident/payer names)
    const resolutionData = {};
    if (group_by === 'resident') {
      const residentIds = Object.keys(groups).filter(k => k !== 'Unknown');
      if (residentIds.length > 0) {
        const residents = await base44.asServiceRole.entities.Resident.filter({
          id: { $in: residentIds },
        });
        for (const r of residents) {
          resolutionData[r.id] = `${r.first_name} ${r.last_name}`;
        }
      }
    } else if (group_by === 'payer') {
      const payerAliasIds = Object.keys(groups).filter(k => k !== 'Unknown');
      if (payerAliasIds.length > 0) {
        const payerAliases = await base44.asServiceRole.entities.PayerAlias.filter({
          id: { $in: payerAliasIds },
        });
        for (const p of payerAliases) {
          resolutionData[p.id] = p.alias;
        }
      }
    } else if (group_by === 'facility') {
      const facilityIds = Object.keys(groups).filter(k => k !== 'Unknown');
      if (facilityIds.length > 0) {
        const facilities = await base44.asServiceRole.entities.Facility.filter({
          id: { $in: facilityIds },
        });
        for (const f of facilities) {
          resolutionData[f.id] = f.name;
        }
      }
    }

    const report = [];
    for (const [key, group] of Object.entries(groups)) {
      report.push({
        group_key: key,
        group_name: resolutionData[key] || 'Unknown',
        total_balance: Math.round(group.total_balance * 100) / 100,
        invoice_count: group.invoices.length,
        aging: {
          '0-30 days': Math.round(group.aging['0-30 days'] * 100) / 100,
          '31-60 days': Math.round(group.aging['31-60 days'] * 100) / 100,
          '61-90 days': Math.round(group.aging['61-90 days'] * 100) / 100,
          '90+ days': Math.round(group.aging['90+ days'] * 100) / 100,
        },
        invoices: group.invoices.sort((a, b) => new Date(b.date) - new Date(a.date)),
      });
    }

    report.sort((a, b) => b.total_balance - a.total_balance);

    const totalBalance = report.reduce((sum, g) => sum + g.total_balance, 0);

    return Response.json({
      report_type: 'accounts_receivable',
      group_by,
      generated_at: new Date().toISOString(),
      total_open_balance: Math.round(totalBalance * 100) / 100,
      group_count: report.length,
      invoice_count: openInvoices.length,
      data: report,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});