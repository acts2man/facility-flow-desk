/**
 * Work order wording: the heading of a job, and the English / Spanish text of the PDF.
 * Pure (no network, no jsPDF) so it can be tested. Free text (what needs fixing, area, plan note) is translated by the
 * translate-work-order edge function; the fixed labels are in STRINGS.
 */

export const LANGUAGES = [
  { value: "en", label: "English" },
  { value: "es", label: "Español (Spanish)" },
];

export const STRINGS = {
  en: {
    company: "Sacramento Senior Care",
    title: "Maintenance work order",
    for: "For",
    date: "Date",
    jobs: (n, homes) => `${n} job${n === 1 ? "" : "s"} at ${homes} home${homes === 1 ? "" : "s"}. Please call the home before you arrive.`,
    home: "Home",
    noHome: "No home picked",
    phone: "Phone",
    urgent: "URGENT",
    area: "Area",
    found: "Details",
    planNew: "Plan: replace with new",
    note: "Note",
    needed: "Needed by",
    noPhotos: "(Photos could not be added to this PDF.)",
    page: "page",
    of: "of",
    original: "English original",
    locale: "en-US",
  },
  es: {
    company: "Sacramento Senior Care",
    title: "Orden de trabajo de mantenimiento",
    for: "Para",
    date: "Fecha",
    jobs: (n, homes) => `${n} trabajo${n === 1 ? "" : "s"} en ${homes} casa${homes === 1 ? "" : "s"}. Por favor llame a la casa antes de llegar.`,
    home: "Casa",
    noHome: "Casa no indicada",
    phone: "Teléfono",
    urgent: "URGENTE",
    area: "Área",
    found: "Detalles",
    planNew: "Plan: reemplazar con uno nuevo",
    note: "Nota",
    needed: "Necesario para el",
    noPhotos: "(No se pudieron agregar las fotos a este PDF.)",
    page: "página",
    of: "de",
    original: "Original en inglés",
    locale: "es-US",
  },
};

const HEADLINE_MAX = 110;

function clean(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim();
}

/**
 * What a job says at the top: what needs to be fixed, not the walkthrough question.
 * A walkthrough repair leads with the overseer's own note ("Wall painting needed"); the question label becomes the area.
 * A hand-made request already has a title that says what is wrong. No note: the label is all there is.
 * -> { headline, details, area }  (all English, details/area may be "")
 */
export function jobHeading(job) {
  const label = clean(job?.item_label);
  const note = clean(job?.note);
  if (job?.kind === "request" || !note) {
    return { headline: label || "Repair", details: job?.kind === "request" ? note : "", area: "" };
  }
  const firstLine = clean(String(job.note).split(/\r?\n/).find((l) => clean(l)) || note);
  const restLines = clean(String(job.note).split(/\r?\n/).filter((l) => clean(l)).slice(1).join(" "));
  if (firstLine.length <= HEADLINE_MAX) {
    return { headline: firstLine, details: restLines, area: label };
  }
  const cut = firstLine.slice(0, HEADLINE_MAX).replace(/\s+\S*$/, "");
  return { headline: `${cut}...`, details: note, area: label };
}

/** Every English text of an order that needs translating, deduplicated, in a stable order. */
export function collectTranslatable(homes, vendor) {
  const set = new Set();
  const add = (s) => { const t = clean(s); if (t) set.add(t); };
  add(vendor?.specialty);
  for (const h of homes || []) {
    for (const j of h.jobs || []) {
      const hd = jobHeading(j);
      add(hd.headline); add(hd.details); add(hd.area); add(j.plan_note);
    }
  }
  return [...set];
}

/** texts[i] -> translations[i] as a lookup; a text with no translation is returned unchanged. */
export function makeTranslator(texts, translations) {
  const map = new Map();
  (texts || []).forEach((t, i) => { if (translations?.[i]) map.set(t, translations[i]); });
  return (s) => { const t = clean(s); return t ? (map.get(t) || t) : ""; };
}

export function fmtOrderDate(d, lang) {
  if (!d) return "";
  const [y, m, day] = String(d).slice(0, 10).split("-").map(Number);
  if (!y) return String(d);
  return new Date(y, m - 1, day).toLocaleDateString(STRINGS[lang]?.locale || "en-US", { month: "short", day: "numeric", year: "numeric" });
}
