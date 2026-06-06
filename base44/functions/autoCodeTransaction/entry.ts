import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * Auto-categorizes a BankTransaction using smart fallback logic:
 * 1. Try VendorRule match — case-insensitive SUBSTRING match against
 *    bank-row description (NOT exact). Mirrors what the UI coding modal
 *    (src/pages/ExpenseCoding.jsx) does so the two paths can never
 *    disagree on what auto-applies. Resolved FU-33.
 * 2. If no match, use DefaultExpenseProfile for facility
 * 3. If neither, flag as uncategorized (pending manual review)
 *
 * Input: { bank_transaction_id }
 * Returns: { success, transaction_id, method, allocations, flagged_for_review,
 *            matched_rule_id?, matched_rule_pattern? }
 *
 * Diagnostic: when method === 'vendor_rule', the response includes the
 * matched rule's id and vendor_name so the call site (and any debugging
 * scan) can see exactly which rule fired.
 */

function normalizeVendorName(name) {
  if (!name) return '';
  return name
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .trim();
}

/**
 * Whole-word substring match using \b word boundaries. Identical
 * semantics to src/pages/ExpenseCoding.jsx so UI and backend never
 * disagree on what auto-applies. Compared case-insensitively against
 * the same haystack the UI uses (vendor_name || description).
 *
 * Examples:
 *   rule "CITY OF SAC WATER" → matches "CITY OF SAC WATER UTIL PYMT"
 *   rule "PG"                → does NOT match "PGANDE"
 */
function vendorMatchesRule(transactionVendor, ruleVendor) {
  if (!transactionVendor || !ruleVendor) return false;
  const escaped = ruleVendor.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`).test(transactionVendor.toLowerCase());
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { bank_transaction_id } = await req.json();

    if (!bank_transaction_id) {
      return Response.json({ error: 'bank_transaction_id required' }, { status: 400 });
    }

    // Fetch the bank transaction
    const transaction = await base44.entities.BankTransaction.filter({ id: bank_transaction_id }).then(r => r[0]);

    if (!transaction) {
      return Response.json({ error: 'BankTransaction not found' }, { status: 404 });
    }

    // Description used for matching — same data the UI sees. Bank importer
    // populates description verbatim; vendor_name is a CSV-mapping optional.
    // The UI matches against (vendor_name || description); mirror that.
    const matchHaystack = transaction.vendor_name || transaction.description || '';
    const normalizedVendor = normalizeVendorName(matchHaystack); // diagnostic-only

    let suggestedAllocations = [];
    let method = null;
    let flaggedForReview = false;
    let matchedRuleId = null;
    let matchedRulePattern = null;

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 1: Try VendorRule match — case-insensitive SUBSTRING. FU-33 resolved.
    // ─────────────────────────────────────────────────────────────────────────
    if (matchHaystack) {
      const vendorRules = await base44.entities.VendorRule.list();
      // Active-only, longest pattern first — more-specific rules win when
      // two patterns both happen to satisfy the \b boundaries against the
      // same description.
      const activeRules = vendorRules
        .filter(r => r.is_active !== false)
        .sort((a, b) => (b.vendor_name || '').length - (a.vendor_name || '').length);
      const matchedRule = activeRules.find(rule => vendorMatchesRule(matchHaystack, rule.vendor_name || ''));

      if (matchedRule && matchedRule.allocation_rules && matchedRule.allocation_rules.length > 0) {
        suggestedAllocations = matchedRule.allocation_rules.map(rule => ({
          bank_transaction_id: bank_transaction_id,
          expense_category_id: rule.category_id,
          amount: (transaction.amount * rule.percentage) / 100,
          percentage: rule.percentage,
          source: 'vendor_rule',
        }));
        method = 'vendor_rule';
        matchedRuleId = matchedRule.id;
        matchedRulePattern = matchedRule.vendor_name || null;
        console.info('[autoCodeTransaction] VendorRule match', {
          transaction_id: bank_transaction_id,
          rule_id: matchedRule.id,
          rule_pattern: matchedRule.vendor_name,
          description: matchHaystack,
        });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 2: If no VendorRule match, try DefaultExpenseProfile
    // ─────────────────────────────────────────────────────────────────────────
    if (suggestedAllocations.length === 0 && transaction.facility_id) {
      const defaultProfiles = await base44.entities.DefaultExpenseProfile.filter({
        facility_id: transaction.facility_id,
      }, 'priority_order');

      if (defaultProfiles.length > 0) {
        const totalPercentage = defaultProfiles.reduce((sum, p) => sum + (p.default_percentage || 0), 0);

        // Only use if percentages sum to 100 (or close due to rounding)
        if (Math.abs(totalPercentage - 100) < 0.5) {
          suggestedAllocations = defaultProfiles.map(profile => ({
            bank_transaction_id: bank_transaction_id,
            expense_category_id: profile.expense_category_id,
            amount: (transaction.amount * profile.default_percentage) / 100,
            percentage: profile.default_percentage,
            source: 'default_profile',
          }));
          method = 'default_profile';
        }
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 3: If neither exists, flag for manual review
    // ─────────────────────────────────────────────────────────────────────────
    if (suggestedAllocations.length === 0) {
      method = 'none';
      flaggedForReview = true;
    }

    // Create allocations if we have suggestions
    let createdAllocationIds = [];
    if (suggestedAllocations.length > 0) {
      const created = await base44.entities.TransactionAllocation.bulkCreate(suggestedAllocations);
      createdAllocationIds = created.map(a => a.id);
    }

    return Response.json({
      success: true,
      transaction_id: bank_transaction_id,
      method,
      allocation_count: suggestedAllocations.length,
      allocation_ids: createdAllocationIds,
      flagged_for_review: flaggedForReview,
      normalized_vendor: normalizedVendor,
      matched_rule_id: matchedRuleId,
      matched_rule_pattern: matchedRulePattern,
      suggested_allocations: suggestedAllocations,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});