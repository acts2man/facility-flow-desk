// translate-work-order: pure rules (no Deno, no network) so vitest can test them.
// The function turns the free text on a maintenance work order (what needs fixing, found notes, area labels) into
// Spanish for the maintenance worker. The answer is a convenience: the PDF always keeps the English original beside it.

export const MAX_TEXTS = 80;
export const MAX_TEXT_CHARS = 1500;
export const MAX_TOTAL_CHARS = 24000;

export const TRANSLATE_INSTRUCTIONS =
  "You translate short maintenance work-order text for a repair worker at a senior care home in California. " +
  "Translate each string from English into clear, plain Latin American Spanish that a tradesperson uses on the job " +
  "(for example: wall painting = pintura de pared, door = puerta, bathroom = baño, smoke detector = detector de humo). " +
  "Keep numbers, room numbers, brand names, street names and people's names exactly as written. Do not add, explain or " +
  "leave out anything. If a string is already Spanish, return it unchanged. " +
  "Answer with ONLY a JSON array of strings, the same length and order as the input, and nothing else.";

/** Validate the request body: { texts: string[] } -> cleaned list, or null when it is not acceptable. */
export function validateTexts(input: unknown): string[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_TEXTS) return null;
  let total = 0;
  const out: string[] = [];
  for (const t of input) {
    if (typeof t !== "string") return null;
    const s = t.trim();
    if (s.length > MAX_TEXT_CHARS) return null;
    total += s.length;
    out.push(s);
  }
  if (total > MAX_TOTAL_CHARS) return null;
  return out;
}

/** Read the model's answer: a JSON array of strings with exactly `expected` entries, else null. */
export function parseTranslations(raw: string, expected: number): string[] | null {
  let s = String(raw || "").trim();
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = s.indexOf("[");
  const end = s.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  try {
    const arr = JSON.parse(s.slice(start, end + 1));
    if (!Array.isArray(arr) || arr.length !== expected) return null;
    if (!arr.every((x) => typeof x === "string")) return null;
    return arr.map((x: string) => x.trim());
  } catch {
    return null;
  }
}
