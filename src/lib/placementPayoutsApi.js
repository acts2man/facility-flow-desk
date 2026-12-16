// Every call the Placement Payouts page makes. ALL of them are RPCs: there is no
// direct table read or write (the tables have RLS on, no policy and no grant),
// and each function re-checks can_run_payout() in Postgres (42501 otherwise).
// Phase B payments go through record_placement_payout (a dry run first, then the
// real call); the browser never writes check_register or contractor_payment.
import { supabase } from "@/lib/supabaseClient";
import { noteBlocksSubmit } from "@/lib/placementPayouts";

/** True when the error means "that database function does not exist (yet)". */
export function isMissingFunctionError(error) {
  const text = `${error?.code || ""} ${error?.message || ""}`;
  return /PGRST202|42883|Could not find the function|does not exist/i.test(text);
}

async function call(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const e = new Error(error.message || `${fn} failed`);
    e.code = error.code;
    e.missing = isMissingFunctionError(error);
    throw e;
  }
  return data;
}

/** Opening the page: the database syncs (creates what the triggers missed, flags, stamps fees), then returns everything. */
export const fetchPlacementOverview = () => call("placement_payout_overview");

export const confirmPlacementCancelled = (id, note) =>
  call("placement_payout_confirm_cancelled", { p_id: id, p_note: note || null });
export const restorePlacementPayout = (id, note) =>
  call("placement_payout_restore", { p_id: id, p_note: note || null });
export const recheckPlacementPayout = (id) => call("placement_payout_recheck", { p_id: id });

export const setCompanyItemState = (id, state, amount, note) =>
  call("placement_company_item_set_state", {
    p_id: id, p_state: state, p_amount: amount === "" || amount == null ? null : Number(amount), p_note: note || null,
  });
export const saveCompanyTerms = (t) =>
  call("placement_company_terms_save", {
    p_company: t.company, p_amount_basis: t.amount_basis || null,
    p_default_amount: t.default_amount === "" || t.default_amount == null ? null : Number(t.default_amount),
    p_terms_note: t.terms_note || null, p_due_note: t.due_note || null, p_contact: t.contact || null,
  });

/** Companies and bank accounts for the Pay dialog. */
export const fetchPayOptions = () => call("placement_payout_pay_options");

/**
 * kind 'line' (Mike Her / Jose Aranda) or 'company_item'. The amount is NOT sent:
 * the database takes it from the placement row. dryRun defaults to true here too.
 */
export const recordPlacementPayout = (a) =>
  call("record_placement_payout", {
    p_kind: a.kind, p_id: a.id, p_llc_id: a.llcId, p_pay_date: a.payDate, p_method: a.method,
    p_reference: a.reference ? String(a.reference).trim() : null,
    p_bank_account_id: a.bankAccountId || null,
    p_notes: a.notes ? String(a.notes).trim() : null,
    p_dry_run: a.dryRun !== false,
  });

export const searchPlacementVendors = (q) => call("placement_vendor_search", { p_query: q });
export const setCompanyVendor = (company, vendorId) =>
  call("placement_company_vendor_set", { p_company: company, p_vendor_id: vendorId });
/** Creates a vendor from a NAME only (no tax ID / W-9 / address). */
export const createCompanyVendor = (company, name) =>
  call("placement_company_vendor_create", { p_company: company, p_name: name });

export const markFeePaid = (id, note) => call("placement_fee_mark_paid", { p_id: id, p_note: note || null });
export const unmarkFeePaid = (id, note) => call("placement_fee_unmark_paid", { p_id: id, p_note: note || null });
export const repriceFee = (id, note) => {
  // The database refuses a blank note too; failing here saves a round trip.
  if (noteBlocksSubmit("reprice", note)) return Promise.reject(new Error("A note is required to re-price a fee."));
  return call("placement_fee_reprice", { p_id: id, p_note: String(note).trim() });
};

/** How an outside company is paid, per paying LLC (reference only; never records a payment). */
export const fetchCompanyPaymentMethods = (company) =>
  call("placement_company_payment_methods", { p_company: company || null });
export const saveCompanyPaymentMethod = (m) =>
  call("placement_company_payment_method_save", {
    p_company: m.company, p_llc_id: m.llcId, p_method: m.method,
    p_details: m.details ? String(m.details).trim() : null,
    p_note: m.note ? String(m.note).trim() : null,
    p_id: m.id || null,
  });
export const removeCompanyPaymentMethod = (id) => call("placement_company_payment_method_remove", { p_id: id });
