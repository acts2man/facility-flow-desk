/**
 * qbMigrationValidate
 * Accepts a parsed multi-tab workbook (JSON) and returns a full validation report
 * without writing anything to the database.
 *
 * Payload: { tabs: { Residents: [], Billing_Profiles: [], Invoices: [], Payments: [], Notes: [], ... } }
 * Returns: { valid: bool, errors: [], warnings: [], tab_summaries: {}, facility_mismatches: [], llc_mismatches: [] }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const REQUIRED_TABS = ["Residents", "Billing_Profiles", "Invoices", "Payments", "Notes", "Unmatched_Vacancy_Tracker", "Fuzzy_Duplicates", "Audit_Log"];

const REQUIRED_FIELDS = {
  Residents:        ["person_key", "first_name", "last_name", "dob", "status"],
  Billing_Profiles: ["person_key", "qb_customer_id", "llc_id", "payer_canonical"],
  Invoices:         ["person_key", "qb_customer_id", "llc_id", "invoice_number", "invoice_date", "amount"],
  Payments:         ["person_key", "qb_customer_id", "llc_id", "payment_date", "amount"],
  Notes:            ["person_key", "qb_customer_id", "llc_id", "note_text_verbatim"],
};

const VALID_STATUSES = ["new","pre_assess_scheduled","pre_assess_complete","in_person_scheduled","in_person_complete","facility_tour","decision_pending","placed","hospitalized","er","pending_vacancy","discharged","voluntary_left","evicted","deceased","archived","active","pending","moved_out"];
const VALID_BILLING_TYPES = ["recuperative","long_term","private_pay","supplemental","other","","null"];
const VALID_RATE_TYPES = ["daily","monthly","","null"];

function parseDateFlexible(val) {
  if (!val || !val.trim()) return null;
  const s = val.trim();
  // ISO
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // M/D/YYYY or MM/DD/YYYY
  const parts = s.split("/");
  if (parts.length === 3) {
    const [m, d, y] = parts;
    if (y.length === 4) return `${y}-${m.padStart(2,"0")}-${d.padStart(2,"0")}`;
  }
  // Try native parse
  const dt = new Date(s);
  if (!isNaN(dt.getTime())) return dt.toISOString().slice(0,10);
  return null;
}

async function fetchAll(entity, pageSize = 200) {
  const results = [];
  let skip = 0;
  while (true) {
    const page = await entity.list(undefined, pageSize, skip);
    results.push(...page);
    if (page.length < pageSize) break;
    skip += pageSize;
  }
  return results;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const allowed = ["admin", "owner", "accounting_admin"];
    const assignments = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_email: user.email }).catch(() => []);
    const fr = assignments?.[0]?.assigned_role || null;
    if (!allowed.includes(user.role) && !["accounting_manager", "app_manager", "executive_director"].includes(fr)) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    const { tabs } = await req.json();

    // Check all required tabs present
    const missingTabs = REQUIRED_TABS.filter(t => !tabs[t]);
    if (missingTabs.length > 0) {
      return Response.json({
        valid: false,
        blocking: true,
        errors: missingTabs.map(t => ({ tab: t, row: null, message: `Missing required tab: ${t}. Use the SAC_Resident_Import_Template.xlsx to ensure correct format.` })),
        warnings: [],
        tab_summaries: {},
      });
    }

    // Load CRM data for cross-checks
    const [facilities, llcs, payerAliases] = await Promise.all([
      fetchAll(base44.asServiceRole.entities.Facility),
      fetchAll(base44.asServiceRole.entities.LLC),
      fetchAll(base44.asServiceRole.entities.PayerAlias),
    ]);

    const facilityNameSet = new Set(facilities.map(f => f.name?.trim().toLowerCase()));
    const llcNameSet = new Set(llcs.map(l => l.name?.trim().toLowerCase()));
    const payerCanonicalSet = new Set(payerAliases.map(p => p.canonical?.trim().toLowerCase()).filter(Boolean));
    const payerAliasSet = new Set(payerAliases.map(p => p.alias?.trim().toLowerCase()).filter(Boolean));

    const errors = [];
    const warnings = [];
    const tabSummaries = {};
    const facilityMismatches = new Set();
    const llcMismatches = new Set();

    // Build person_key set from Residents
    const personKeys = new Set((tabs.Residents || []).map(r => r.person_key).filter(Boolean));
    // Build (qb_customer_id, llc_id) set from Billing_Profiles
    const bpKeys = new Set((tabs.Billing_Profiles || []).map(b => `${b.qb_customer_id}||${b.llc_id}`).filter(b => b !== "||"));

    for (const tabName of REQUIRED_TABS) {
      const rows = tabs[tabName] || [];
      tabSummaries[tabName] = { total: rows.length, errors: 0, warnings: 0 };
      const reqFields = REQUIRED_FIELDS[tabName];

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const rowNum = i + 2; // 1-based + header

        // Required field check
        if (reqFields) {
          for (const field of reqFields) {
            if (!row[field] || !String(row[field]).trim()) {
              errors.push({ tab: tabName, row: rowNum, message: `Missing required field: ${field}` });
              tabSummaries[tabName].errors++;
            }
          }
        }

        // Tab-specific checks
        if (tabName === "Residents") {
          // Status enum
          if (row.status && !VALID_STATUSES.includes(row.status.trim().toLowerCase())) {
            errors.push({ tab: tabName, row: rowNum, message: `Invalid status: "${row.status}". Must be one of: ${VALID_STATUSES.join(", ")}` });
            tabSummaries[tabName].errors++;
          }
          // DOB format
          if (row.dob && row.dob.trim()) {
            const parsed = parseDateFlexible(row.dob);
            if (!parsed) {
              errors.push({ tab: tabName, row: rowNum, message: `Cannot parse DOB: "${row.dob}". Use YYYY-MM-DD or MM/DD/YYYY` });
              tabSummaries[tabName].errors++;
            }
          }
          // Facility name check
          if (row.assigned_facility_name && row.assigned_facility_name.trim()) {
            const fName = row.assigned_facility_name.trim().toLowerCase();
            if (!facilityNameSet.has(fName)) {
              facilityMismatches.add(row.assigned_facility_name.trim());
              errors.push({ tab: tabName, row: rowNum, message: `Facility not found in CRM: "${row.assigned_facility_name}". Create or fix before importing.` });
              tabSummaries[tabName].errors++;
            }
          }
        }

        if (tabName === "Billing_Profiles") {
          // Cross-tab: person_key must exist in Residents
          if (row.person_key && !personKeys.has(row.person_key)) {
            errors.push({ tab: tabName, row: rowNum, message: `person_key "${row.person_key}" not found in Residents tab` });
            tabSummaries[tabName].errors++;
          }
          // LLC check
          if (row.llc_id && row.llc_id.trim()) {
            if (!llcNameSet.has(row.llc_id.trim().toLowerCase())) {
              llcMismatches.add(row.llc_id.trim());
              errors.push({ tab: tabName, row: rowNum, message: `LLC not found in CRM: "${row.llc_id}". Create or fix before importing.` });
              tabSummaries[tabName].errors++;
            }
          }
          // Payer canonical check
          if (row.payer_canonical && row.payer_canonical.trim()) {
            const pc = row.payer_canonical.trim().toLowerCase();
            if (!payerCanonicalSet.has(pc) && !payerAliasSet.has(pc)) {
              warnings.push({ tab: tabName, row: rowNum, message: `Unknown payer_canonical: "${row.payer_canonical}". A pending PayerAlias will be created.` });
              tabSummaries[tabName].warnings++;
            }
          }
          // billing_type enum
          if (row.billing_type && !VALID_BILLING_TYPES.includes(row.billing_type.trim().toLowerCase())) {
            errors.push({ tab: tabName, row: rowNum, message: `Invalid billing_type: "${row.billing_type}"` });
            tabSummaries[tabName].errors++;
          }
          // rate_type enum
          if (row.rate_type && !VALID_RATE_TYPES.includes(row.rate_type.trim().toLowerCase())) {
            errors.push({ tab: tabName, row: rowNum, message: `Invalid rate_type: "${row.rate_type}"` });
            tabSummaries[tabName].errors++;
          }
        }

        if (["Invoices", "Payments", "Notes"].includes(tabName)) {
          // Cross-tab: person_key must exist in Residents
          if (row.person_key && !personKeys.has(row.person_key)) {
            errors.push({ tab: tabName, row: rowNum, message: `person_key "${row.person_key}" not found in Residents tab` });
            tabSummaries[tabName].errors++;
          }
          // Cross-tab: (qb_customer_id, llc_id) must exist in Billing_Profiles
          const bpKey = `${row.qb_customer_id}||${row.llc_id}`;
          if (row.qb_customer_id && row.llc_id && !bpKeys.has(bpKey)) {
            errors.push({ tab: tabName, row: rowNum, message: `(qb_customer_id: "${row.qb_customer_id}", llc_id: "${row.llc_id}") not found in Billing_Profiles tab` });
            tabSummaries[tabName].errors++;
          }
        }
      }
    }

    const totalErrors = errors.length;
    const valid = totalErrors === 0;

    return Response.json({
      valid,
      blocking: !valid,
      errors,
      warnings,
      tab_summaries: tabSummaries,
      facility_mismatches: [...facilityMismatches],
      llc_mismatches: [...llcMismatches],
    });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }
});