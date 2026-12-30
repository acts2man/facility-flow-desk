/**
 * Data layer for the Facility Operations module (care-home detail → Operations).
 *
 * Covers eleven tables, all keyed to a facility:
 *   facility_utility_account, facility_lease, facility_license,
 *   facility_association, facility_service_contract, facility_maintenance,
 *   facility_insurance_policy
 *   facility_licensing_visit + its children (allegation / deficiency / penalty)
 *
 * THREE RULES THIS MODULE EXISTS TO ENFORCE
 *
 * 1. EVERY READ CARRIES AN EXPLICIT LIMIT. PostgREST silently caps an
 *    unbounded select at 1000 rows, which reads as "that's all there is".
 *    Every select below passes .limit(ROW_LIMIT) so the ceiling is ours.
 *
 * 2. THE ENCRYPTED SECRETS ARE NEVER SELECTED. facility_utility_account and
 *    facility_license each carry `password_encrypted` and
 *    `security_qa_encrypted`; the column lists below name every other column
 *    explicitly so neither ciphertext can reach the client. The only path to a
 *    plaintext value is reveal_facility_credential(), and the only path to
 *    storing one is save_facility_credential() — both PIN-gated, both audited,
 *    both selected by p_field ('password' | 'security_qa'). None of the
 *    *_encrypted / password_last4 / *_updated_at columns is ever written by a
 *    normal insert/update here.
 *
 * 3. WRITES ARE WHITELISTED PER TABLE. Each table declares its writable
 *    columns and their type (see FIELD_TYPES); anything else a form hands over
 *    is dropped. Blank strings become NULL so an empty date/numeric input does
 *    not fail its Postgres cast.
 *
 * Dropdown option lists are transcribed from the tables' CHECK constraints —
 * see OPTIONS. If a constraint changes in Postgres, change it here too.
 */

import { supabase } from "@/lib/supabaseClient";
import { base44 } from "@/api/base44Client";
import { PIN_NOT_SET_MESSAGE } from "@/lib/pinPolicy";
import { readTableFor, filterHasPayRate } from "@/lib/staffTables";

/** Ceiling on every list read in this module. */
export const ROW_LIMIT = 500;

// ---------------------------------------------------------------------------
// Option lists — transcribed from each table's CHECK constraint.
// ---------------------------------------------------------------------------

export const OPTIONS = {
  utility_type: ["electric", "gas", "electric_gas", "water", "sewer", "water_sewer", "trash", "internet_tv", "phone", "other"],
  utility_payment_method: ["auto_ach", "auto_card", "guest_login", "check", "zelle", "manual", "other"],
  utility_status: ["active", "inactive", "not_set_up", "pending"],

  lease_payment_method: ["ach", "check", "zelle", "wire", "auto_debit", "other"],
  lease_status: ["active", "ended", "pending"],

  license_type: ["ccld_rcfe", "city_business_license", "county_business_license", "fire_clearance", "other"],
  license_standing: ["good", "suspended", "expired", "pending", "revoked", "closed"],

  association_role: ["licensee", "administrator", "stationed_administrator", "overseer_administrator", "rbhc", "board_member", "authorized_representative", "other"],
  association_status: ["active", "pending", "removed"],

  service_type: ["landscaping", "pool", "pest_control", "fire_alarm_monitoring", "fire_extinguisher", "hvac_maintenance", "trash", "janitorial", "elevator", "generator", "other"],
  service_frequency: ["weekly", "biweekly", "monthly", "quarterly", "semiannual", "annual", "as_needed"],
  service_status: ["active", "inactive", "pending", "cancelled"],

  maintenance_status: ["open", "waiting_vendor", "completed", "under_warranty", "preventive_due", "cancelled"],
  maintenance_priority: ["emergency", "high", "normal", "low"],

  insurance_coverage_type: ["general_liability", "property", "professional_liability", "workers_comp", "umbrella", "auto", "crime", "cyber", "other"],
  insurance_status: ["active", "expired", "cancelled", "pending"],

  visit_type: ["complaint_investigation", "facility_evaluation", "poc_followup", "annual_inspection", "pre_licensing", "case_management", "exclusion", "meeting", "other"],
  visit_form_type: ["LIC809", "LIC809D", "LIC9099", "LIC9099C", "LIC421FC", "LIC811", "other"],
  visit_outcome: ["substantiated", "unsubstantiated", "inconclusive", "needs_further_investigation", "no_deficiencies", "deficiencies_cited", "pending", "other"],
  visit_internal_status: ["open", "in_progress", "awaiting_ccld", "closed"],

  allegation_finding: ["substantiated", "unsubstantiated", "inconclusive", "needs_further_investigation", "pending"],

  deficiency_type: ["type_a", "type_b", "technical", "other"],
  deficiency_status: ["open", "poc_submitted", "cleared", "appealed", "overturned"],

  penalty_basis: ["failure_to_correct", "repeat_violation", "immediate", "other"],
};

