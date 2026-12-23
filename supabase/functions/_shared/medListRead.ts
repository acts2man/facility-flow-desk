// read-med-list: pure rules (no Deno, no network) so they can be unit-tested with vitest.
//
// The function reads an uploaded medication list (a photo or PDF of a MAR sheet or pharmacy / hospital list) and PROPOSES what to
// add, change or stop on the resident's MAR. The AI only EXTRACTS what is printed; the comparison with the MAR is done here, in
// code, so it can be tested. The answer is advisory: nothing changes on the MAR until a person approves a line.

export const MED_LIST_BUCKET = "medication-lists";
// Images and PDFs are sent base64-encoded; 4.5 MB raw keeps the request well inside the model's limits. Uploads are shrunk first.
export const MAX_LIST_BYTES = Math.floor(4.5 * 1024 * 1024);
export const MAX_LINES = 80;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** Exactly the path med_list_read_start() accepts: <resident id>/<uuid>.(png|jpg|jpeg|webp|pdf). */
export function validListPath(residentId: unknown, path: unknown): boolean {
  if (typeof residentId !== "string" || typeof path !== "string") return false;
  if (!new RegExp(`^${UUID}$`).test(residentId)) return false;
  return new RegExp(`^${residentId}/${UUID}\\.(png|jpg|jpeg|webp|pdf)$`).test(path);
}

export function mediaTypeFor(path: string, blobType?: string | null): string | null {
  const ok = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
  if (blobType && ok.has(blobType)) return blobType;
  const ext = (path.split(".").pop() || "").toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "pdf") return "application/pdf";
  return null;
}

export const READ_INSTRUCTIONS =
  "This file should be a resident's medication list (a MAR sheet, pharmacy printout, or hospital / doctor medication list). " +
  "Read ONLY what is printed or written on it. Never guess, never complete a value from your own knowledge of the drug, " +
  "and never invent a value that is not on the page.\n\n" +
  "RESPOND WITH ONLY a JSON object (no markdown, no other text) in exactly this shape:\n" +
  '{ "is_medication_list": boolean, "summary": string, "list_date": "YYYY-MM-DD"|null, "overall_confidence": "high"|"medium"|"low", ' +
  '"lines": [ { "name": string|null, "dosage": string|null, "frequency": string|null, "times": string[], "route": string|null, ' +
  '"prescriber": string|null, "prn": boolean, "discontinued_on_sheet": boolean, "source_text": string, "page": number|null, ' +
  '"legible": boolean, "confidence": "high"|"medium"|"low" } ] }\n\n' +
  "RULES:\n" +
  "- One entry in lines per medication row on the sheet, in the order printed. Include every row, even one you cannot fully read.\n" +
  "- name: the drug name as printed (brand or generic, exactly as written; keep ER / XR / SR if printed). dosage: the strength and " +
  "amount per dose as printed (for example '10 mg' or '1 tablet'). frequency: the schedule in words as printed (for example " +
  "'twice daily' or 'at bedtime'); do NOT convert clock times into words.\n" +
  "- times: the clock times printed for this medication (for example ['8AM','5PM']); empty array when none are printed.\n" +
  "- route: only if printed (oral, topical ...); null otherwise. prescriber: only if printed; null otherwise. Do not use a date " +
  "to fill anything: a start date is NOT collected.\n" +
  "- prn: true only when the row says PRN or as needed. discontinued_on_sheet: true only when the row is crossed out or marked " +
  "stopped / discontinued / D/C.\n" +
  "- source_text: the row copied verbatim as best you can read it (one line, no resident name).\n" +
  "- legible: false when any part of the row is smudged, cut off or too small to read with certainty; then set the unreadable " +
  "values to null and confidence to low.\n" +
  "- confidence: high when every value you returned is clearly legible; medium when one is hard to read; low otherwise.\n" +
  "- summary: one short sentence describing the document type (no resident name, no medications). list_date: the date printed on " +
  "the list or the month it covers (use the first of the month when only a month is printed); null if none.\n" +
  "- If it is not a medication list: is_medication_list false, lines empty, overall_confidence low.";

