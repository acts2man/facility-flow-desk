// Card checkout log - pure rules (no I/O). Database twin: migration 20261202230000_card_checkout_log.sql.
// A card is "on hand" when it is active and has no open checkout. Derived, never stored.

export const RECEIPT_BUCKET = "card-receipts";
export const RECEIPT_SIGNED_URL_SECONDS = 300;
export const RECEIPT_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"];
export const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;

const EXT_BY_MIME = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "application/pdf": "pdf" };

/** Split cards into on hand / checked out. `open` maps card id to its open checkout row. */
export function splitCards(cards, checkouts) {
  const open = new Map();
  for (const c of checkouts || []) if (!c.checked_in_at) open.set(c.card_id, c);
  const onHand = [];
  const out = [];
  for (const card of cards || []) {
    if (open.has(card.id)) out.push({ card, checkout: open.get(card.id) });
    else if (card.active) onHand.push(card);
  }
  return { onHand, checkedOut: out };
}

/** Storage path for one receipt: "<checkout id>/<file uuid>.<ext>", or null for an unsupported file. */
export function receiptPath(checkoutId, fileId, mime) {
  const ext = EXT_BY_MIME[mime];
  return ext && checkoutId && fileId ? `${checkoutId}/${fileId}.${ext}` : null;
}

/** Plain-words reason a receipt file cannot be used, or null when it is fine. */
export function receiptProblem(file) {
  if (!file) return "Choose a receipt file.";
  if (!EXT_BY_MIME[file.type]) return "Receipts must be a photo (PNG, JPG, WebP) or a PDF.";
  if (file.size > RECEIPT_MAX_BYTES) return "That file is over 10 MB.";
  return null;
}

export function canCheckIn(receiptFiles) {
  return Array.isArray(receiptFiles) && receiptFiles.length >= 1 && receiptFiles.every((f) => !receiptProblem(f));
}

export function explainCheckoutError(err) {
  const code = err?.code;
  const msg = String(err?.message || "");
  if (code === "42501") return "You are not allowed to check cards in or out.";
  if (code === "23505" || /already checked out/i.test(msg)) return "That card is already checked out.";
  if (/not active/i.test(msg)) return "That card is not active.";
  if (/purpose/i.test(msg)) return "Enter what the card is for.";
  if (/receipt/i.test(msg)) return "Attach at least one receipt to check the card in.";
  return "Something went wrong. Nothing was changed.";
}

/** "Una ••1234 · Legacy Senior Care LLC": nickname (the person), last four, and the company. */
export function cardDisplayLabel(card, llcNames = {}) {
  if (!card) return "Card";
  const base = `${card.card_nickname || "Card"} ••${card.card_last_four || "????"}`;
  const company = card.llc_id ? (llcNames[card.llc_id] || card.llc_id) : null;
  return company ? `${base} · ${company}` : base;
}
