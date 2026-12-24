import { supabase } from "@/lib/supabaseClient";
import { LOOKUP_LIMIT, safeText, isPhoneQuery, phonePattern, phoneMatches, lookupWanted } from "@/lib/globalSearchLookup";

// Read-only. Every call goes through row security like any page does; useGlobalSearch only calls the ones the
// signed-in role's page access allows. No SSN, bank, PIN-locked or document column is ever selected.

const NOT_DELETED = "is_soft_deleted.is.null,is_soft_deleted.eq.false";

async function rows(builder) {
  const { data, error } = await builder;
  if (error) throw error;
  return data || [];
}

/** Invoices by number (also the QuickBooks number kept on imported invoices). */
export async function lookupInvoices(q) {
  const t = safeText(q);
  return rows(
    supabase
      .from("accounting_invoice")
      .select("id,number,total,balance,resident_id,facility_id,is_soft_deleted,legacy_qb_invoice_number")
      .or(`number.ilike.%${t}%,legacy_qb_invoice_number.ilike.%${t}%`)
      .or(NOT_DELETED)
      .order("date", { ascending: false })
      .limit(LOOKUP_LIMIT),
  );
}

/** Resident payments by check / reference / transaction number. */
export async function lookupPayments(q) {
  const t = safeText(q);
  return rows(
    supabase
      .from("accounting_payment")
      .select("id,amount,method,reference_number,transaction_id,resident_id,facility_id,payment_date,is_soft_deleted")
      .or(`reference_number.ilike.%${t}%,transaction_id.ilike.%${t}%`)
      .or(NOT_DELETED)
      .order("payment_date", { ascending: false })
      .limit(LOOKUP_LIMIT),
  );
}

/** Check Register (checks written) by check number. */
export async function lookupChecks(q) {
  const t = safeText(q);
  return rows(
    supabase
      .from("check_register")
      .select("id,check_number,amount,check_date,memo,status")
      .ilike("check_number", `%${t}%`)
      .order("check_date", { ascending: false })
      .limit(LOOKUP_LIMIT),
  );
}

/** Residents by responsible-party name / phone / email, or the resident's text-message phone. */
export async function lookupResidentParties(q) {
  const t = safeText(q);
  const filters = [`responsible_party_name.ilike.%${t}%`, `responsible_party_email.ilike.%${t}%`];
  if (isPhoneQuery(q)) filters.push(`responsible_party_phone.ilike.${phonePattern(q)}`, `sms_phone.ilike.${phonePattern(q)}`);
  const data = await rows(
    supabase
      .from("resident")
      .select("id,first_name,last_name,status,assigned_facility_id,responsible_party_name,responsible_party_phone,responsible_party_email,sms_phone,is_soft_deleted")
      .or(filters.join(","))
      .or(NOT_DELETED)
      .limit(LOOKUP_LIMIT * 3),
  );
  const phone = isPhoneQuery(q);
  return data.filter((r) => {
    if (!phone) return true;
    return (
      String(r.responsible_party_name || "").toLowerCase().includes(t.toLowerCase()) ||
      String(r.responsible_party_email || "").toLowerCase().includes(t.toLowerCase()) ||
      phoneMatches(r.responsible_party_phone, q) ||
      phoneMatches(r.sms_phone, q)
    );
  });
}

/** The resident's other contacts (family, conservator, ...) by name / phone / email. Returns rows with the resident. */
export async function lookupResidentContacts(q) {
  const t = safeText(q);
  const filters = [`name.ilike.%${t}%`, `email.ilike.%${t}%`];
  if (isPhoneQuery(q)) filters.push(`phone.ilike.${phonePattern(q)}`);
  const data = await rows(
    supabase
      .from("resident_contact")
      .select("id,resident_id,name,relationship,phone,email")
      .or(filters.join(","))
      .limit(LOOKUP_LIMIT * 3),
  );
  const phone = isPhoneQuery(q);
  const hits = data.filter(
    (c) =>
      !phone ||
      String(c.name || "").toLowerCase().includes(t.toLowerCase()) ||
      String(c.email || "").toLowerCase().includes(t.toLowerCase()) ||
      phoneMatches(c.phone, q),
  );
  const ids = [...new Set(hits.map((c) => c.resident_id).filter(Boolean))];
  if (!ids.length) return [];
  const residents = await rows(
    supabase
      .from("resident")
      .select("id,first_name,last_name,assigned_facility_id,is_soft_deleted")
      .in("id", ids),
  );
  const byId = Object.fromEntries(residents.map((r) => [r.id, r]));
  return hits.map((c) => ({ ...c, resident: byId[c.resident_id] || null })).filter((c) => c.resident && !c.resident.is_soft_deleted);
}

/** Billing contacts (payer-side people) by name / phone / email. */
export async function lookupBillingContacts(q) {
  const t = safeText(q);
  const filters = [`name.ilike.%${t}%`, `email.ilike.%${t}%`];
  if (isPhoneQuery(q)) filters.push(`phone.ilike.${phonePattern(q)}`);
  const data = await rows(
    supabase.from("billing_contact").select("id,name,type,email,phone,status").or(filters.join(",")).limit(LOOKUP_LIMIT * 3),
  );
  const phone = isPhoneQuery(q);
  return data.filter(
    (c) =>
      !phone ||
      String(c.name || "").toLowerCase().includes(t.toLowerCase()) ||
      String(c.email || "").toLowerCase().includes(t.toLowerCase()) ||
      phoneMatches(c.phone, q),
  );
}

export { lookupWanted };
