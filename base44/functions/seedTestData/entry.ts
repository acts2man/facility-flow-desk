import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const VENDORS = [
  { name: "PG&E", amount: 2500 },
  { name: "Costco", amount: 1200 },
  { name: "Amazon", amount: 850 },
  { name: "Sysco", amount: 3500 },
  { name: "Staples", amount: 450 },
];

const EXPENSE_CATEGORIES = [
  { name: "Utilities", group: "Home Operations" },
  { name: "Food Supplies", group: "Resident Care" },
  { name: "Office Supplies", group: "Administrative" },
  { name: "Maintenance", group: "Property" },
];

const FACILITIES = [
  { name: "Abounding Peace Elderly Care", address: "7124 Hayward Dr, Sacramento, CA" },
  { name: "Sunrise Memory Care", address: "2845 Elm Street, Oakland, CA" },
];

function randomDate(start, end) {
  return new Date(start.getTime() + Math.random() * (end.getTime() - start.getTime()));
}

function randomAmount(min, max) {
  return Math.round((Math.random() * (max - min) + min) * 100) / 100;
}

Deno.serve(async (req) => {
  const logs = [];

  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (user?.role !== "admin") {
      return Response.json({ error: "Admin only" }, { status: 403 });
    }

    // STEP 0: FULL RESET - Delete all existing test data (reverse dependency order)
    logs.push("=== STEP 0: FULL RESET ===");
    
    try {
      logs.push("Deleting TransactionAllocations...");
      const allocations = await base44.asServiceRole.entities.TransactionAllocation.list("", 10000);
      for (const a of allocations) {
        await base44.asServiceRole.entities.TransactionAllocation.delete(a.id);
      }
      logs.push(`✓ Deleted ${allocations.length} allocations`);
    } catch (e) {
      logs.push(`ℹ No allocations found`);
    }

    try {
      logs.push("Deleting BankAccounts...");
      const accounts = await base44.asServiceRole.entities.BankAccount.list("", 10000);
      for (const a of accounts) {
        await base44.asServiceRole.entities.BankAccount.delete(a.id);
      }
      logs.push(`✓ Deleted ${accounts.length} accounts`);
    } catch (e) {
      logs.push(`ℹ No accounts found`);
    }

    try {
      logs.push("Deleting FacilityBudgets...");
      const budgets = await base44.asServiceRole.entities.FacilityBudget.list("", 10000);
      for (const b of budgets) {
        await base44.asServiceRole.entities.FacilityBudget.delete(b.id);
      }
      logs.push(`✓ Deleted ${budgets.length} budgets`);
    } catch (e) {
      logs.push(`ℹ No budgets found`);
    }

    try {
      logs.push("Deleting BankTransactions...");
      const txns = await base44.asServiceRole.entities.BankTransaction.list("", 10000);
      for (const t of txns) {
        await base44.asServiceRole.entities.BankTransaction.delete(t.id);
      }
      logs.push(`✓ Deleted ${txns.length} transactions`);
    } catch (e) {
      logs.push(`ℹ No transactions found`);
    }

    try {
      logs.push("Deleting DefaultExpenseProfiles...");
      const profiles = await base44.asServiceRole.entities.DefaultExpenseProfile.list("", 10000);
      for (const p of profiles) {
        await base44.asServiceRole.entities.DefaultExpenseProfile.delete(p.id);
      }
      logs.push(`✓ Deleted ${profiles.length} profiles`);
    } catch (e) {
      logs.push(`ℹ No profiles found`);
    }

    try {
      logs.push("Deleting VendorRules...");
      const rules = await base44.asServiceRole.entities.VendorRule.list("", 10000);
      for (const r of rules) {
        await base44.asServiceRole.entities.VendorRule.delete(r.id);
      }
      logs.push(`✓ Deleted ${rules.length} rules`);
    } catch (e) {
      logs.push(`ℹ No rules found`);
    }

    // STEP 0: Look up a canonical LLC code for seeded records. Seed depends on
    // at least one LLC already existing; we use the first one found. The
    // previous version stuffed user.id into BankAccount.llc_id which never
    // pointed at an LLC at all.
    const seedLlcs = await base44.asServiceRole.entities.LLC.list("", 1);
    if (seedLlcs.length === 0) {
      return Response.json(
        { error: "seedTestData requires at least one LLC to exist; create one first." },
        { status: 422 }
      );
    }
    const seedLlcCode = seedLlcs[0].llc_id || seedLlcs[0].id;
    logs.push(`Using LLC "${seedLlcs[0].name}" (${seedLlcCode}) as seed LLC reference.\n`);

    // STEP 1: Create ExpenseCategories (no dependencies)
    logs.push("\n=== STEP 1: CREATE EXPENSE CATEGORIES ===");
    const createdCategories = [];
    for (const cat of EXPENSE_CATEGORIES) {
      const created = await base44.asServiceRole.entities.ExpenseCategory.create({
        name: cat.name,
        group: cat.group,
        is_active: true,
      });
      createdCategories.push(created);
      logs.push(`✓ Created: ${cat.name}`);
    }
    logs.push(`Created ${createdCategories.length} categories\n`);

    // STEP 2: Create Facilities (no dependencies)
    logs.push("=== STEP 2: CREATE FACILITIES ===");
    const createdFacilities = [];
    for (const fac of FACILITIES) {
      const created = await base44.asServiceRole.entities.Facility.create(fac);
      createdFacilities.push(created);
      logs.push(`✓ Created: ${fac.name}`);
    }
    logs.push(`Created ${createdFacilities.length} facilities\n`);

    // STEP 2B: Create BankAccounts (depends on facilities)
    logs.push("=== STEP 2B: CREATE BANK ACCOUNTS ===");
    const createdAccounts = [];
    for (let i = 0; i < createdFacilities.length; i++) {
      const facility = createdFacilities[i];
      const created = await base44.asServiceRole.entities.BankAccount.create({
        name: `${facility.name} Operating Account`,
        facility_id: facility.id,
        llc_id: seedLlcCode,
      });
      createdAccounts.push(created);
      logs.push(`✓ Created: ${created.name}`);
    }
    logs.push(`Created ${createdAccounts.length} accounts\n`);

    // STEP 3: Create VendorRules (depends on categories)
    logs.push("=== STEP 3: CREATE VENDOR RULES ===");
    const createdRules = [];
    for (let i = 0; i < Math.min(3, VENDORS.length); i++) {
      const vendor = VENDORS[i];
      const category = createdCategories[i % createdCategories.length];
      const created = await base44.asServiceRole.entities.VendorRule.create({
        vendor_name: vendor.name,
        expense_category_id: category.id,
        is_active: true,
        default_allocation_percentage: 100,
      });
      createdRules.push(created);
      logs.push(`✓ Created: ${vendor.name} → ${category.name}`);
    }
    logs.push(`Created ${createdRules.length} rules\n`);

    // STEP 4: Create DefaultExpenseProfiles (depends on facilities + categories, must sum to 100%)
    logs.push("=== STEP 4: CREATE DEFAULT EXPENSE PROFILES ===");
    const createdProfiles = [];
    for (const facility of createdFacilities) {
      const percentPerCategory = Math.round(10000 / createdCategories.length) / 100;
      for (let i = 0; i < createdCategories.length; i++) {
        const category = createdCategories[i];
        // Last one gets remainder to ensure 100%
        const percentage = i === createdCategories.length - 1 
          ? (100 - (percentPerCategory * (createdCategories.length - 1)))
          : percentPerCategory;
        
        const created = await base44.asServiceRole.entities.DefaultExpenseProfile.create({
          facility_id: facility.id,
          expense_category_id: category.id,
          default_percentage: percentage,
          priority_order: i,
        });
        createdProfiles.push(created);
        logs.push(`✓ Created: ${facility.name} → ${category.name} (${percentage}%)`);
      }
    }
    logs.push(`Created ${createdProfiles.length} profiles\n`);

    // STEP 5: Create BankTransactions (depends on facilities + accounts)
    logs.push("=== STEP 5: CREATE BANK TRANSACTIONS ===");
    const createdTransactions = [];
    const today = new Date();
    const thirtyDaysAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);

    for (let i = 0; i < 10; i++) {
      const vendor = VENDORS[Math.floor(Math.random() * VENDORS.length)];
      const account = createdAccounts[Math.floor(Math.random() * createdAccounts.length)];
      const txnDate = randomDate(thirtyDaysAgo, today);
      const amount = randomAmount(vendor.amount * 0.8, vendor.amount * 1.2);

      const created = await base44.asServiceRole.entities.BankTransaction.create({
        bank_account_id: account.id,
        facility_id: account.facility_id,
        amount: amount,
        transaction_date: txnDate.toISOString().split("T")[0],
        description: `Payment to ${vendor.name}`,
        vendor_name: vendor.name,
        status: "pending_coding",
        created_at: new Date().toISOString(),
        created_by_user_id: user.id,
        reconciled: false,
      });
      createdTransactions.push(created);
      logs.push(`✓ Created: ${vendor.name} $${amount} (${account.name})`);
    }
    logs.push(`Created ${createdTransactions.length} transactions\n`);

    // STEP 6: Create TransactionAllocations (depends on transactions + categories)
    logs.push("=== STEP 6: CREATE TRANSACTION ALLOCATIONS ===");
    const createdAllocations = [];
    for (const txn of createdTransactions) {
      const amount = Math.abs(txn.amount || 0);
      const category = createdCategories[Math.floor(Math.random() * createdCategories.length)];
      
      const created = await base44.asServiceRole.entities.TransactionAllocation.create({
        bank_transaction_id: txn.id,
        facility_id: txn.facility_id,
        expense_category_id: category.id,
        resident_id: null,
        amount: Math.round(amount * 100) / 100,
        notes: "Auto-allocated",
      });
      createdAllocations.push(created);
      logs.push(`✓ Created: ${txn.vendor_name} → ${category.name}`);
    }
    logs.push(`Created ${createdAllocations.length} allocations\n`);

    // STEP 7: Create FacilityBudgets (depends on facilities + categories)
    logs.push("=== STEP 7: CREATE FACILITY BUDGETS ===");
    const createdBudgets = [];
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

    for (const facility of createdFacilities) {
      for (const category of createdCategories) {
        const budgetAmount = randomAmount(8000, 25000);
        const created = await base44.asServiceRole.entities.FacilityBudget.create({
          facility_id: facility.id,
          expense_category_id: category.id,
          budget_month: month,
          budget_amount: budgetAmount,
        });
        createdBudgets.push(created);
        logs.push(`✓ Created: ${facility.name} ${category.name} $${budgetAmount} (${month})`);
      }
    }
    logs.push(`Created ${createdBudgets.length} budgets\n`);

    // Success
    logs.push("=== COMPLETE ===");
    const summary = {
      categories: createdCategories.length,
      facilities: createdFacilities.length,
      bank_accounts: createdAccounts.length,
      vendor_rules: createdRules.length,
      default_profiles: createdProfiles.length,
      transactions: createdTransactions.length,
      allocations: createdAllocations.length,
      budgets: createdBudgets.length,
    };

    return Response.json({
      success: true,
      message: "Test data seeded successfully",
      summary,
      logs: logs.slice(-20), // Only return last 20 logs to reduce payload size
    });
  } catch (error) {
    logs.push(`\n✗ FATAL ERROR: ${error.message}`);
    return Response.json({
      success: false,
      error: error.message,
      logs,
    }, { status: 500 });
  }
});