// Words that title-case badly on their own.
const LABEL_OVERRIDES = {
  ccld_rcfe: "CCLD RCFE",
  rbhc: "RBHC",
  hvac_maintenance: "HVAC Maintenance",
  auto_ach: "Auto ACH",
  ach: "ACH",
  auto_card: "Auto Card (credit/debit)",
  internet_tv: "Internet / TV",
  electric_gas: "Electric + Gas",
  water_sewer: "Water + Sewer",
  poc_followup: "POC Follow-Up",
  ccld: "CCLD",
  awaiting_ccld: "Awaiting CCLD",
  type_a: "Type A",
  type_b: "Type B",
  technical: "Technical violation",
  poc_submitted: "POC Submitted",
  as_needed: "As Needed",
  lpa: "LPA",
};

/** snake_case enum value → human label ("waiting_vendor" → "Waiting Vendor"). */
export function humanize(value) {
  if (value === null || value === undefined || value === "") return "";
  if (LABEL_OVERRIDES[value]) return LABEL_OVERRIDES[value];
  if (/^LIC/.test(value)) return value;
  return String(value)
    .split("_")
    .map(w => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

/** [{value,label}] for a Select, from an OPTIONS key. */
export function optionList(key) {
  return (OPTIONS[key] || []).map(value => ({ value, label: humanize(value) }));
}

// ---------------------------------------------------------------------------
// Column lists. `password_encrypted` is deliberately absent from both
// credential-bearing tables — see rule 2 in the header.
// ---------------------------------------------------------------------------

const UTILITY_COLUMNS = [
  "id", "facility_id", "utility_type", "provider", "account_number", "account_holder",
  "parcel_number", "portal_url", "login_username", "password_last4", "password_updated_at",
  "security_qa_updated_at",
  "recovery_email", "contact_phone", "autopay", "payment_method", "paying_bank_label",
  "due_day", "typical_amount", "status", "notes", "created_at", "updated_at",
].join(", ");

const LICENSE_COLUMNS = [
  "id", "facility_id", "license_type", "issuing_authority", "license_number",
  "pin_code", "pin_year", "standing", "filing_date", "issue_date", "expiration_date",
  "renewal_due_date", "renewal_fee", "last_paid_date", "statement_of_information_due",
  "portal_url", "login_username", "password_last4", "password_updated_at",
  "security_qa_updated_at",
  "notes", "created_at", "updated_at",
].join(", ");

// ---------------------------------------------------------------------------
// Writable fields per table, with the coercion each column needs.
// t=text/uuid/date/time (passthrough, "" → null), n=numeric, i=integer, b=boolean,
// a=text[]
// ---------------------------------------------------------------------------

const FIELD_TYPES = {
  facility_utility_account: {
    facility_id: "t", utility_type: "t", provider: "t", account_number: "t",
    account_holder: "t", parcel_number: "t", portal_url: "t", login_username: "t",
    recovery_email: "t", contact_phone: "t", autopay: "b", payment_method: "t",
    paying_bank_label: "t", due_day: "t", typical_amount: "n", status: "t", notes: "t",
  },
  facility_lease: {
    facility_id: "t", landlord_name: "t", landlord_phone: "t", landlord_email: "t",
    landlord_address: "t", is_related_party: "b", monthly_rent: "n",
    rent_effective_year: "i", payment_method: "t", payment_due_day: "i",
    lease_start_date: "t", lease_end_date: "t", deposit_amount: "n", status: "t", notes: "t",
  },
  facility_license: {
    facility_id: "t", license_type: "t", issuing_authority: "t", license_number: "t",
    pin_code: "t", pin_year: "i", standing: "t", filing_date: "t", issue_date: "t",
    expiration_date: "t", renewal_due_date: "t", renewal_fee: "n", last_paid_date: "t",
    statement_of_information_due: "t", portal_url: "t", login_username: "t", notes: "t",
  },
  facility_association: {
    facility_id: "t", staff_id: "t", person_name: "t", association_role: "t",
    pin_code: "t", date_associated: "t", date_removed: "t", status: "t",
    lic500_on_file: "b", background_clearance_date: "t", certificate_expiration_date: "t",
    notes: "t",
  },
  facility_service_contract: {
    facility_id: "t", service_type: "t", vendor_id: "t", vendor_name: "t",
    contact_name: "t", contact_phone: "t", contact_email: "t", frequency: "t",
    rate: "n", billing_cycle: "t", contract_start_date: "t", contract_end_date: "t",
    last_service_date: "t", next_service_date: "t", next_due_date: "t",
    required_reason: "t", status: "t", notes: "t",
  },
  facility_maintenance: {
    facility_id: "t", date_reported: "t", date_completed: "t", status: "t",
    priority: "t", category: "t", item_equipment: "t", problem_reported: "t",
    repair_performed: "t", vendor_id: "t", vendor_name: "t", technician: "t",
    technician_phone: "t", technician_email: "t", invoice_number: "t",
    invoice_amount: "n", under_warranty: "b", warranty_months: "i",
    warranty_expiration: "t", approved_by: "t", paid: "b", payment_date: "t",
    payment_method: "t", funding_source: "t", repeat_issue: "b",
    next_preventive_date: "t", notes: "t",
    // Added 2026-12-31 (migration 20261231063700). Sent only when filled in (see saveMaintenanceRecord).
    maint_vendor_id: "t", pay_reference: "t",
  },
  facility_insurance_policy: {
    facility_id: "t", llc_id: "t", carrier: "t", policy_number: "t", coverage_type: "t",
    is_active: "b", effective_date: "t", expiration_date: "t", premium_total: "n",
    payment_start_date: "t", number_of_payments: "i", amount_per_payment: "n",
    paid_with_facility_id: "t", agent_name: "t", agent_phone: "t", agent_email: "t",
    status: "t", notes: "t",
  },
  facility_licensing_visit: {
    facility_id: "t", visit_date: "t", visit_type: "t", form_type: "t", announced: "b",
    complaint_control_number: "t", complaint_received_date: "t", ccld_facility_number: "t",
    facility_type_code: "t", administrator_of_record: "t", capacity_at_visit: "i",
    census_at_visit: "i", met_with: "t", time_began: "t", time_completed: "t",
    lpa_name: "t", lpa_phone: "t", supervisor_name: "t", supervisor_phone: "t",
    regional_office: "t", outcome: "t", estimated_days_to_completion: "i",
    narrative: "t", facility_rep_signature_name: "t", facility_rep_signature_date: "t",
    internal_status: "t", internal_owner_staff_id: "t", next_action: "t",
    next_action_due_date: "t", notes: "t",
    // document_urls is deliberately ABSENT. Visit scans now live in
    // facility_document (entity_type='licensing_visit'); the legacy text[] is
    // still read by the Licensing tab so nothing already uploaded disappears,
    // but nothing in the app writes to it any more.
  },
  facility_fire_extinguisher_service: {
    facility_id: "t", service_date: "t", expiration_date: "t", vendor_name: "t", notes: "t",
  },
  facility_licensing_allegation: {
    visit_id: "t", allegation_number: "i", allegation_text: "t", finding: "t",
    finding_notes: "t",
  },
  facility_licensing_deficiency: {
    visit_id: "t", deficiency_type: "t", section_cited: "t", regulation_title: "t",
    deficiency_text: "t", poc_text: "t", poc_due_date: "t", is_repeat_violation: "b",
    prior_citation_date: "t", status: "t", date_poc_submitted: "t", date_cleared: "t",
    cleared_by_visit_id: "t", notes: "t",
  },
  facility_licensing_penalty: {
    visit_id: "t", deficiency_id: "t", penalty_basis: "t", section_cited: "t",
    assessed_date: "t", prior_report_date: "t", rate_per_day: "n", number_of_days: "i",
    total_amount: "n", daily_penalty_start_date: "t", daily_penalty_end_date: "t",
    is_continuation: "b", continuation_first_assessed_date: "t", paid: "b",
    paid_date: "t", payment_reference: "t", appealed: "b", appeal_outcome: "t", notes: "t",
  },
};

function coerce(type, value) {
  if (type === "b") return value === true || value === "true";
  if (value === "" || value === undefined || value === null) return null;
  if (type === "n") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  if (type === "i") {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : null;
  }
  if (type === "a") return Array.isArray(value) ? value : null;
  return value;
}

/** Keep only the table's writable columns, coerced to their Postgres type. */
export function pickWritable(table, values = {}) {
  const spec = FIELD_TYPES[table];
  if (!spec) throw new Error(`No writable-field spec for ${table}`);
  const out = {};
  for (const [field, type] of Object.entries(spec)) {
    if (field in values) out[field] = coerce(type, values[field]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Generic write helpers.
// ---------------------------------------------------------------------------

/** Insert one row; resolves to the created row (id included). */
export async function createRow(table, values) {
  const { data, error } = await supabase
    .from(table)
    .insert(pickWritable(table, values))
    .select("id")
    .single();
  if (error) throw error;
  return data;
}

export async function updateRow(table, id, values) {
  const { error } = await supabase
    .from(table)
    .update({ ...pickWritable(table, values), updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
}

// Lease update that cannot lie. Row security refuses an UPDATE by matching ZERO rows (no error), so updateRow() would report success for a
// seat the database turned away. Asking for the row back turns that into a real, visible failure.
export async function updateLeaseRow(id, values) {
  const { data, error } = await supabase
    .from("facility_lease")
    .update({ ...pickWritable("facility_lease", values), updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("id");
  if (error) throw error;
  if (!data || data.length === 0) {
    throw new Error("The lease was not changed. Your role may not edit leases, or the lease no longer exists.");
  }
}

// Fire extinguisher saves and deletes ask for the row back: row security refuses by matching ZERO rows (no error), and
// the screen must not say "saved" when the database turned the change away.
export async function updateFireExtinguisherRow(id, values) {
  const { data, error } = await supabase
    .from("facility_fire_extinguisher_service")
    .update(pickWritable("facility_fire_extinguisher_service", values))
    .eq("id", id)
    .select("id");
  if (error) throw error;
  if (!data || data.length === 0) {
    throw new Error("The record was not changed. Your role may not edit fire extinguisher records, or it no longer exists.");
  }
}

export async function deleteFireExtinguisherRow(id) {
  const { data, error } = await supabase
    .from("facility_fire_extinguisher_service")
    .delete()
    .eq("id", id)
    .select("id");
  if (error) throw error;
  if (!data || data.length === 0) {
    throw new Error("The record was not deleted. Only an administrator can delete fire extinguisher records.");
  }
}

export async function deleteRow(table, id) {
  const { error } = await supabase.from(table).delete().eq("id", id);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Reads. One per tab; each bounded by ROW_LIMIT.
// ---------------------------------------------------------------------------

async function selectFacilityRows(table, columns, facilityId, order) {
  const { data, error } = await supabase
    .from(table)
    .select(columns)
    .eq("facility_id", facilityId)
    .order(order.column, { ascending: order.ascending !== false, nullsFirst: false })
    .limit(ROW_LIMIT);
  if (error) throw error;
  return data || [];
}

export function listUtilityAccounts(facilityId) {
  return selectFacilityRows("facility_utility_account", UTILITY_COLUMNS, facilityId, {
    column: "utility_type", ascending: true,
  });
}

export function listLeases(facilityId) {
  return selectFacilityRows("facility_lease", "*", facilityId, {
    column: "lease_start_date", ascending: false,
  });
}

export function listLicenses(facilityId) {
  return selectFacilityRows("facility_license", LICENSE_COLUMNS, facilityId, {
    column: "license_type", ascending: true,
  });
}

export function listServiceContracts(facilityId) {
  return selectFacilityRows("facility_service_contract", "*", facilityId, {
    column: "service_type", ascending: true,
  });
}

export function listFireExtinguisherServices(facilityId) {
  return selectFacilityRows("facility_fire_extinguisher_service", "*", facilityId, {
    column: "expiration_date", ascending: false,
  });
}

export function listMaintenance(facilityId) {
  return selectFacilityRows("facility_maintenance", "*", facilityId, {
    column: "date_reported", ascending: false,
  });
}

/** Makes (or returns) the one "Pay vendor" task for a maintenance log row. Resolves to { ok, task_id, already } or { ok:false, error }. */
export async function requestMaintenancePayment(logId) {
  const { data, error } = await supabase.rpc("maintenance_log_request_payment", { p_log_id: logId });
  if (error) throw error;
  if (!data?.ok) throw new Error(data?.error || "Could not send this to accounting.");
  return data;
}

export function listInsurancePolicies(facilityId) {
  return selectFacilityRows("facility_insurance_policy", "*", facilityId, {
    column: "expiration_date", ascending: false,
  });
}

/**
 * Associations. `includeRemoved` decides whether status='removed' rows come
 * back — the tab defaults to active-only with a toggle.
 */
export async function listAssociations(facilityId, { includeRemoved = false } = {}) {
  let q = supabase
    .from("facility_association")
    .select("*")
    .eq("facility_id", facilityId);
  if (!includeRemoved) q = q.neq("status", "removed");
  const { data, error } = await q
    .order("association_role", { ascending: true })
    .order("date_associated", { ascending: false, nullsFirst: false })
    .limit(ROW_LIMIT);
  if (error) throw error;
  return data || [];
}

/**
 * Remove an association: soft-delete only (status='removed' + date_removed).
 * Nothing in this module hard-deletes an association row.
 */
export async function removeAssociation(id, todayISO) {
  const { error } = await supabase
    .from("facility_association")
    .update({ status: "removed", date_removed: todayISO, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Licensing: visits + their three child tables.
// ---------------------------------------------------------------------------

/**
 * Every visit for a facility, newest first, each with its allegations,
 * deficiencies and penalties attached. Children are fetched in one round-trip
 * per table (an `in (visit_ids)` filter) rather than per visit.
 */
export async function listLicensingVisits(facilityId) {
  const { data: visits, error } = await supabase
    .from("facility_licensing_visit")
    .select("*")
    .eq("facility_id", facilityId)
    .order("visit_date", { ascending: false })
    .limit(ROW_LIMIT);
  if (error) throw error;
  if (!visits?.length) return [];

  const ids = visits.map(v => v.id);
  const [allegations, deficiencies, penalties] = await Promise.all([
    childRows("facility_licensing_allegation", ids, "allegation_number"),
    childRows("facility_licensing_deficiency", ids, "created_at"),
    childRows("facility_licensing_penalty", ids, "assessed_date"),
  ]);

  const byVisit = (rows) => {
    const map = new Map();
    for (const row of rows) {
      if (!map.has(row.visit_id)) map.set(row.visit_id, []);
      map.get(row.visit_id).push(row);
    }
    return map;
  };
  const aMap = byVisit(allegations);
  const dMap = byVisit(deficiencies);
  const pMap = byVisit(penalties);

  return visits.map(v => ({
    ...v,
    allegations: aMap.get(v.id) || [],
    deficiencies: dMap.get(v.id) || [],
    penalties: pMap.get(v.id) || [],
  }));
}

async function childRows(table, visitIds, orderColumn) {
  const { data, error } = await supabase
    .from(table)
    .select("*")
    .in("visit_id", visitIds)
    .order(orderColumn, { ascending: true, nullsFirst: false })
    .limit(ROW_LIMIT * 4);
  if (error) throw error;
  return data || [];
}

/**
 * The three numbers behind the care-home header chips:
 *   open deficiencies, overdue plans of correction, unpaid penalty dollars.
 *
 * `todayISO` must be a Pacific calendar date (todayLA()) — comparing a POC due
 * date against a UTC "today" would call a POC overdue up to a day early.
 */
export async function getLicensingSummary(facilityId, todayISO) {
  const { data: visits, error } = await supabase
    .from("facility_licensing_visit")
    .select("id")
    .eq("facility_id", facilityId)
    .limit(ROW_LIMIT);
  if (error) throw error;
  const ids = (visits || []).map(v => v.id);
  if (!ids.length) return { openDeficiencies: 0, overduePocs: 0, unpaidPenaltyTotal: 0 };

  const [{ data: defs, error: dErr }, { data: pens, error: pErr }] = await Promise.all([
    supabase
      .from("facility_licensing_deficiency")
      .select("id, status, poc_due_date")
      .in("visit_id", ids)
      .limit(ROW_LIMIT * 4),
    supabase
      .from("facility_licensing_penalty")
      .select("id, paid, total_amount")
      .in("visit_id", ids)
      .limit(ROW_LIMIT * 4),
  ]);
  if (dErr) throw dErr;
  if (pErr) throw pErr;

  const open = (defs || []).filter(d => d.status === "open");
  return {
    openDeficiencies: open.length,
    overduePocs: open.filter(d => d.poc_due_date && d.poc_due_date < todayISO).length,
    unpaidPenaltyTotal: (pens || [])
      .filter(p => !p.paid)
      .reduce((sum, p) => sum + (Number(p.total_amount) || 0), 0),
  };
}

/**
 * Save a licensing visit and its three child collections in one flow.
 *
 * Deficiencies are written BEFORE penalties so a penalty raised in the same
 * dialog can point at the deficiency it came from: each draft child carries a
 * local `_key`, and `penalty.deficiency_ref` holds either an existing
 * deficiency id or one of those keys, which this function resolves to the real
 * id once the insert returns.
 *
 * There is no transaction across these statements — PostgREST has no
 * multi-statement call — so a failure part-way leaves the visit saved with
 * whatever children succeeded. The dialog reports the error and the user can
 * reopen the visit and finish; nothing is silently dropped.
 *
 * @param {object}   p
 * @param {string}   p.facilityId
 * @param {string?}  p.visitId       — omit to create
 * @param {object}   p.visit         — visit column values
 * @param {object[]} p.allegations   — each { _key, id?, … }
 * @param {object[]} p.deficiencies  — each { _key, id?, … }
 * @param {object[]} p.penalties     — each { _key, id?, deficiency_ref?, … }
 * @param {object}   p.removed       — { allegations: id[], deficiencies: id[], penalties: id[] }
 * @returns {Promise<string>} the visit id
 */
export async function saveLicensingVisit({
  facilityId, visitId, visit, allegations = [], deficiencies = [], penalties = [], removed = {},
}) {
  let id = visitId;
  if (id) {
    await updateRow("facility_licensing_visit", id, visit);
  } else {
    const created = await createRow("facility_licensing_visit", { ...visit, facility_id: facilityId });
    id = created.id;
  }

  // Deletions first. Penalties go before deficiencies so a penalty deleted in
  // the same edit never briefly points at a deficiency that is already gone.
  const DELETE_ORDER = [
    ["penalties", "facility_licensing_penalty"],
    ["allegations", "facility_licensing_allegation"],
    ["deficiencies", "facility_licensing_deficiency"],
  ];
  for (const [key, table] of DELETE_ORDER) {
    for (const rowId of removed[key] || []) {
      await deleteRow(table, rowId);
    }
  }

  // Deficiencies, capturing local key → real id for the penalty step.
  const deficiencyIdByKey = new Map();
  for (const d of deficiencies) {
    const values = { ...d, visit_id: id };
    if (d.id) {
      await updateRow("facility_licensing_deficiency", d.id, values);
      deficiencyIdByKey.set(d._key, d.id);
    } else {
      const created = await createRow("facility_licensing_deficiency", values);
      deficiencyIdByKey.set(d._key, created.id);
    }
  }

  for (const [index, a] of allegations.entries()) {
    const values = { ...a, visit_id: id, allegation_number: a.allegation_number || index + 1 };
    if (a.id) await updateRow("facility_licensing_allegation", a.id, values);
    else await createRow("facility_licensing_allegation", values);
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (const p of penalties) {
    // A ref is either a draft key (resolved above) or an id that already
    // exists. Anything else — e.g. a key whose deficiency was removed in this
    // same edit — clears the link rather than writing a bad uuid.
    const ref = p.deficiency_ref || "";
    const values = {
      ...p,
      visit_id: id,
      deficiency_id: deficiencyIdByKey.get(ref) || (UUID_RE.test(ref) ? ref : ""),
    };
    if (p.id) await updateRow("facility_licensing_penalty", p.id, values);
    else await createRow("facility_licensing_penalty", values);
  }

  return id;
}

export async function deleteLicensingVisit(visitId) {
  // The three child tables cascade on visit_id.
  await deleteRow("facility_licensing_visit", visitId);
}

// Licensing-visit scans are uploaded through uploadFacilityDocuments() in
// lib/facilityDocumentsData.js. The old uploadLicensingDocuments() helper that
// lived here handed back getPublicUrl() links — those 400 against the private
// facility-documents bucket, which is exactly why documents moved to
// facility_document + signed URLs.

// ---------------------------------------------------------------------------
// Lookups shared by several tabs.
// ---------------------------------------------------------------------------

/** Active staff, for the association picker. No SSN column is ever read here. */
export async function listStaffForPicker() {
  const { data, error } = await supabase
    .from(readTableFor("staff"))
    .select("id, first_name, last_name, role, status, assigned_facility_id")
    .order("last_name", { ascending: true })
    .limit(ROW_LIMIT * 4);
  if (error) throw error;
  return data || [];
}

export function staffLabel(s) {
  return [s?.first_name, s?.last_name].filter(Boolean).join(" ") || "Unnamed staff";
}

/**
 * Display name for one facility_association row. A row linked to a staff record
 * shows that record's name; a free-text row shows person_name.
 */
export function associationName(row, staffById) {
  if (row?.staff_id && staffById?.get(row.staff_id)) return staffLabel(staffById.get(row.staff_id));
  return row?.person_name || "Unnamed";
}

/** Vendors, for the service-contract and maintenance pickers. */
export async function listVendorsForPicker() {
  const { data, error } = await supabase
    .from("vendor")
    .select("id, name, display_name, legal_name, dba_name, is_active")
    .order("display_name", { ascending: true, nullsFirst: false })
    .limit(ROW_LIMIT * 4);
  if (error) throw error;
  return data || [];
}

export function vendorLabel(v) {
  return v?.display_name || v?.name || v?.legal_name || v?.dba_name || "Unnamed vendor";
}

/** Facilities, for "billed together with …" on an insurance policy. */
export async function listFacilitiesForPicker() {
  const { data, error } = await supabase
    .from("facility")
    .select("id, name, display_name, home_number")
    .order("home_number", { ascending: true, nullsFirst: false })
    .limit(ROW_LIMIT);
  if (error) throw error;
  return data || [];
}

export function facilityLabel(f) {
  if (!f) return "";
  return f.display_name || [f.home_number ? `#${f.home_number}` : null, f.name].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------
// PIN-gated credentials (utilities + licenses only).
//
// The raw password only ever travels through these two RPCs. It is never put
// in a query key, never cached, and never written by createRow/updateRow.
// ---------------------------------------------------------------------------

/** `{ can_access, has_pin, locked, locked_until }` for the signed-in user. */
export async function getPinStatus() {
  const res = await base44.functions.invoke("getSSNPinStatus", {});
  return res?.data || {};
}

/** The two secrets each credential-bearing row can hold. */
export const CREDENTIAL_FIELDS = { PASSWORD: "password", SECURITY_QA: "security_qa" };

/**
 * Reveal one stored secret. Resolves to `{ password }` / `{ security_qa }`, or
 * one of the business error shapes — never throws for a wrong PIN.
 *
 * p_field is always sent explicitly: both RPCs exist in a 3/4-arg and a
 * 4/5-arg overload, and naming every argument is what picks the p_field one
 * rather than leaving PostgREST to resolve an overload by arity.
 */
export async function revealFacilityCredential({ pin, target, recordId, field = CREDENTIAL_FIELDS.PASSWORD }) {
  const { data, error } = await supabase.rpc("reveal_facility_credential", {
    p_pin: pin, p_target: target, p_record_id: recordId, p_field: field,
  });
  if (error) throw error;
  const res = data || {};
  // Normalise the two success keys to one, so callers do not branch on field.
  const value = res.password ?? res.security_qa;
  return value !== undefined && value !== null ? { ...res, value } : res;
}

/**
 * Encrypt and store one secret. Resolves to `{ ok: true }` or an error shape.
 * NOTE the RPC parameter is named p_password for both fields — it carries the
 * security-question text too when p_field is 'security_qa'.
 */
export async function saveFacilityCredential({ pin, target, recordId, value, field = CREDENTIAL_FIELDS.PASSWORD }) {
  const { data, error } = await supabase.rpc("save_facility_credential", {
    p_pin: pin, p_target: target, p_record_id: recordId, p_password: value, p_field: field,
  });
  if (error) throw error;
  return data || {};
}

/** Human copy for a business error from either credential RPC. */
export function credentialErrorMessage(result) {
  switch (result?.error) {
    case "PIN_NOT_SET":
      return PIN_NOT_SET_MESSAGE;
    case "LOCKED":
      return "Too many attempts — locked for 15 minutes.";
    case "INVALID_PIN":
      return `Incorrect PIN. ${result.attempts_remaining ?? 0} attempts remaining.`;
    case "no_password_on_file":
      return "No password on file for this record.";
    case "no_value_on_file":
      return "Nothing on file for this record yet.";
    case "decrypt_failed":
      return "Stored password could not be decrypted. Re-save it.";
    case "not_authorized":
      return "You are not authorized to view this.";
    case "bad_target":
      return "Credentials are not stored for this record type.";
    case "bad_field":
      return "That value cannot be stored here.";
    case "record_not_found":
      return "Record not found — save it before setting a password.";
    case "no_encryption_key":
      return "Encryption key unavailable. Contact an administrator.";
    default:
      return result?.error ? String(result.error) : "Something went wrong.";
  }
}
