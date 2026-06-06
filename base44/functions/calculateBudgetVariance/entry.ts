import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * Calculates budget variance for a facility/category/month.
 *
 * Input: { facility_id, expense_category_id, month }
 * month format: YYYY-MM (e.g., 2026-03)
 *
 * Returns: {
 *   facility_id,
 *   expense_category_id,
 *   month,
 *   actual_spend,
 *   budget_amount,
 *   variance (negative = under budget, positive = over),
 *   percentage_variance (% over/under),
 *   status (on_track, under_budget, over_budget)
 * }
 */

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { facility_id, expense_category_id, month } = await req.json();

    if (!facility_id || !expense_category_id || !month) {
      return Response.json(
        { error: 'facility_id, expense_category_id, and month required' },
        { status: 400 }
      );
    }

    // Validate month format YYYY-MM
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return Response.json({ error: 'month must be YYYY-MM format' }, { status: 400 });
    }

    // Fetch FacilityBudget
    const budgets = await base44.entities.FacilityBudget.filter({
      facility_id,
      expense_category_id,
      budget_month: month,
    });

    const budget = budgets[0];
    const budgetAmount = budget ? budget.budget_amount : 0;

    // Fetch all transactions for this facility in this month to get allocations
    const monthStart = `${month}-01`;
    const monthEnd = `${month}-31`; // Will still work for months with fewer days

    const transactions = await base44.entities.BankTransaction.filter({
      facility_id,
    });

    // Filter transactions by month and get allocations for this category
    const relevantTransactions = transactions.filter(t => {
      if (!t.transaction_date) return false;
      return t.transaction_date.startsWith(month);
    });

    const transactionIds = new Set(relevantTransactions.map(t => t.id));

    // Fetch all allocations for these transactions and this category
    const allocations = await base44.entities.TransactionAllocation.filter({
      expense_category_id,
    });

    const relevantAllocations = allocations.filter(a =>
      transactionIds.has(a.bank_transaction_id)
    );

    // Calculate actual spend
    const actualSpend = relevantAllocations.reduce((sum, a) => sum + (a.amount || 0), 0);

    // Calculate variance
    const variance = actualSpend - budgetAmount;
    const percentageVariance = budgetAmount > 0 ? (variance / budgetAmount) * 100 : 0;

    // Determine status
    let status = 'on_track';
    if (variance > 0) status = 'over_budget';
    if (variance < -budgetAmount * 0.1) status = 'under_budget'; // More than 10% under

    return Response.json({
      facility_id,
      expense_category_id,
      month,
      actual_spend: Math.round(actualSpend * 100) / 100,
      budget_amount: Math.round(budgetAmount * 100) / 100,
      variance: Math.round(variance * 100) / 100,
      percentage_variance: Math.round(percentageVariance * 100) / 100,
      status,
      allocation_count: relevantAllocations.length,
      transaction_count: relevantTransactions.length,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});