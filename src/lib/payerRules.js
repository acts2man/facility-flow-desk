/**
 * Payer Rules Engine — single source of truth for billing logic labels and lookups.
 * Used by PayerAliases page, BillingProfileSection, and invoice generation.
 */

export const BILLING_RULE_LABELS = {
  billing_type: {
    daily: "Daily Rate",
    monthly: "Monthly Flat Rate",
    flat_fee: "Flat Fee",
  },
  invoice_schedule: {
    "15th_and_last": "15th (days 1–15) & Last Day (days 16–end)",
    "last_day_of_month": "Last Day of Month",
    "1st_of_month": "1st of Month",
    "20th_of_month": "20th of Month",
    "15th_of_month": "15th of Month",
    "manual": "Manual / On-Demand",
  },
  billing_period_direction: {
    forward: "Forward (bill in advance)",
    reverse: "Reverse (bill after period ends)",
  },
  billing_calculation_method: {
    full_month_flat: "Full Month Flat Rate",
    daily_rate_by_days: "Daily Rate × Days Present",
    split_15_50_rule: "100% first 15 days / 50% second 15 days",
    prorate_by_days: "Prorated by Days",
    manual: "Manual Calculation",
  },
  pause_logic_type: {
    recuperative_rules: "Recuperative Rules (pause when resident leaves)",
    long_term_rules: "Long-Term Rules (tiered: 100%/50%/$0)",
    none: "No Pause Logic",
    hospitalization_only: "Pause on Hospitalization / SNF Only",
    manual_override: "Manual Override Only",
  },
};

/**
 * Returns the canonical PayerAlias record for a given payer name string.
 * Used to look up billing rules from within BillingProfile forms.
 */
export function resolvePayerAlias(payerName, aliases) {
  if (!payerName || !aliases?.length) return null;
  const q = payerName.trim().toLowerCase();
  return (
    aliases.find(a => a.alias?.toLowerCase() === q) ||
    aliases.find(a => a.canonical?.toLowerCase() === q) ||
    aliases.find(a =>
      a.alias?.toLowerCase().includes(q) || q.includes(a.alias?.toLowerCase())
    ) ||
    null
  );
}

/**
 * Canonical billing rule configs — the ground-truth defaults seeded into the DB.
 * Update these if billing rules change. Sync to DB via the "Seed Defaults" button.
 */
