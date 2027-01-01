// read-bottle-label: pure rules (no Deno, no network) so they can be unit-tested with vitest.
//
// The AI copies what is PRINTED on one pharmacy bottle label. It never decides anything: the screen shows the copy, a person
// picks which medication it belongs to and confirms each value. Nothing is stored by the function.

// A phone photo shrunk in the browser is far under this; it keeps the request well inside the model's limits.
export const MAX_BOTTLE_BYTES = Math.floor(3.5 * 1024 * 1024);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const validResidentId = (v: unknown): boolean => typeof v === "string" && UUID.test(v);
export const BOTTLE_MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp"];

export const BOTTLE_INSTRUCTIONS =
  "This should be a photo of ONE pharmacy prescription bottle label. Copy ONLY what is printed on it. Never guess, never complete " +
  "a value from your own knowledge of the drug, and never invent a value that is not visible.\n\n" +
  "RESPOND WITH ONLY a JSON object (no markdown, no other text) in exactly this shape:\n" +
  '{ "is_bottle_label": boolean, "drug_name": string|null, "strength": string|null, "directions": string|null, ' +
  '"quantity": number|null, "refills_remaining": number|null, "rx_number": string|null, "pharmacy": string|null, ' +
  '"prescriber": string|null, "date_filled": "YYYY-MM-DD"|null, "discard_after": "YYYY-MM-DD"|null, ' +
  '"days_supply": number|null, "unclear": string[], "legible": boolean, "confidence": "high"|"medium"|"low" }\n\n' +
  "RULES:\n" +
  "- drug_name: as printed (keep ER / XR / SR). strength: the strength printed (for example '500 mg'). directions: the SIG exactly " +
  "as printed (for example 'Take 1 tablet by mouth twice daily').\n" +
  "- quantity: the count of tablets / units dispensed, only if printed. refills_remaining: only if printed (0 when it says no refills).\n" +
  "- rx_number: the prescription number only, digits and letters as printed. Do not use a phone number, a store number or a lot number.\n" +
  "- date_filled: the fill date. discard_after: the 'discard after' / 'use before' / expiration date. Dates only when a full real date " +
  "is printed (a 2-digit year means 20xx); otherwise null.\n" +
  "- days_supply: only when 'days supply' is printed. Do NOT work it out from quantity and directions.\n" +
  "- Never read a patient name, address or date of birth: leave them out entirely.\n" +
  "- unclear: the JSON key of EVERY value you could not read with certainty, even one letter or digit of it (for example " +
  "[\"strength\"]). Set each of those values to null. Never return a best guess. Empty list only when everything printed is clear.\n" +
  "- legible: false when any part is smudged, cut off, curved away or too small to read with certainty; set unreadable values to null " +
  "and confidence to low. confidence: high when every returned value is clearly legible.\n" +
  "- If the photo is not a bottle label: is_bottle_label false, every value null, confidence low.";

export type BottleRead = {
  isLabel: boolean;
  drugName: string | null;
  strength: string | null;
  directions: string | null;
  quantity: number | null;
  refills: number | null;
  rxNumber: string | null;
  pharmacy: string | null;
  prescriber: string | null;
  dateFilled: string | null;
  discardAfter: string | null;
  daysSupply: number | null;
  /** Labels of the values that were printed but not readable (shown to the person, left blank). */
  unclear: string[];
  legible: boolean;
  confidence: "high" | "medium" | "low";
};

const KEY_LABEL: Record<string, string> = {
  drug_name: "drug", strength: "strength", directions: "directions", quantity: "quantity", refills_remaining: "refills",
  rx_number: "Rx number", pharmacy: "pharmacy", prescriber: "prescriber", date_filled: "date filled",
  discard_after: "expiration date", days_supply: "days of supply",
};
const ORDER_KEYS = ["drug_name", "strength", "directions"];

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};
const whole = (v: unknown, max: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null;
function realDate(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return y >= 2000 && y <= 2100 ? v : null;
}

/** Model text -> a clean read, or null when the answer is not usable JSON. Malformed values become null, never a guess. */
export function parseBottleRead(rawText: string): BottleRead | null {
  let cleaned = String(rawText || "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (!cleaned.startsWith("{")) {
    const s = cleaned.indexOf("{");
    const e = cleaned.lastIndexOf("}");
    if (s === -1 || e <= s) return null;
    cleaned = cleaned.slice(s, e + 1);
  }
  let p: Record<string, unknown>;
  try { p = JSON.parse(cleaned); } catch { return null; }
  if (!p || typeof p !== "object") return null;
  // A value the reader was not sure of is dropped here, whatever it sent for it. When it says it was unsure but not of what, the
  // whole order (drug, strength, directions) is dropped: blank is safe, a guess is not.
  const unclear = (Array.isArray(p.unclear) ? p.unclear : []).filter((k): k is string => typeof k === "string" && Object.hasOwn(KEY_LABEL, k));
  const unsure = p.legible === false || p.confidence !== "high";
  if (unsure && unclear.length === 0 && ORDER_KEYS.every((k) => p[k] !== null && p[k] !== undefined)) unclear.push(...ORDER_KEYS);
  for (const k of unclear) p[k] = null;
  const isLabel = p.is_bottle_label === true;
  const rx = str(p.rx_number, 40);
  const conf = p.confidence === "high" || p.confidence === "medium" ? p.confidence : "low";
  const empty: BottleRead = {
    isLabel: false, drugName: null, strength: null, directions: null, quantity: null, refills: null, rxNumber: null,
    pharmacy: null, prescriber: null, dateFilled: null, discardAfter: null, daysSupply: null, unclear: [], legible: false, confidence: "low",
  };
  if (!isLabel) return empty;
  return {
    isLabel: true,
    drugName: str(p.drug_name, 200), strength: str(p.strength, 100), directions: str(p.directions, 400),
    quantity: whole(p.quantity, 100000), refills: whole(p.refills_remaining, 32767),
    rxNumber: rx && /^[A-Za-z0-9\-/]{3,40}$/.test(rx) ? rx : null,
    pharmacy: str(p.pharmacy, 200), prescriber: str(p.prescriber, 200),
    dateFilled: realDate(p.date_filled), discardAfter: realDate(p.discard_after),
    daysSupply: (() => { const d = whole(p.days_supply, 1000); return d && d >= 1 ? d : null; })(),
    unclear: [...new Set(unclear)].map((k) => KEY_LABEL[k]),
    legible: p.legible !== false, confidence: conf,
  };
}
