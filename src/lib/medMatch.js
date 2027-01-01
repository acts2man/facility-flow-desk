// Matching a medication across the med list, the bottle label, the MAR and the centrally
// stored record (PURE; the AI never decides a match). Any difference in drug, strength,
// how many per dose, or how often is reported. Two 250 mg tablets against an order for one
// 500 mg tablet have the same total but ARE a difference: staff may not swap one for the other.
// Nothing here changes a medication; it only describes differences for a person to settle.

const SALT_WORDS = new Set(["mg", "mcg", "ml", "g", "units", "unit", "hcl", "hydrochloride", "sodium", "potassium", "tablet", "tablets", "tab", "tabs", "capsule", "capsules", "cap", "caps", "er", "xr", "sr", "dr", "cr", "oral", "solution", "suspension", "the", "and"]);

export function normDrug(name) {
  const t = String(name || "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/).filter((w) => w && !/^\d+(\.\d+)?$/.test(w) && !/^\d+(mg|mcg|g|ml|units?)$/.test(w) && !SALT_WORDS.has(w));
  return t.join(" ").trim();
}

const UNIT = { mg: "mg", milligram: "mg", milligrams: "mg", mcg: "mcg", ug: "mcg", microgram: "mcg", micrograms: "mcg", g: "g", gram: "g", grams: "g", ml: "ml", cc: "ml", unit: "unit", units: "unit", iu: "unit" };

/** First strength in a text: "500 mg" -> {value: 500, unit: "mg"} (grams -> mg, so 0.5 g equals 500 mg). */
export function parseStrength(text) {
  const m = String(text || "").toLowerCase().match(/(\d+(?:\.\d+)?)\s*(milligrams?|micrograms?|mcg|ug|mg|grams?|g|ml|cc|units?|iu)\b/);
  if (!m) return null;
  let value = Number(m[1]);
  let unit = UNIT[m[2]];
  if (unit === "g") { value *= 1000; unit = "mg"; }
  return { value, unit };
}

const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, half: 0.5 };
/** How many tablets/capsules per dose: "2 tabs", "two tablets", "1/2 tablet", "x2". null = not stated. */
export function parseCount(text) {
  const s = String(text || "").toLowerCase();
  let m = s.match(/(\d+)\s*\/\s*(\d+)\s*(?:tab|cap|pill)/);
  if (m) return Number(m[1]) / Number(m[2]);
  m = s.match(/(\d+(?:\.\d+)?)\s*(?:x\s*)?(?:tab|cap|pill)/) || s.match(/\bx\s*(\d+)\b/);
  if (m) return Number(m[1]);
  m = s.match(/\b(one|two|three|four|half)\s*(?:\(\d+\)\s*)?(?:tab|cap|pill)/);
  if (m) return WORD_NUM[m[1]];
  return null;
}

/** Times per day from a frequency text, ignoring bracketed clock times. null = cannot tell, "prn" = as needed. */
export function parsePerDay(freq) {
  const s = String(freq || "").toLowerCase().replace(/\([^)]*\)/g, " ");
  if (/\bprn\b|as needed|if needed|when needed/.test(s)) return "prn";
  if (/\b(qid|four times|4\s*x|4 times)\b/.test(s)) return 4;
  if (/\b(tid|three times|3\s*x|3 times)\b/.test(s)) return 3;
  if (/\b(bid|twice|2\s*x|2 times|two times)\b/.test(s)) return 2;
  let m = s.match(/every\s*(\d+)\s*h/) || s.match(/\bq\s*(\d+)\s*h/);
  if (m) return 24 / Number(m[1]);
  if (/\b(qhs|hs|at bedtime|nightly|bedtime)\b/.test(s)) return 1;
  if (/\b(qd|daily|once|every day|each day|1\s*x|1 time|every morning|every evening|qam|qpm)\b/.test(s)) return 1;
  if (/weekly|every week|once a week/.test(s)) return 1 / 7;
  return null;
}

function bracketTimes(freq) {
  const m = String(freq || "").match(/\(([^)]*)\)/);
  if (!m) return [];
  return m[1].split(/[,;]/).map((x) => x.trim().toUpperCase().replace(/\s+/g, "")).filter((x) => /\d/.test(x));
}

function samePerDay(a, b) {
  if (a === null || b === null) return null;
  if (a === "prn" || b === "prn") return a === b;
  return Math.abs(a - b) < 1e-9;
}

/**
 * Compare two descriptions of one medication: {name, dosage, frequency, route}. Returns
 * {same, differences: [{field, a, b, note}], cannotTell: [field]}. "same" is true only when
 * nothing differs AND nothing was unreadable on either side.
 */
