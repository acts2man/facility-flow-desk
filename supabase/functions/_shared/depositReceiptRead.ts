// read-deposit-receipt: pure rules (no Deno, no network) so they can be unit-tested with vitest.
//
// The function reads a mobile-deposit receipt photo on Check Deposits (/check-deposits) and returns the account's last 4,
// the amount, the date and the confirmation number it can see. The answer is ADVISORY: it prefills the depositor's boxes
// and is saved (service role) so the audit can compare it with what she typed. It never records a deposit by itself.

export const DEPOSIT_RECEIPT_BUCKET = "check-deposit-receipts";
// The model takes an image of at most ~5 MB once base64-encoded; 3.75 MB raw stays under that. Uploads are shrunk first.
export const MAX_RECEIPT_BYTES = Math.floor(3.75 * 1024 * 1024);

/** Exactly the path check_deposit_record() accepts: <deposit id>/<uuid>.(png|jpg|jpeg|webp). Lower-case uuids. */
export function validReceiptPath(depositId: unknown, path: unknown): boolean {
  if (typeof depositId !== "string" || typeof path !== "string") return false;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(depositId)) return false;
  const re = new RegExp(
    `^${depositId}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(png|jpg|jpeg|webp)$`,
  );
  return re.test(path);
}

export function mediaTypeFor(path: string, blobType?: string | null): string | null {
  const ok = new Set(["image/jpeg", "image/png", "image/webp"]);
  if (blobType && ok.has(blobType)) return blobType;
  const ext = (path.split(".").pop() || "").toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return null;
}

export const READ_INSTRUCTIONS =
  "This image should be a bank's mobile check deposit confirmation (a phone screenshot or photo). " +
  "Read ONLY what is printed on it. Never guess or fill in a value you cannot see.\n\n" +
  "RESPOND WITH ONLY a JSON object (no markdown, no other text) in exactly this shape:\n" +
  '{ "is_deposit_receipt": boolean, "account_last4": string|null, "amount": number|null, ' +
  '"deposit_date": "YYYY-MM-DD"|null, "confirmation_number": string|null, "confidence": "high"|"medium"|"low" }\n\n' +
  "RULES:\n" +
  "- account_last4: the last 4 digits of the account the check was deposited INTO (shown like ...3746, x3746, " +
  "****3746 or 'Checking 3746'). Not a routing number, not the check number. null if not shown.\n" +
  "- amount: the deposit amount in dollars as a number (1457.10). null if not shown.\n" +
  "- deposit_date: the date of the deposit on the receipt. null if not shown. Do not use today's date.\n" +
  "- confirmation_number: the confirmation / reference / transaction number, exactly as printed. null if not shown.\n" +
  "- confidence: high when every value you returned is clearly legible; medium when one is hard to read; " +
  "low when the image is blurry, cut off, or is not a deposit receipt.\n" +
  "- If it is not a deposit receipt: is_deposit_receipt false, every value null, confidence low.";

export type DepositRead = {
  last4: string | null;
  amount: number | null;
  date: string | null;
  confirmation: string | null;
  confidence: "high" | "medium" | "low";
};

function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, day] = s.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1, day));
  return d.getUTCFullYear() === y && d.getUTCMonth() === m - 1 && d.getUTCDate() === day;
}

/** Model text -> a clean read, or null when the answer is not usable JSON. Anything malformed becomes null, never a guess. */
export function parseDepositRead(rawText: string): DepositRead | null {
  let cleaned = String(rawText || "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (!cleaned.startsWith("{")) {
    const s = cleaned.indexOf("{");
    const e = cleaned.lastIndexOf("}");
    if (s === -1 || e <= s) return null;
    cleaned = cleaned.slice(s, e + 1);
  }
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(cleaned);
  } catch {
    return null;
  }
  if (!p || typeof p !== "object") return null;

  const notReceipt = p.is_deposit_receipt === false;
  const digits = String(p.account_last4 ?? "").replace(/[^0-9]/g, "");
  const last4 = !notReceipt && digits.length >= 4 ? digits.slice(-4) : null;

  let amount: number | null = null;
  const rawAmt = typeof p.amount === "string" ? Number(String(p.amount).replace(/[$,\s]/g, "")) : Number(p.amount);
  if (!notReceipt && p.amount !== null && p.amount !== undefined && Number.isFinite(rawAmt) && rawAmt > 0 && rawAmt < 10_000_000) {
    amount = Math.round(rawAmt * 100) / 100;
  }

  const dateStr = String(p.deposit_date ?? "");
  const date = !notReceipt && isRealDate(dateStr) ? dateStr : null;

  const conf = String(p.confirmation_number ?? "").trim();
  const confirmation = !notReceipt && conf && conf.toLowerCase() !== "null" ? conf.slice(0, 64) : null;

  let confidence: DepositRead["confidence"] =
    p.confidence === "high" || p.confidence === "medium" || p.confidence === "low" ? p.confidence : "low";
  if (notReceipt || (!last4 && amount === null)) confidence = "low";

  return { last4, amount, date, confirmation, confidence };
}
