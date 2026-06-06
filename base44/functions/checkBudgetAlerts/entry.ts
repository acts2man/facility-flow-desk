import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const { facility_id, budget_month } = await req.json();

    if (!facility_id || !budget_month) {
      return Response.json({ error: 'facility_id and budget_month required' }, { status: 400 });
    }

    // Fetch budget and allocation data
    const budgets = await base44.asServiceRole.entities.FacilityBudget.filter({
      facility_id,
      budget_month,
    });

    const allocations = await base44.asServiceRole.entities.TransactionAllocation.list();

    // Fetch existing alerts for this month
    const existingAlerts = await base44.asServiceRole.entities.BudgetAlert.filter({
      facility_id,
      budget_month,
    });

    const createdAlerts = [];

    // Check each budget
    for (const budget of budgets) {
      // Sum allocations for this category in this month
      const categoryAllocations = allocations.filter(a => {
        if (a.expense_category_id !== budget.expense_category_id) return false;
        const txn = allocations._txn_cache?.[a.bank_transaction_id];
        if (!txn) return false;
        return txn.transaction_date?.substring(0, 7) === budget_month && txn.facility_id === facility_id;
      });

      const actualSpend = categoryAllocations.reduce((sum, a) => sum + (a.amount || 0), 0);
      const percentOfBudget = Math.round((actualSpend / budget.budget_amount) * 100);

      // Determine threshold that was hit
      let thresholdHit = null;
      if (percentOfBudget >= 100) thresholdHit = 100;
      else if (percentOfBudget >= 90) thresholdHit = 90;
      else if (percentOfBudget >= 80) thresholdHit = 80;

      if (thresholdHit) {
        // Check if alert already exists for this threshold
        const existingAlert = existingAlerts.find(a =>
          a.expense_category_id === budget.expense_category_id &&
          a.threshold_percentage === thresholdHit
        );

        if (!existingAlert) {
          const newAlert = await base44.asServiceRole.entities.BudgetAlert.create({
            facility_id,
            expense_category_id: budget.expense_category_id,
            budget_month,
            threshold_percentage: thresholdHit,
            actual_spend: actualSpend,
            budgeted_amount: budget.budget_amount,
            percent_of_budget: percentOfBudget,
            status: 'active',
          });
          createdAlerts.push(newAlert);
        }
      }
    }

    return Response.json({
      checked: budgets.length,
      created: createdAlerts.length,
      alerts: createdAlerts,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});