export type ListLine = {
  name: string | null;
  dosage: string | null;
  frequency: string | null;
  times: string[];
  route: string | null;
  prescriber: string | null;
  prn: boolean;
  discontinued: boolean;
  sourceText: string;
  page: number | null;
  legible: boolean;
  confidence: "high" | "medium" | "low";
};
export type ListRead = {
  isList: boolean;
  summary: string | null;
  listDate: string | null;
  overall: "high" | "medium" | "low";
  lines: ListLine[];
};

function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};
const conf = (v: unknown): "high" | "medium" | "low" => (v === "high" || v === "medium" ? v : "low");

/** Model text -> a clean read, or null when the answer is not usable JSON. Anything malformed becomes null, never a guess. */
export function parseMedListRead(rawText: string): ListRead | null {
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
  const isList = p.is_medication_list === true;
  const rawLines = Array.isArray(p.lines) ? (p.lines as unknown[]) : [];
  const lines: ListLine[] = [];
  for (const r of rawLines.slice(0, MAX_LINES)) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const times = (Array.isArray(o.times) ? o.times : []).map((t) => str(t, 16)).filter((t): t is string => !!t).slice(0, 12);
    const page = typeof o.page === "number" && Number.isInteger(o.page) && o.page > 0 && o.page < 1000 ? o.page : null;
    lines.push({
      name: str(o.name, 200), dosage: str(o.dosage, 200), frequency: str(o.frequency, 200), times,
      route: str(o.route, 60), prescriber: str(o.prescriber, 200),
      prn: o.prn === true, discontinued: o.discontinued_on_sheet === true,
      sourceText: str(o.source_text, 600) ?? "", page, legible: o.legible !== false, confidence: conf(o.confidence),
    });
  }
  const d = typeof p.list_date === "string" && isRealDate(p.list_date) ? p.list_date : null;
  return { isList, summary: str(p.summary, 600), listDate: d, overall: conf(p.overall_confidence), lines: isList ? lines : [] };
}

// ── comparison with the MAR ──────────────────────────────────────────────────────────────────────────────────────────

const FORM_WORDS = new Set(["tablet", "tablets", "tab", "tabs", "capsule", "capsules", "cap", "caps", "oral", "solution", "suspension",
  "liquid", "injection", "cream", "ointment", "patch", "drops", "spray", "inhaler", "hcl", "hydrochloride", "sodium"]);

/** Lower-case name tokens with strengths, forms and punctuation removed. ER / XR / SR / CR / DR are kept: they are different drugs. */
export function nameTokens(name: string | null | undefined): string[] {
  return String(name || "").toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|ml|units?|iu|%|meq)\b/g, " ")
    .replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
    .filter((t) => t && !/^\d+(\.\d+)?$/.test(t) && !FORM_WORDS.has(t));
}

export function normDose(d: string | null | undefined): string {
  return String(d || "").toLowerCase().replace(/milligrams?/g, "mg").replace(/micrograms?/g, "mcg").replace(/millilit(er|re)s?/g, "ml")
    .replace(/tablets?|tabs?|capsules?|caps?/g, "tab").replace(/[^a-z0-9.]/g, "");
}

const FREQ_SYNONYMS: [RegExp, string][] = [
  [/\b(four times (a |per )?(day|daily)|qid|4x)\b/, "4x"],
  [/\b(three times (a |per )?(day|daily)|tid|3x)\b/, "3x"],
  [/\b(twice (a |per )?(day|daily)|two times (a |per )?(day|daily)|bid|2x)\b/, "2x"],
  [/\b(once (a |per )?(day|daily)|one time (a |per )?(day|daily)|every day|daily|qd|1x)\b/, "1x"],
  [/\b(at bed ?time|bedtime|hs|qhs|at night|nightly)\b/, "bedtime"],
  [/\b(as needed|prn)\b/, "prn"],
  [/\b(weekly|once a week|every week)\b/, "weekly"],
  [/\b(every morning|in the morning|qam)\b/, "morning"],
];

