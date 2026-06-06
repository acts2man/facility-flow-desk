/**
 * getRevenueByFacilityReport
 * 
 * Sums invoices by facility_id, filtered by date range.
 * Includes open + paid invoices.
 * 
 * Payload:
 *   start_date: YYYY-MM-DD (optional, defaults to 1st of month)
 *   end_date: YYYY-MM-DD (optional, defaults to today)
 *   llc_id: optional filter
 *   include_status: array of statuses to include (default: ['open', 'paid'])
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

    // Fetch invoices within date range
    const query = {
      date: { $gte: start_date, $lte: end_date },
      status: { $in: include_status },
    };
    if (llc_id) query.llc_id = llc_id;

    const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter(query);

    // Group by facility
    const facilityData = {};
    for (const invoice of invoices) {
      const facilityId = invoice.facility_id || 'Unknown';
      if (!facilityData[facilityId]) {
        facilityData[facilityId] = {
          facility_id: facilityId,
          invoice_count: 0,
          total_amount: 0,
          paid_amount: 0,
          open_amount: 0,
        };
      }
      facilityData[facilityId].invoice_count++;
      facilityData[facilityId].total_amount += invoice.total || 0;
      if (invoice.status === 'paid') {
        facilityData[facilityId].paid_amount += invoice.total || 0;
      } else {
        facilityData[facilityId].open_amount += invoice.total || 0;
      }
    }

    // Resolve facility names
    const facilityIds = Object.keys(facilityData).filter(fid => fid !== 'Unknown');
    const facilities = facilityIds.length > 0
      ? await base44.asServiceRole.entities.Facility.filter({ id: { $in: facilityIds } })
      : [];

    const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));

    const report = [];
    for (const [facilityId, data] of Object.entries(facilityData)) {
      const facility = facilityMap[facilityId];
      report.push({
        facility_id: facilityId,
        facility_name: facility?.name || 'Unknown Facility',
        invoice_count: data.invoice_count,
        total_revenue: Math.round(data.total_amount * 100) / 100,
        paid_revenue: Math.round(data.paid_amount * 100) / 100,
        open_revenue: Math.round(data.open_amount * 100) / 100,
      });
    }

    report.sort((a, b) => b.total_revenue - a.total_revenue);

    const totalRevenue = report.reduce((sum, f) => sum + f.total_revenue, 0);
    const totalPaid = report.reduce((sum, f) => sum + f.paid_revenue, 0);

    return Response.json({
      report_type: 'revenue_by_facility',
      period: { start: start_date, end: end_date },
      generated_at: new Date().toISOString(),
      total_revenue: Math.round(totalRevenue * 100) / 100,
      total_paid: Math.round(totalPaid * 100) / 100,
      total_open: Math.round((totalRevenue - totalPaid) * 100) / 100,
      facility_count: report.length,
      invoice_count: invoices.length,
      data: report,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});