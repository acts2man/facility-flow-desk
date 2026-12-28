/**
 * Rate Disclosure & Change Addendum: fill the boxes and blanks from the rate form dialog.
 *
 * The two rate_disclosure templates (private_pay, program_funded) carry only {{resident_name}} and
 * {{facility_name}}. Everything else on the form (which kind of addendum, which reasons, the rates, the
 * effective date) is a ☐ box or a "____" blank. This module fills those on the RENDERED word/document.xml,
 * so no template file and no document_template row changes (same approach as admissionSignatureNames.ts).
 *
 * How a spot on the form is found: by the TEXT of its paragraph, never by position in the file. Each
 * paragraph's text is read across all its <w:t> nodes, so a label split over several runs still matches.
 *   - tick:  the ☐ that starts the paragraph becomes ☒ ("☐  Rate Change — ...").
 *   - per:   the ☐ right before "day" or "month" in "per ☐ day ☐ month" becomes ☒.
 *   - fill:  the first run of underscores after the label is replaced by the value.
 * The rate lines repeat (Previous Rate, then New / Corrected Rate), and "Other:" appears under the reasons
 * and again under Basis for New Rate (program-funded), so the patch keeps track of which heading it is under.
 *
 * Fail closed: every value the caller gave must land somewhere. If one cannot be placed (a template was
 * changed and a label no longer matches), patchRateFormXml reports it in `missing` and the caller refuses
 * the form rather than handing back a half-filled rate form.
 *
 * Pure: no Deno, no network. Tested from src/lib/__tests__/rateForm.test.js.
 */

export type RateVariant = "private_pay" | "program_funded";
export type Per = "day" | "month";

export type RateBlock = {
  resident_amount?: string | number | null;
  resident_per?: Per | null;
  program_amount?: string | number | null;
  program_per?: Per | null;
  funding_source?: string | null;
  total?: string | number | null;
};

export type RateFormInput = {
  type?: "initial" | "change" | "correction";
  corrected_documents?: string[];
  corrected_dated?: string | null;
  correction_nature?: string | null;
  responsible_party?: string | null;
  original_admission_date?: string | null;
  reasons?: string[];
  reason_other?: string | null;
  effective_date?: string | null;
  previous?: RateBlock | null;
  new?: RateBlock | null;
  basis?: string[];
  basis_letter_date?: string | null;
  basis_other?: string | null;
};

export const RATE_FORM_TYPES = ["initial", "change", "correction"] as const;
export const CORRECTED_DOCUMENTS = ["original_agreement", "agreement_addendum", "prior_rate_addendum"] as const;
export const REASONS: Record<RateVariant, readonly string[]> = {
  private_pay: ["general_increase", "level_of_care", "accommodation", "other"],
  program_funded: [
    "initial_recuperative",
    "transition_program",
    "annual_recert",
    "income_change",
    "authorization_ended",
    "general_increase",
    "level_of_care",
    "other",
  ],
};
export const BASIS = ["authorization_letter", "share_of_cost", "general_notice", "other"] as const;

const MAX_TEXT = 300;

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

function clean(v: unknown): string {
  return String(v ?? "").replace(/\s+/g, " ").trim();
}

/** "1250" / "$1,250.5" -> 1250.5; blank -> null; anything else -> NaN. */
export function parseAmount(v: unknown): number | null {
  const s = clean(v).replace(/[$,\s]/g, "");
  if (!s) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Number(s);
}