export function extractTimes(text: string): string[] {
  const out: string[] = [];
  const re = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const h = Number(m[1]);
    if (h < 1 || h > 12) continue;
    out.push(`${h}${m[2] && m[2] !== "00" ? ":" + m[2] : ""}${m[3].toLowerCase()}m`);
  }
  return out;
}

/** One comparable key for "how often": the schedule word (once / twice daily, bedtime, PRN ...) plus the sorted clock times. */
export function freqKey(frequency: string | null | undefined, times: string[] = []): string {
  const text = String(frequency || "").toLowerCase();
  const kinds: string[] = [];
  for (const [re, k] of FREQ_SYNONYMS) {
    // "twice daily" also contains the bare word "daily": a higher count wins over the once-a-day pattern
    if (k === "1x" && kinds.some((x) => x === "2x" || x === "3x" || x === "4x")) continue;
    if (re.test(text) && !kinds.includes(k)) kinds.push(k);
  }
  const allTimes = [...times.flatMap((t) => extractTimes(t)), ...extractTimes(text)];
  const uniq = [...new Set(allTimes)].sort();
  if (/\(\s*prn\s*\)/.test(text) && !kinds.includes("prn")) kinds.push("prn");
  return `${kinds.sort().join("+")}|${uniq.join(",")}`;
}

/** The text saved on the MAR: the schedule as printed, then the times in brackets (how the MAR tab already shows them). */
export function proposedFrequency(l: ListLine): string | null {
  let f = l.frequency;
  if (l.prn && !/\b(prn|as needed)\b/i.test(f || "")) f = f ? `${f} PRN` : "PRN";
  const times = [...new Set(l.times)];
  if (times.length) f = `${f ? f + " " : ""}(${times.join(", ")})`;
  return f;
}

export type MarMed = {
  id: string; medication_name: string | null; dosage: string | null; frequency: string | null; route: string | null;
  prescribing_physician: string | null; status: string | null;
};
export type FinishLine = {
  action: "add" | "change" | "discontinue" | "keep" | "unclear";
  medication_id: string | null;
  name: string | null; dosage: string | null; frequency: string | null; route: string | null; prescriber: string | null;
  source_text: string; source_page: number | null; confidence: "high" | "medium" | "low"; note: string | null;
};

const lc = (s: string | null | undefined) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Compare what the sheet says with the active MAR. `scope`: 'complete' = the sheet is the whole current list, so an active MAR
 * medication that is not on it is proposed to STOP; 'changes_only' = it is a partial list, so nothing is proposed to stop.
 * A line is never guessed: ambiguous or unreadable lines come back as 'unclear' with the sheet text, never as an add/change.
 */