export function compareMeds(a, b) {
  const differences = [];
  const cannotTell = [];
  const na = normDrug(a?.name), nb = normDrug(b?.name);
  if (!na || !nb) cannotTell.push("drug");
  else if (na !== nb && !na.startsWith(nb) && !nb.startsWith(na)) differences.push({ field: "drug", a: a.name, b: b.name, note: "Different drug." });

  const sa = parseStrength(a?.dosage) || parseStrength(a?.name);
  const sb = parseStrength(b?.dosage) || parseStrength(b?.name);
  const ca = parseCount(a?.dosage);
  const cb = parseCount(b?.dosage);
  if (!sa || !sb) cannotTell.push("dose");
  else if (sa.unit !== sb.unit || sa.value !== sb.value) {
    differences.push({ field: "dose", a: a.dosage, b: b.dosage, note: "Different strength." });
  } else if (ca !== null && cb !== null && ca !== cb) {
    differences.push({ field: "dose", a: a.dosage, b: b.dosage, note: "Different number per dose." });
  }
  // Same total from different pieces (two 250 mg vs one 500 mg) is a difference too.
  if (sa && sb && sa.unit === sb.unit && sa.value !== sb.value) {
    const ta = sa.value * (ca ?? 1), tb = sb.value * (cb ?? 1);
    if (ta === tb) differences[differences.length - 1].note = "Different strength. The total is the same, but the tablets are not interchangeable: a person must settle it.";
  }

  const pa = parsePerDay(a?.frequency), pb = parsePerDay(b?.frequency);
  const same = samePerDay(pa, pb);
  if (same === null) cannotTell.push("frequency");
  else if (!same) differences.push({ field: "frequency", a: a.frequency, b: b.frequency, note: "Different how often." });

  const ta = bracketTimes(a?.frequency), tb2 = bracketTimes(b?.frequency);
  if (same && ta.length && tb2.length && ta.join() !== tb2.join()) {
    differences.push({ field: "times", a: ta.join(", "), b: tb2.join(", "), note: "Different clock times." });
  }

  if (a?.route && b?.route && String(a.route).trim().toLowerCase() !== String(b.route).trim().toLowerCase()) {
    differences.push({ field: "route", a: a.route, b: b.route, note: "Different route." });
  }
  return { same: differences.length === 0 && cannotTell.length === 0, differences, cannotTell };
}

export const SOURCE_LABEL = { list: "medication list", label: "bottle label", mar: "MAR", lic622: "centrally stored record" };

/** Compare every source against the MAR: sources = {list, label, mar, lic622} (any may be absent). */
export function compareAgainstMar(sources) {
  const mar = sources?.mar;
  const out = [];
  if (!mar) return out;
  for (const key of ["list", "label", "lic622"]) {
    if (!sources[key]) continue;
    const r = compareMeds(mar, sources[key]);
    if (!r.same) out.push({ source: key, label: SOURCE_LABEL[key], ...r });
  }
  return out;
}

/**
 * Bottle-number checks over one resident's medications (rows with prescription_number, name):
 * a bottle with no number, and one number on two different drugs. Two bottles of the SAME
 * drug under one number are fine (a multi-bottle fill) and are listed so a person sees both.
 */
export function prescriptionNumberFlags(meds) {
  const flags = [];
  const byNumber = new Map();
  for (const m of meds || []) {
    const rx = String(m.prescription_number || "").trim();
    if (!rx) { flags.push({ kind: "missing_number", medication_id: m.id, note: "No prescription number on this bottle." }); continue; }
    if (!byNumber.has(rx)) byNumber.set(rx, []);
    byNumber.get(rx).push(m);
  }
  for (const [rx, rows] of byNumber) {
    const drugs = new Set(rows.map((r) => normDrug(r.medication_name || r.name)));
    if (drugs.size > 1) flags.push({ kind: "number_on_two_drugs", prescription_number: rx, medication_ids: rows.map((r) => r.id), note: "One prescription number is on different drugs." });
    else if (rows.length > 1) flags.push({ kind: "multi_bottle", prescription_number: rx, medication_ids: rows.map((r) => r.id), note: "More than one bottle under one prescription number. Confirm every bottle is the same order." });
  }
  return flags;
}

/** One plain line for a screen: what differs. */
export function describeDifferences(result) {
  if (!result) return "";
  const bits = (result.differences || []).map((d) => d.note);
  if ((result.cannotTell || []).length) bits.push(`Could not compare: ${result.cannotTell.join(", ")}.`);
  return bits.join(" ");
}
