/**
 * getRevenueByPayerReport
 * 
 * Sums invoices by payer (via payer_alias_id).
 * Groups MasterCare variants, Private Pay, etc.
 * 
 * Payload:
 *   start_date: YYYY-MM-DD (optional)
 *   end_date: YYYY-MM-DD (optional)
 *   llc_id: optional filter
 *   include_status: array of statuses (default: ['open', 'paid'])
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function getFirstOfMonth() {
  const today = new Date();
  return new Date(today.getFullYear(), today.getMonth(), 1).toISOString().split('T')[0];
}

function getToday() {
  return new Date().toISOString().split('T')[0];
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
    } = body;

    const query = {
      date: { $gte: start_date, $lte: end_date },
      status: { $in: include_status },
    };
    if (llc_id) query.llc_id = llc_id;

    const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter(query);

    // Group by payer
    const payerData = {};
    for (const invoice of invoices) {
      const payerId = invoice.payer_alias_id || 'Unknown';
      if (!payerData[payerId]) {
        payerData[payerId] = {
          payer_id: payerId,
          invoice_count: 0,
          resident_count: 0,
          total_amount: 0,
          paid_amount: 0,
          open_amount: 0,
          facility_count: 0,
        };
      }
      payerData[payerId].invoice_count++;
      payerData[payerId].total_amount += invoice.total || 0;
      if (invoice.status === 'paid') {
        payerData[payerId].paid_amount += invoice.total || 0;
      } else {
        payerData[payerId].open_amount += invoice.total || 0;
      }
    }

    // Count distinct residents and facilities per payer
    for (const invoice of invoices) {
      const payerId = invoice.payer_alias_id || 'Unknown';
      const residentsKey = `${payerId}_residents`;
      const facilitiesKey = `${payerId}_facilities`;

      if (!payerData[payerId]._residents) payerData[payerId]._residents = new Set();
      if (!payerData[payerId]._facilities) payerData[payerId]._facilities = new Set();

      if (invoice.resident_id) payerData[payerId]._residents.add(invoice.resident_id);
      if (invoice.facility_id) payerData[payerId]._facilities.add(invoice.facility_id);
    }

    for (const payerId in payerData) {
      payerData[payerId].resident_count = payerData[payerId]._residents?.size || 0;
      payerData[payerId].facility_count = payerData[payerId]._facilities?.size || 0;
      delete payerData[payerId]._residents;
      delete payerData[payerId]._facilities;
    }

    // Resolve payer names
    const payerIds = Object.keys(payerData).filter(pid => pid !== 'Unknown');
    const payerAliases = payerIds.length > 0
      ? await base44.asServiceRole.entities.PayerAlias.filter({ id: { $in: payerIds } })
      : [];

    const payerMap = Object.fromEntries(payerAliases.map(p => [p.id, p]));

    const report = [];
    for (const [payerId, data] of Object.entries(payerData)) {
      const payer = payerMap[payerId];
      report.push({
        payer_id: payerId,
        payer_name: payer?.alias || 'Unknown Payer',
        payer_canonical: payer?.canonical || null,
        invoice_count: data.invoice_count,
        resident_count: data.resident_count,
        facility_count: data.facility_count,
        total_revenue: Math.round(data.total_amount * 100) / 100,
        paid_revenue: Math.round(data.paid_amount * 100) / 100,
        open_revenue: Math.round(data.open_amount * 100) / 100,
      });
    }

    report.sort((a, b) => b.total_revenue - a.total_revenue);

    const totalRevenue = report.reduce((sum, p) => sum + p.total_revenue, 0);
    const totalPaid = report.reduce((sum, p) => sum + p.paid_revenue, 0);

    return Response.json({
      report_type: 'revenue_by_payer',
      period: { start: start_date, end: end_date },
      generated_at: new Date().toISOString(),
      total_revenue: Math.round(totalRevenue * 100) / 100,
      total_paid: Math.round(totalPaid * 100) / 100,
      total_open: Math.round((totalRevenue - totalPaid) * 100) / 100,
      payer_count: report.length,
      invoice_count: invoices.length,
      data: report,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});