// Check Deposits — every database and storage call the page makes. Each throws the Supabase error unchanged; the page
// turns it into a sentence with explainDepositError(). Nothing here writes a table: the queue is read and changed only
// through the SECURITY DEFINER functions of migration 20261215163300_check_deposit_queue.sql, and receipt photos go to
// the private bucket check-deposit-receipts (shown through signed links only).
import { supabase } from "@/lib/supabaseClient";
import { shrinkImage } from "@/lib/photoShrink";
import { CHECK_DEPOSIT_RECEIPT_BUCKET, receiptPath } from "@/lib/checkDeposits";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

/** { items, me, names } — the open queue plus the last 45 days (or one item with `id`). */
export async function fetchCheckDeposits(id = null) {
  const data = unwrap(await supabase.rpc("check_deposit_list", { p_id: id }));
  return { items: data?.items || [], me: data?.me || null, names: data?.names || {} };
}

/** Shrink the photo and upload it under the deposit. Returns the stored path. */
export async function uploadReceipt(depositId, file) {
  const small = await shrinkImage(file);
  const path = receiptPath(depositId, crypto.randomUUID(), "jpg");
  unwrap(
    await supabase.storage.from(CHECK_DEPOSIT_RECEIPT_BUCKET).upload(path, small, {
      contentType: "image/jpeg",
      upsert: false,
      cacheControl: "0",
    }),
  );
  return path;
}

export async function recordDeposit({ id, receiptPath: path, last4, amount, confirmation, depositDate, note }) {
  return unwrap(
    await supabase.rpc("check_deposit_record", {
      p_id: id,
      p_receipt_path: path,
      p_last4: last4,
      p_amount: amount,
      p_confirmation: confirmation || null,
      p_deposit_date: depositDate || null,
      p_note: note || null,
    }),
  );
}

/** action: 'approve' | 'problem' | 'resolve'. */
export async function auditDeposits({ ids, action, note }) {
  return unwrap(await supabase.rpc("check_deposit_audit", { p_ids: ids, p_action: action, p_note: note || null }));
}

export async function removeDeposit({ id, reason }) {
  return unwrap(await supabase.rpc("check_deposit_remove", { p_id: id, p_reason: reason }));
}

/** Transfers drafted for wrong-account checks. [] if the database function is not there yet. */
export async function fetchCheckDepositTransfers() {
  const { data, error } = await supabase.rpc("check_deposit_transfers");
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") return [];
    throw error;
  }
  return Array.isArray(data) ? data : [];
}

/**
 * Ask the AI to read an uploaded receipt photo (edge function read-deposit-receipt). Returns the read
 * { last4, amount, date, confirmation, confidence } or null when it could not (never throws: typing by hand still works).
 */
export async function readReceiptPhoto(depositId, path, timeoutMs = 30000) {
  let timer;
  try {
    const call = supabase.functions.invoke("read-deposit-receipt", {
      body: { deposit_id: depositId, receipt_path: path },
    });
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: "timeout" }), timeoutMs); });
    const { data, error } = await Promise.race([call, timeout]);
    if (error || !data?.ok) return null;
    return data.read || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Latest AI read of each recorded deposit's saved photo. [] if the database function is not there yet. */
export async function fetchReceiptReads(ids) {
  if (!ids || ids.length === 0) return [];
  const { data, error } = await supabase.rpc("check_deposit_receipt_reads", { p_ids: ids.slice(0, 500) });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") return [];
    throw error;
  }
  return Array.isArray(data) ? data : [];
}
