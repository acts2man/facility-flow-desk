// Outside Placements — every database and storage call the page makes. Nothing here writes a table directly: the tables
// have no client grant, so every read and write goes through the SECURITY DEFINER functions of migration
// 20261219170500_outside_placements.sql, and files go to the private bucket outside-placement-docs (signed links only).
import { supabase } from "@/lib/supabaseClient";
import { OUTSIDE_PLACEMENT_BUCKET, docPath, fileExt } from "@/lib/outsidePlacements";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

export async function fetchOverview() {
  const d = unwrap(await supabase.rpc("outside_placement_overview"));
  return {
    today: d?.today || null,
    me: d?.me || { can_money: false },
    company: d?.company || null,
    partners: d?.partners || [],
    placements: d?.placements || [],
    bills: d?.bills || [],
    payments: d?.payments || [],
    names: d?.names || {},
  };
}

export async function fetchHistory(id) {
  return unwrap(await supabase.rpc("outside_placement_history", { p_id: id })) || [];
}

/** Upload a contract or agreement under the partner's folder; returns the stored path. */
export async function uploadDoc(partnerId, kind, file) {
  const path = docPath(partnerId, kind, crypto.randomUUID(), fileExt(file?.name));
  if (file.size > 20 * 1024 * 1024) throw new Error("That file is over 20 MB. Compress it and try again.");
  unwrap(await supabase.storage.from(OUTSIDE_PLACEMENT_BUCKET).upload(path, file, {
    contentType: file.type || undefined, upsert: false, cacheControl: "0",
  }));
  return path;
}

/** Open a stored contract or agreement in a new tab through a short signed link. */
export async function openDoc(path) {
  const tab = window.open("about:blank", "_blank");
  try {
    const d = unwrap(await supabase.storage.from(OUTSIDE_PLACEMENT_BUCKET).createSignedUrl(path, 120));
    if (tab) tab.location.href = d.signedUrl;
    else window.location.assign(d.signedUrl);
  } catch (e) {
    if (tab) tab.close();
    throw e;
  }
}

export const savePartner = async (p) => unwrap(await supabase.rpc("outside_placement_partner_save", { p }));

export const setContract = async ({ partnerId, action, signedOn = null, path = null, reference = null }) =>
  unwrap(await supabase.rpc("outside_placement_contract_set", {
    p_partner: partnerId, p_action: action, p_signed_on: signedOn, p_document_path: path, p_reference: reference,
  }));

export const createPlacement = async (p, dryRun) =>
  unwrap(await supabase.rpc("outside_placement_create", { p, p_dry_run: dryRun }));

export const updatePlacement = async (id, p) => unwrap(await supabase.rpc("outside_placement_update", { p_id: id, p }));

export const replanPlacement = async ({ id, moveIn, rate, fee, plan, reason, dryRun }) =>
  unwrap(await supabase.rpc("outside_placement_replan", {
    p_id: id, p_move_in: moveIn, p_monthly_rate: rate, p_fee: fee, p_plan: plan, p_reason: reason, p_dry_run: dryRun,
  }));

export const earlyDeparture = async ({ id, departure, note, dryRun }) =>
  unwrap(await supabase.rpc("outside_placement_early_departure", {
    p_id: id, p_departure: departure, p_note: note || null, p_dry_run: dryRun,
  }));

export const cancelPlacement = async (id, reason) =>
  unwrap(await supabase.rpc("outside_placement_cancel", { p_id: id, p_reason: reason }));

export const markBillSent = async (billId, sentTo) =>
  unwrap(await supabase.rpc("outside_placement_bill_mark_sent", { p_bill: billId, p_sent_to: sentTo || null }));

export const recordPayment = async ({ billId, amount, paidOn, method, reference, notes, dryRun }) =>
  unwrap(await supabase.rpc("outside_placement_payment_record", {
    p_bill: billId, p_amount: amount, p_paid_on: paidOn, p_method: method,
    p_reference: reference || null, p_notes: notes || null, p_dry_run: dryRun,
  }));

export const voidPayment = async (id, reason) =>
  unwrap(await supabase.rpc("outside_placement_payment_void", { p_payment: id, p_reason: reason }));

export const voidBill = async (id, reason) =>
  unwrap(await supabase.rpc("outside_placement_bill_void", { p_bill: id, p_reason: reason }));

/** Mark a partner a legacy partnership (no contract on file) or take it off. Accounting / office manager / executives. */
export async function setLegacy(partnerId, on, note) {
  return unwrap(await supabase.rpc("outside_placement_partner_set_legacy", { p_partner: partnerId, p_on: on, p_note: note || null }));
}

/** For a lead card: the lead's details to prefill, and its live outside placement (or null). */
export async function fetchForLead(leadId) {
  const d = unwrap(await supabase.rpc("outside_placement_for_lead", { p_lead: leadId }));
  return { lead: d?.lead || null, placement: d?.placement || null };
}

/**
 * Ids of leads placed at an outside facility (live placements only). Used by the pipeline and the lead page to keep
 * those leads out of "waiting to convert". Seats that may not ask get an empty set: the database refuses the
 * conversion anyway.
 */
export async function fetchOutsideLeadIds() {
  const { data, error } = await supabase.rpc("outside_placement_lead_ids");
  if (error) return new Set();
  return new Set((data || []).map((r) => r.lead_id));
}