export const DEFAULT_PAYER_RULES = [
  {
    alias: "MasterCare Recuperative",
    canonical: "mastercare_recuperative",
    category: "government",
    active: true,
    billing_type: "daily",
    invoice_schedule: "15th_and_last",
    billing_period_direction: "reverse",
    billing_calculation_method: "daily_rate_by_days",
    split_15_50_logic: false,
    pause_logic_type: "recuperative_rules",
    requires_manual_portal_upload: false,
    alert_bookkeeping_on_generation: false,
    manual_only: false,
    automation_enabled: false,
    payment_terms_days: 30,
    notes: "Bill 1st–15th on the 15th; bill 16th–end on last day of month. Pause billing based on recuperative rules when resident leaves.",
  },
  {
    alias: "MasterCare Long-Term",
    canonical: "mastercare_long_term",
    category: "government",
    active: true,
    billing_type: "monthly",
    invoice_schedule: "last_day_of_month",
    billing_period_direction: "reverse",
    billing_calculation_method: "split_15_50_rule",
    split_15_50_logic: true,
    pause_logic_type: "none",
    requires_manual_portal_upload: false,
    alert_bookkeeping_on_generation: false,
    manual_only: false,
    automation_enabled: false,
    payment_terms_days: 30,
    notes: "Monthly flat rate billed on last day. MasterCare pays in reverse. 100% first 15 days / 50% second 15 days if resident is out.",
  },
  {
    alias: "Private Pay",
    canonical: "private_pay",
    category: "private",
    active: true,
    billing_type: "monthly",
    invoice_schedule: "20th_of_month",
    billing_period_direction: "forward",
    billing_calculation_method: "full_month_flat",
    split_15_50_logic: false,
    pause_logic_type: "none",
    requires_manual_portal_upload: false,
    alert_bookkeeping_on_generation: false,
    manual_only: false,
    automation_enabled: false,
    payment_terms_days: 30,
    notes: "Bill on the 20th for the following month. No hospitalization/SNF billing pause logic.",
  },
  {
    alias: "Alta",
    canonical: "alta",
    category: "insurance",
    active: true,
    billing_type: "monthly",
    invoice_schedule: "1st_of_month",
    billing_period_direction: "forward",
    billing_calculation_method: "full_month_flat",
    split_15_50_logic: false,
    pause_logic_type: "manual_override",
    requires_manual_portal_upload: true,
    alert_bookkeeping_on_generation: true,
    manual_only: false,
    automation_enabled: false,
    payment_terms_days: 30,
    notes: "Bill on the 1st. Invoice created in CRM, then bookkeeping must manually upload to Alta portal. Alert triggered on generation.",
  },
  {
    alias: "ASC",
    canonical: "asc",
    category: "insurance",
    active: true,
    billing_type: "monthly",
    invoice_schedule: "20th_of_month",
    billing_period_direction: "forward",
    billing_calculation_method: "full_month_flat",
    split_15_50_logic: false,
    pause_logic_type: "manual_override",
    requires_manual_portal_upload: false,
    alert_bookkeeping_on_generation: false,
    manual_only: false,
    automation_enabled: false,
    payment_terms_days: 30,
    notes: "Bill on the 20th.",
  },
  {
    alias: "ILS",
    canonical: "ils",
    category: "government",
    active: true,
    billing_type: "monthly",
    invoice_schedule: "15th_of_month",
    billing_period_direction: "forward",
    billing_calculation_method: "full_month_flat",
    split_15_50_logic: false,
    pause_logic_type: "manual_override",
    requires_manual_portal_upload: false,
    alert_bookkeeping_on_generation: false,
    manual_only: false,
    automation_enabled: false,
    payment_terms_days: 30,
    notes: "Bill on the 15th.",
  },
  {
    alias: "Kaiser",
    canonical: "kaiser",
    category: "insurance",
    active: true,
    billing_type: "monthly",
    invoice_schedule: "manual",
    billing_period_direction: "forward",
    billing_calculation_method: "manual",
    split_15_50_logic: false,
    pause_logic_type: "manual_override",
    requires_manual_portal_upload: true,
    alert_bookkeeping_on_generation: true,
    manual_only: true,
    automation_enabled: false,
    payment_terms_days: 30,
    notes: "Manual invoicing only. Automation not yet configured. Bookkeeping alert on each invoice.",
  },
  {
    alias: "Sutter",
    canonical: "sutter",
    category: "insurance",
    active: true,
    billing_type: "monthly",
    invoice_schedule: "manual",
    billing_period_direction: "forward",
    billing_calculation_method: "manual",
    split_15_50_logic: false,
    pause_logic_type: "manual_override",
    requires_manual_portal_upload: true,
    alert_bookkeeping_on_generation: true,
    manual_only: true,
    automation_enabled: false,
    payment_terms_days: 30,
    notes: "Manual invoicing only. Automation not yet configured. Bookkeeping alert on each invoice.",
  },
  {
    alias: "CalAIM",
    canonical: "calaim",
    category: "government",
    active: true,
    billing_type: "monthly",
    invoice_schedule: "manual",
    billing_period_direction: "forward",
    billing_calculation_method: "manual",
    split_15_50_logic: false,
    pause_logic_type: "manual_override",
    requires_manual_portal_upload: false,
    alert_bookkeeping_on_generation: false,
    manual_only: true,
    automation_enabled: false,
    payment_terms_days: 30,
    notes: "Manual invoicing.",
  },
];