export function formatAmount(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** "2026-12-01" -> "12/01/2026"; anything that is not a real ISO date -> null. */
export function formatDate(v: unknown): string | null {
  const s = clean(v);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return `${m[2]}/${m[3]}/${m[1]}`;
}

/**
 * Monthly total for one rate block: resident portion (+ program portion on program-funded), only when every
 * counted portion is per month. A typed total always wins. null when it cannot be worked out.
 */
export function blockTotal(block: RateBlock | null | undefined, variant: RateVariant): number | null {
  if (!block) return null;
  const typed = parseAmount(block.total);
  if (typed !== null && !Number.isNaN(typed)) return typed;
  const r = parseAmount(block.resident_amount);
  if (r === null || Number.isNaN(r) || block.resident_per !== "month") return null;
  if (variant === "private_pay") return r;
  const p = parseAmount(block.program_amount);
  if (p === null) return r;
  if (Number.isNaN(p) || block.program_per !== "month") return null;
  return r + p;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export function validateRateForm(input: RateFormInput | null | undefined, variant: RateVariant): string[] {
  const errors: string[] = [];
  if (!input || typeof input !== "object") return ["The rate form answers are missing."];
  if (variant !== "private_pay" && variant !== "program_funded") return ["Unknown rate form version."];

  if (!RATE_FORM_TYPES.includes(input.type as never)) errors.push("Choose the type of addendum.");
  if (input.type === "correction") {
    const docs = input.corrected_documents || [];
    if (!docs.length) errors.push("Choose which document is being corrected.");
    if (docs.some((d) => !CORRECTED_DOCUMENTS.includes(d as never))) errors.push("Unknown corrected document.");
    if (!clean(input.correction_nature)) errors.push("Describe the error being corrected.");
    if (clean(input.corrected_dated) && !formatDate(input.corrected_dated)) errors.push("The corrected document's date is not a valid date.");
  } else if ((input.corrected_documents || []).length || clean(input.correction_nature) || clean(input.corrected_dated)) {
    errors.push("Correction details only apply to a Rate Correction.");
  }

  const reasons = input.reasons || [];
  if (reasons.some((r) => !REASONS[variant].includes(r))) errors.push("One of the reasons does not belong on this version of the form.");
  if (reasons.includes("other") && !clean(input.reason_other)) errors.push("Type the other reason.");
  if (!reasons.includes("other") && clean(input.reason_other)) errors.push("Tick Other to give another reason.");

  if (!formatDate(input.effective_date)) errors.push("Enter the effective date.");
  if (clean(input.original_admission_date) && !formatDate(input.original_admission_date)) {
    errors.push("The original admission date is not a valid date.");
  }

  const checkBlock = (b: RateBlock | null | undefined, label: string, required: boolean) => {
    const blk = b || {};
    const r = parseAmount(blk.resident_amount);
    if (Number.isNaN(r)) errors.push(`${label}: the resident's portion is not a dollar amount.`);
    if (required && r === null) errors.push(`${label}: enter the resident's portion.`);
    if (r !== null && blk.resident_per !== "day" && blk.resident_per !== "month") errors.push(`${label}: choose per day or per month for the resident's portion.`);
    if (Number.isNaN(parseAmount(blk.total))) errors.push(`${label}: the total is not a dollar amount.`);
    if (variant === "program_funded") {
      const p = parseAmount(blk.program_amount);
      if (Number.isNaN(p)) errors.push(`${label}: the program portion is not a dollar amount.`);
      if (required && p === null) errors.push(`${label}: enter the program portion.`);
      if (p !== null && blk.program_per !== "day" && blk.program_per !== "month") errors.push(`${label}: choose per day or per month for the program portion.`);
      if (required && !clean(blk.funding_source)) errors.push(`${label}: enter the funding source.`);
    } else if (parseAmount(blk.program_amount) !== null || clean(blk.funding_source)) {
      errors.push(`${label}: a private pay rate form has no program portion.`);
    }
  };
  checkBlock(input.previous, "Previous rate", false);
  checkBlock(input.new, "New rate", true);

  const basis = input.basis || [];
  if (variant === "private_pay") {
    if (basis.length || clean(input.basis_letter_date) || clean(input.basis_other)) {
      errors.push("A private pay rate form has no Basis for New Rate section.");
    }
  } else {
    if (basis.some((b) => !BASIS.includes(b as never))) errors.push("Unknown basis for the new rate.");
    if (clean(input.basis_letter_date) && !formatDate(input.basis_letter_date)) errors.push("The authorization letter date is not a valid date.");
    if (clean(input.basis_letter_date) && !basis.includes("authorization_letter")) errors.push("Tick the authorization letter to give its date.");
    if (basis.includes("other") && !clean(input.basis_other)) errors.push("Type the other basis.");
    if (!basis.includes("other") && clean(input.basis_other)) errors.push("Tick Other to give another basis.");
  }

  const tooLong = [input.correction_nature, input.responsible_party, input.reason_other, input.basis_other, input.previous?.funding_source, input.new?.funding_source]
    .some((t) => clean(t).length > MAX_TEXT);
  if (tooLong) errors.push(`Keep each typed answer under ${MAX_TEXT} characters.`);
  return errors;
}

// ---------------------------------------------------------------------------
// What goes where
// ---------------------------------------------------------------------------

type Section = "top" | "reasons" | "previous" | "new" | "basis";

/** One spot on the form. `label` is matched at the start of the paragraph text (boxes and spaces skipped). */
export type Placement =
  | { kind: "tick"; section: Section | "any"; label: string; key: string }
  | { kind: "per"; section: Section; label: string; per: Per; key: string }
  | { kind: "fill"; section: Section | "any"; label: string; value: string; key: string };

const TYPE_LABELS: Record<string, string> = {
  initial: "Initial Rate Disclosure",
  change: "Rate Change",
  correction: "Rate Correction",
};
const CORRECTED_LABELS: Record<string, string> = {
  original_agreement: "Original Admission Agreement",
  agreement_addendum: "Admissions Agreement Addendum",
  prior_rate_addendum: "Prior Rate Disclosure & Change Addendum",
};
const REASON_LABELS: Record<string, string> = {
  general_increase: "General rate increase",
  level_of_care: "Level-of-care increase",
  accommodation: "Change in accommodation",
  initial_recuperative: "Initial Recuperative Care authorization",
  transition_program: "Transition to ongoing program funding",
  annual_recert: "Annual recertification or share-of-cost recalculation",
  income_change: "Change in Resident's income or assets",
  authorization_ended: "Program authorization denied, terminated, or suspended",
  other: "Other:",
};
const BASIS_LABELS: Record<string, string> = {
  authorization_letter: "Program authorization letter dated",
  share_of_cost: "Share-of-cost determination",
  general_notice: "General increase notice",
  other: "Other:",
};

/** The list of spots to tick or fill for these (already validated) answers. */
export function buildPlacements(input: RateFormInput, variant: RateVariant): Placement[] {
  const out: Placement[] = [];
  const fill = (section: Section | "any", label: string, value: string | null, key: string) => {
    if (value) out.push({ kind: "fill", section, label, value, key });
  };

  out.push({ kind: "tick", section: "top", label: TYPE_LABELS[input.type!], key: `type:${input.type}` });
  if (input.type === "correction") {
    for (const d of input.corrected_documents || []) out.push({ kind: "tick", section: "top", label: CORRECTED_LABELS[d], key: `corrected:${d}` });
    fill("top", "Dated:", formatDate(input.corrected_dated), "corrected_dated");
    fill("top", "Nature of the error being corrected:", clean(input.correction_nature), "correction_nature");
  }
  fill("any", "Responsible Party (if any):", clean(input.responsible_party), "responsible_party");
  fill("any", "Original Admission Date:", formatDate(input.original_admission_date), "original_admission_date");

  for (const r of input.reasons || []) {
    if (r === "other") fill("reasons", "Other:", clean(input.reason_other), "reason:other");
    out.push({ kind: "tick", section: "reasons", label: REASON_LABELS[r], key: `reason:${r}` });
  }

  fill("any", "This addendum takes effect on:", formatDate(input.effective_date), "effective_date");

  const totalLabel = variant === "private_pay" ? "Total monthly rate:" : "Total monthly cost:";
  for (const which of ["previous", "new"] as const) {
    const b = input[which];
    if (!b) continue;
    const r = parseAmount(b.resident_amount);
    if (r !== null && !Number.isNaN(r)) {
      fill(which, "Resident's portion:", formatAmount(r), `${which}:resident_amount`);
      out.push({ kind: "per", section: which, label: "Resident's portion:", per: b.resident_per as Per, key: `${which}:resident_per` });
    }
    if (variant === "program_funded") {
      const p = parseAmount(b.program_amount);
      if (p !== null && !Number.isNaN(p)) {
        fill(which, "Program portion:", formatAmount(p), `${which}:program_amount`);
        out.push({ kind: "per", section: which, label: "Program portion:", per: b.program_per as Per, key: `${which}:program_per` });
      }
      fill(which, "Funding source:", clean(b.funding_source), `${which}:funding_source`);
    }
    // Program-funded has ONE "Total monthly cost" line, after the New block (it belongs to the new rate).
    if (variant === "private_pay" || which === "new") {
      const t = blockTotal(b, variant);
      if (t !== null) fill(which, totalLabel, formatAmount(t), `${which}:total`);
    }
  }

  if (variant === "program_funded") {
    for (const b of input.basis || []) {
      if (b === "authorization_letter") fill("basis", BASIS_LABELS[b], formatDate(input.basis_letter_date), "basis:letter_date");
      if (b === "other") fill("basis", "Other:", clean(input.basis_other), "basis:other");
      out.push({ kind: "tick", section: "basis", label: BASIS_LABELS[b], key: `basis:${b}` });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// XML patch (the paragraph helpers are shared with admissionPacketDetails.ts and admissionSignerSpots.ts)
// ---------------------------------------------------------------------------

export const PARA_RE = /<w:p(?: [^>]*)?>(?:(?!<w:p[ >])[\s\S])*?<\/w:p>/g;
const T_RE = /<w:t((?: [^>]*)?)>([^<]*)<\/w:t>/g;
const BOX = "☐";
const TICKED = "☒";
const BOXES = /[☐☑☒]/;

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function decode(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

/** Compare text loosely: curly apostrophes as straight, any spacing as one space, no case. */
export function normalize(s: string): string {
  return s.replace(/[‘’ʼ]/g, "'").replace(/[ \t ]+/g, " ").toLowerCase();
}

export type Para = {
  nodes: { attrs: string; text: string; changed: boolean }[];
  /** concatenated decoded text */
  text: string;
  /** for each char of `text`: [node index, offset in node text] */
  map: [number, number][];
};

export function readPara(xml: string): Para {
  const nodes: Para["nodes"] = [];
  xml.replace(T_RE, (_m, attrs, t) => {
    nodes.push({ attrs, text: decode(t), changed: false });
    return "";
  });
  const map: [number, number][] = [];
  let text = "";
  nodes.forEach((n, i) => {
    for (let o = 0; o < n.text.length; o++) map.push([i, o]);
    text += n.text;
  });
  return { nodes, text, map };
}

export function writePara(xml: string, p: Para): string {
  let i = 0;
  return xml.replace(T_RE, (m, attrs) => {
    const n = p.nodes[i++];
    if (!n.changed) return m;
    const a = /xml:space=/.test(attrs) ? attrs : `${attrs} xml:space="preserve"`;
    return `<w:t${a}>${xmlEscape(n.text)}</w:t>`;
  });
}

const SPACE = /[\s\u00a0]/;
function sameChar(a: string, b: string): boolean {
  const n = (c: string) => (/[\u2018\u2019\u02bc]/.test(c) ? "'" : c.toLowerCase());
  return n(a) === n(b);
}

/**
 * Index in p.text just after the label, when the paragraph starts with it (leading boxes and spaces skipped).
 * Case, curly vs straight apostrophes and the amount of spacing do not matter. -1 when it does not start so.
 */
export function labelEnd(text: string, label: string): number {
  let i = 0;
  while (i < text.length && (BOXES.test(text[i]) || SPACE.test(text[i]))) i++;
  let j = 0;
  while (j < label.length) {
    if (SPACE.test(label[j])) {
      if (i >= text.length || !SPACE.test(text[i])) return -1;
      while (j < label.length && SPACE.test(label[j])) j++;
      while (i < text.length && SPACE.test(text[i])) i++;
      continue;
    }
    if (i >= text.length || !sameChar(text[i], label[j])) return -1;
    i++;
    j++;
  }
  return i;
}

/** One change to one character of the paragraph text: replace it (ch may be several characters, or "" to drop it). */
export type Op = { pos: number; ch: string };

export function applyOps(p: Para, ops: Op[]) {
  // Right to left, so a change never moves the position of one still to come.
  ops.sort((a, b) => b.pos - a.pos);
  for (const { pos, ch } of ops) {
    const [ni, o] = p.map[pos];
    const n = p.nodes[ni];
    n.text = n.text.slice(0, o) + ch + n.text.slice(o + 1);
    n.changed = true;
  }
}

/** The ☐ that starts the paragraph. [] when it is already ticked; null when the paragraph has no leading box. */
export function tickFirstBoxOps(text: string): Op[] | null {
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === BOX) return [{ pos: i, ch: TICKED }];
    if (c === TICKED || c === "☑") return [];
    if (!SPACE.test(c)) return null;
  }
  return null;
}

/** The ☐ directly before "day" / "month", after the label. */
function tickPerOps(text: string, from: number, per: Per): Op[] | null {
  for (let i = from; i < text.length; i++) {
    if (text[i] !== BOX && text[i] !== TICKED) continue;
    const after = text.slice(i + 1).replace(/^[\s\u00a0]+/, "").toLowerCase();
    if (after.startsWith(per)) return text[i] === BOX ? [{ pos: i, ch: TICKED }] : [];
  }
  return null;
}

/** The first run of underscores after the label, replaced by the value. Never past a box. */
export function fillOps(text: string, from: number, value: string): Op[] | null {
  let s = from;
  while (s < text.length && text[s] !== "_") {
    if (BOXES.test(text[s])) return null;
    s++;
  }
  if (s >= text.length) return null;
  const ops: Op[] = [{ pos: s, ch: value }];
  for (let i = s + 1; i < text.length && text[i] === "_"; i++) ops.push({ pos: i, ch: "" });
  return ops;
}

function sectionOf(text: string, current: Section): Section {
  const t = normalize(text).trim();
  if (t.startsWith("reason for disclosure")) return "reasons";
  if (t.startsWith("effective date")) return "top";
  if (t.startsWith("previous rate")) return "previous";
  if (t.startsWith("new / corrected rate") || t.startsWith("new/corrected rate")) return "new";
  if (t.startsWith("basis for new rate")) return "basis";
  if (t.startsWith("notice and effect") || t.startsWith("continuing terms") || t.startsWith("signatures")) return "top";
  return current;
}

export type RatePatchResult = { xml: string; placed: string[]; missing: string[] };

/**
 * Tick and fill the spots for these placements. A placement is used once, at the first paragraph (in document
 * order, inside its section) that matches it. Anything not placed comes back in `missing`.
 */
export function patchRateFormXml(xml: string, placements: Placement[]): RatePatchResult {
  const pending = placements.map((pl) => ({ pl, done: false }));
  let section: Section = "top";
  const out = xml.replace(PARA_RE, (paraXml) => {
    const p = readPara(paraXml);
    if (!p.text) return paraXml;
    section = sectionOf(p.text, section);
    const ops: Op[] = [];
    const taken = new Set<number>();
    for (const entry of pending) {
      if (entry.done) continue;
      const { pl } = entry;
      if (pl.section !== "any" && pl.section !== section) continue;
      const end = labelEnd(p.text, pl.label);
      if (end < 0) continue;
      const mine = pl.kind === "tick"
        ? tickFirstBoxOps(p.text)
        : pl.kind === "per"
        ? tickPerOps(p.text, end, pl.per)
        : fillOps(p.text, end, pl.value);
      if (!mine || mine.some((o) => taken.has(o.pos))) continue;
      mine.forEach((o) => taken.add(o.pos));
      ops.push(...mine);
      entry.done = true;
    }
    if (!ops.length) return paraXml;
    applyOps(p, ops);
    return writePara(paraXml, p);
  });
  return {
    xml: out,
    placed: pending.filter((e) => e.done).map((e) => e.pl.key),
    missing: pending.filter((e) => !e.done).map((e) => e.pl.key),
  };
}

/** Validate, then patch word/document.xml of a rendered rate form. */
export function applyRateForm(
  // deno-lint-ignore no-explicit-any
  zip: any,
  input: RateFormInput,
  variant: RateVariant,
): { errors: string[]; missing: string[]; placed: string[] } {
  const errors = validateRateForm(input, variant);
  if (errors.length) return { errors, missing: [], placed: [] };
  const file = zip.file("word/document.xml");
  if (!file) return { errors: ["The rate form file has no document body."], missing: [], placed: [] };
  const res = patchRateFormXml(file.asText(), buildPlacements(input, variant));
  if (res.missing.length) return { errors: [], missing: res.missing, placed: res.placed };
  zip.file("word/document.xml", res.xml);
  return { errors: [], missing: [], placed: res.placed };
}