export function compareToMar(read: ListRead, mar: MarMed[], scope: "complete" | "changes_only"): FinishLine[] {
  const active = mar.filter((m) => (m.status || "active") === "active");
  const used = new Set<string>();
  const out: FinishLine[] = [];
  let sawUnreadable = false;

  for (const l of read.lines) {
    const base = { source_text: l.sourceText, source_page: l.page };
    const toks = nameTokens(l.name);
    if (!l.name || !toks.length || !l.legible) {
      sawUnreadable = true;
      out.push({ ...base, action: "unclear", medication_id: null, name: l.name, dosage: l.dosage, frequency: proposedFrequency(l),
        route: l.route, prescriber: l.prescriber, confidence: "low", note: "This row could not be read with certainty. Check the sheet." });
      continue;
    }
    if (l.confidence === "low") sawUnreadable = true;
    const full = toks.join(" ");
    const cands = active.filter((m) => !used.has(m.id) && nameTokens(m.medication_name)[0] === toks[0]);
    const exact = cands.filter((m) => nameTokens(m.medication_name).join(" ") === full);
    let hit: MarMed | null = null;
    let nameNote: string | null = null;
    if (exact.length === 1) hit = exact[0];
    else if (exact.length === 0 && cands.length === 1) {
      hit = cands[0];
      nameNote = "The name on the sheet is not spelled exactly like the MAR; check it is the same medication.";
    } else if (cands.length > 1) {
      out.push({ ...base, action: "unclear", medication_id: null, name: l.name, dosage: l.dosage, frequency: proposedFrequency(l),
        route: l.route, prescriber: l.prescriber, confidence: "low",
        note: "More than one medication on the MAR looks like this one. Match it by hand." });
      continue;
    }

    const freq = proposedFrequency(l);
    if (l.discontinued) {
      if (hit) {
        used.add(hit.id);
        out.push({ ...base, action: "discontinue", medication_id: hit.id, name: l.name, dosage: l.dosage, frequency: freq, route: l.route,
          prescriber: l.prescriber, confidence: l.confidence === "high" ? "high" : "medium", note: "Marked stopped on the sheet." });
      } else {
        out.push({ ...base, action: "keep", medication_id: null, name: l.name, dosage: l.dosage, frequency: freq, route: l.route,
          prescriber: l.prescriber, confidence: l.confidence, note: "Marked stopped on the sheet and not active on the MAR." });
      }
      continue;
    }

    if (!hit) {
      out.push({ ...base, action: "add", medication_id: null, name: l.name, dosage: l.dosage, frequency: freq, route: l.route,
        prescriber: l.prescriber, confidence: l.confidence,
        note: "On the sheet, not on the MAR. Start date and prescriber are left blank unless the sheet gives them." });
      continue;
    }

    used.add(hit.id);
    const diffs: string[] = [];
    const proposed: { dosage: string | null; frequency: string | null; route: string | null; prescriber: string | null } =
      { dosage: null, frequency: null, route: null, prescriber: null };
    if (l.dosage && normDose(l.dosage) !== normDose(hit.dosage)) { proposed.dosage = l.dosage; diffs.push("dose"); }
    if ((l.frequency || l.times.length || l.prn) && freqKey(freq, []) !== freqKey(hit.frequency, [])) {
      proposed.frequency = freq; diffs.push("how often / times");
    }
    if (l.route && lc(l.route) !== lc(hit.route)) { proposed.route = l.route; diffs.push("route"); }
    if (l.prescriber && lc(l.prescriber) !== lc(hit.prescribing_physician)) { proposed.prescriber = l.prescriber; diffs.push("prescriber"); }

    if (diffs.length === 0) {
      out.push({ ...base, action: "keep", medication_id: hit.id, name: l.name, dosage: null, frequency: null, route: null, prescriber: null,
        confidence: l.confidence, note: nameNote ? "Matches the MAR. " + nameNote : "Matches the MAR." });
    } else {
      out.push({ ...base, action: "change", medication_id: hit.id, name: l.name, ...proposed,
        confidence: nameNote && l.confidence === "high" ? "medium" : l.confidence,
        note: `Differs from the MAR: ${diffs.join(", ")}.${nameNote ? " " + nameNote : ""}` });
    }
  }

  if (scope === "complete" && read.lines.length > 0) {
    for (const m of active) {
      if (used.has(m.id)) continue;
      if (sawUnreadable) {
        out.push({ action: "unclear", medication_id: m.id, name: m.medication_name, dosage: null, frequency: null, route: null,
          prescriber: null, source_text: "", source_page: null, confidence: "low",
          note: "Not found on the list, but part of the list was hard to read. Check it by hand before stopping this medication." });
      } else {
        out.push({ action: "discontinue", medication_id: m.id, name: m.medication_name, dosage: null, frequency: null, route: null,
          prescriber: null, source_text: "", source_page: null, confidence: "medium", note: "Active on the MAR but not on this list." });
      }
    }
  }
  return out.slice(0, MAX_LINES);
}
