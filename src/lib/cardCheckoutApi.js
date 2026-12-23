// Card checkout log - every database and storage call. Nothing writes the table directly:
// check-out and check-in go only through card_checkout_start / card_checkout_return.
import { supabase } from "@/lib/supabaseClient";
import { RECEIPT_BUCKET, RECEIPT_SIGNED_URL_SECONDS, receiptPath } from "@/lib/cardCheckout";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

export async function fetchCards() {
  return unwrap(await supabase.from("card_holder").select("id, card_last_four, card_nickname, active, llc_id")) || [];
}

// Company names by llc_id code (e.g. "LLC-0007"), so a card shows whose card it is.
export async function fetchLlcNames() {
  const rows = unwrap(await supabase.from("llc").select("llc_id, name")) || [];
  return Object.fromEntries(rows.filter((r) => r.llc_id).map((r) => [r.llc_id, r.name]));
}

export async function fetchCheckouts() {
  return (
    unwrap(
      await supabase
        .from("card_checkout")
        .select("id, card_id, checked_out_by, checked_out_at, purpose, checked_in_by, checked_in_at, receipt_paths")
        .order("checked_out_at", { ascending: false })
        .limit(500),
    ) || []
  );
}

export async function fetchUserNames(ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) return {};
  const rows = unwrap(await supabase.from("user_profile").select("id, display_name, first_name, last_name, email").in("id", unique)) || [];
  const map = {};
  for (const u of rows) {
    const full = `${u.first_name || ""} ${u.last_name || ""}`.trim();
    map[u.id] = (u.display_name || "").trim() || full || u.email || "Unknown";
  }
  return map;
}

export async function startCheckout(cardId, purpose) {
  return unwrap(await supabase.rpc("card_checkout_start", { p_card: cardId, p_purpose: purpose }));
}

/** Upload each receipt to the private bucket, then check the card in. */
export async function returnCard(checkoutId, files) {
  const paths = [];
  for (const file of files) {
    const path = receiptPath(checkoutId, crypto.randomUUID(), file.type);
    if (!path) throw new Error("Unsupported receipt type");
    unwrap(await supabase.storage.from(RECEIPT_BUCKET).upload(path, file, { contentType: file.type, upsert: false, cacheControl: "0" }));
    paths.push(path);
  }
  unwrap(await supabase.rpc("card_checkout_return", { p_id: checkoutId, p_receipt_paths: paths }));
  return paths;
}

export async function receiptUrl(path) {
  const { data, error } = await supabase.storage.from(RECEIPT_BUCKET).createSignedUrl(path, RECEIPT_SIGNED_URL_SECONDS);
  if (error) throw error;
  return data.signedUrl;
}
