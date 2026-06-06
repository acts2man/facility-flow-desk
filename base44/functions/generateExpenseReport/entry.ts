import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * Generates expense reports from TransactionAllocation data.
 *
 * Input: {
 *   report_type: "by_facility" | "by_category" | "by_vendor" | "portfolio",
 *   start_date: "YYYY-MM-DD" (optional),
 *   end_date: "YYYY-MM-DD" (optional),
 *   facility_id: string (optional, filters results),
 *   category_id: string (optional, filters results)
 * }
 *
 * Returns: { report_type, data: [...], summary: {...} }
 */

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const {
      report_type,
      start_date,
      end_date,
      facility_id,
      category_id,
    } = await req.json();

    if (!report_type || !['by_facility', 'by_category', 'by_vendor', 'portfolio'].includes(report_type)) {
      return Response.json(
        { error: 'Invalid report_type. Must be: by_facility, by_category, by_vendor, or portfolio' },
        { status: 400 }
      );
    }

    // Fetch all allocations
    const allocations = await base44.entities.TransactionAllocation.list('', 10000);

    // Fetch all transactions for enrichment
    const transactions = await base44.entities.BankTransaction.list('', 10000);
    const transactionMap = new Map(transactions.map(t => [t.id, t]));

    // Filter allocations by criteria
    let filtered = allocations.filter(a => {
      const txn = transactionMap.get(a.bank_transaction_id);
      if (!txn) return false;

      // Date range filter
      if (start_date && txn.transaction_date < start_date) return false;
      if (end_date && txn.transaction_date > end_date) return false;

      // Facility filter
      if (facility_id && txn.facility_id !== facility_id) return false;

      // Category filter
      if (category_id && a.expense_category_id !== category_id) return false;

      return true;
    });

    let data = [];
    let summary = {};

    // ─────────────────────────────────────────────────────────────────────────
    // BY FACILITY: Group by facility, then by month
    // ─────────────────────────────────────────────────────────────────────────
    if (report_type === 'by_facility') {
      const facilityGroups = {};

      filtered.forEach(a => {
        const txn = transactionMap.get(a.bank_transaction_id);
        const fid = txn.facility_id || 'unknown';
        const month = txn.transaction_date ? txn.transaction_date.substring(0, 7) : 'unknown';
        const key = `${fid}|${month}`;

        if (!facilityGroups[key]) {
          facilityGroups[key] = {
            facility_id: fid,
            month,
            total: 0,
            count: 0,
          };
        }

        facilityGroups[key].total += a.amount || 0;
        facilityGroups[key].count += 1;
      });

      data = Object.values(facilityGroups)
        .map(item => ({
          facility_id: item.facility_id,
          month: item.month,
          total_expenses: Math.round(item.total * 100) / 100,
          transaction_count: item.count,
        }))
        .sort((a, b) => {
          if (a.facility_id !== b.facility_id) return a.facility_id.localeCompare(b.facility_id);
          return a.month.localeCompare(b.month);
        });

      const totalExpenses = data.reduce((sum, item) => sum + item.total_expenses, 0);
      summary = {
        total_expenses: Math.round(totalExpenses * 100) / 100,
        allocation_count: filtered.length,
        facility_count: new Set(data.map(d => d.facility_id)).size,
        period_count: new Set(data.map(d => d.month)).size,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // BY CATEGORY: Total spend per category
    // ─────────────────────────────────────────────────────────────────────────
    else if (report_type === 'by_category') {
      const categoryGroups = {};

      filtered.forEach(a => {
        const cid = a.expense_category_id || 'uncategorized';

        if (!categoryGroups[cid]) {
          categoryGroups[cid] = {
            category_id: cid,
            total: 0,
            count: 0,
          };
        }

        categoryGroups[cid].total += a.amount || 0;
        categoryGroups[cid].count += 1;
      });

      data = Object.values(categoryGroups)
        .map(item => ({
          category_id: item.category_id,
          total_spend: Math.round(item.total * 100) / 100,
          transaction_count: item.count,
        }))
        .sort((a, b) => b.total_spend - a.total_spend);

      const totalSpend = data.reduce((sum, item) => sum + item.total_spend, 0);
      summary = {
        total_spend: Math.round(totalSpend * 100) / 100,
        allocation_count: filtered.length,
        category_count: data.length,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // BY VENDOR: Total spend grouped by vendor_name
    // ─────────────────────────────────────────────────────────────────────────
    else if (report_type === 'by_vendor') {
      const vendorGroups = {};

      filtered.forEach(a => {
        const txn = transactionMap.get(a.bank_transaction_id);
        const vendor = txn.vendor_name || txn.description || 'unknown';

        if (!vendorGroups[vendor]) {
          vendorGroups[vendor] = {
            vendor_name: vendor,
            total: 0,
            count: 0,
          };
        }

        vendorGroups[vendor].total += a.amount || 0;
        vendorGroups[vendor].count += 1;
      });

      data = Object.values(vendorGroups)
        .map(item => ({
          vendor_name: item.vendor_name,
          total_spend: Math.round(item.total * 100) / 100,
          transaction_count: item.count,
        }))
        .sort((a, b) => b.total_spend - a.total_spend);

      const totalSpend = data.reduce((sum, item) => sum + item.total_spend, 0);
      summary = {
        total_spend: Math.round(totalSpend * 100) / 100,
        allocation_count: filtered.length,
        vendor_count: data.length,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // PORTFOLIO: Aggregate across all facilities
    // ─────────────────────────────────────────────────────────────────────────
    else if (report_type === 'portfolio') {
      const portfolioTotal = filtered.reduce((sum, a) => sum + (a.amount || 0), 0);

      // Group by month for trend
      const monthGroups = {};
      filtered.forEach(a => {
        const txn = transactionMap.get(a.bank_transaction_id);
        const month = txn.transaction_date ? txn.transaction_date.substring(0, 7) : 'unknown';

        if (!monthGroups[month]) {
          monthGroups[month] = { month, total: 0, count: 0 };
        }

        monthGroups[month].total += a.amount || 0;
        monthGroups[month].count += 1;
      });

      data = Object.values(monthGroups)
        .map(item => ({
          month: item.month,
          total_expenses: Math.round(item.total * 100) / 100,
          transaction_count: item.count,
        }))
        .sort((a, b) => a.month.localeCompare(b.month));

      const allFacilities = new Set(filtered.map(a => transactionMap.get(a.bank_transaction_id)?.facility_id).filter(Boolean));
      const allCategories = new Set(filtered.map(a => a.expense_category_id).filter(Boolean));

      summary = {
        total_portfolio_spend: Math.round(portfolioTotal * 100) / 100,
        allocation_count: filtered.length,
        facility_count: allFacilities.size,
        category_count: allCategories.size,
        period_count: Object.keys(monthGroups).length,
      };
    }

    return Response.json({
      success: true,
      report_type,
      filters: {
        start_date: start_date || null,
        end_date: end_date || null,
        facility_id: facility_id || null,
        category_id: category_id || null,
      },
      data,
      summary,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});