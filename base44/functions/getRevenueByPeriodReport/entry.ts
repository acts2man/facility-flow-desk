/**
 * getRevenueByPeriodReport
 * 
 * Sums invoices by billing period (period_start / period_end), NOT invoice date.
 * Each invoice's financial data is attributed to its service period.
 * 
 * Payload:
 *   start_date: YYYY-MM-DD (filter to periods starting on/after this)
 *   end_date: YYYY-MM-DD (filter to periods ending on/before this)
 *   llc_id: optional filter
 *   include_status: array of statuses (default: ['open', 'paid'])
 *   group_by: 'month' | 'period' (default: 'month')
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function getFirstOfMonth() {
  const today = new Date();
  return new Date(today.getFullYear(), today.getMonth(), 1).toISOString().split('T')[0];
}

function getToday() {
  return new Date().toISOString().split('T')[0];
}

function getMonthKey(dateStr) {
  return dateStr.slice(0, 7); // YYYY-MM
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const {
      start_date = getFirstOfMonth(),
      end_date = getToday(),
      llc_id,
      include_status = ['open', 'paid'],
      group_by = 'month',
    } = body;

    // Fetch all invoices (all statuses) but filter by billing period range
    const allInvoices = await base44.asServiceRole.entities.AccountingInvoice.list();

    // Filter by period_start/period_end range and status
    const invoices = allInvoices.filter(inv => {
      const inPeriodRange = inv.period_start && inv.period_end &&
        inv.period_start <= end_date && inv.period_end >= start_date;
      const inStatus = include_status.includes(inv.status);
      const inLLC = !llc_id || inv.llc_id === llc_id;
      return inPeriodRange && inStatus && inLLC;
    });

    // Group by period or month
    const periodData = {};

    for (const invoice of invoices) {
      let groupKey;
      if (group_by === 'month') {
        groupKey = getMonthKey(invoice.period_start || invoice.date);
      } else {
        groupKey = `${invoice.period_start} to ${invoice.period_end}`;
      }

      if (!periodData[groupKey]) {
        periodData[groupKey] = {
          group_key: groupKey,
          period_start: invoice.period_start,
          period_end: invoice.period_end,
          invoice_count: 0,
          total_amount: 0,
          paid_amount: 0,
          open_amount: 0,
        };
      }

      periodData[groupKey].invoice_count++;
      periodData[groupKey].total_amount += invoice.total || 0;
      if (invoice.status === 'paid') {
        periodData[groupKey].paid_amount += invoice.total || 0;
      } else if (include_status.includes('open') && invoice.status === 'open') {
        periodData[groupKey].open_amount += invoice.total || 0;
      }
    }

    const report = Object.values(periodData).map(data => ({
      group_key: data.group_key,
      period_start: data.period_start,
      period_end: data.period_end,
      invoice_count: data.invoice_count,
      total_revenue: Math.round(data.total_amount * 100) / 100,
      paid_revenue: Math.round(data.paid_amount * 100) / 100,
      open_revenue: Math.round(data.open_amount * 100) / 100,
    }));

    // Sort by period
    if (group_by === 'month') {
      report.sort((a, b) => a.group_key.localeCompare(b.group_key));
    } else {
      report.sort((a, b) => (a.period_start || '').localeCompare(b.period_start || ''));
    }

    const totalRevenue = report.reduce((sum, p) => sum + p.total_revenue, 0);
    const totalPaid = report.reduce((sum, p) => sum + p.paid_revenue, 0);

    return Response.json({
      report_type: 'revenue_by_period',
      period: { start: start_date, end: end_date },
      group_by,
      generated_at: new Date().toISOString(),
      total_revenue: Math.round(totalRevenue * 100) / 100,
      total_paid: Math.round(totalPaid * 100) / 100,
      total_open: Math.round((totalRevenue - totalPaid) * 100) / 100,
      period_count: report.length,
      invoice_count: invoices.length,
      data: report,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});