// read-visit-report: pure rules (no Deno, no network) so they can be unit-tested with vitest.
//
// The function reads a scanned licensing (CCLD) or ombudsman visit report and returns what it can see, to FILL the visit
// form on the care-home Visits tab. The answer is advisory: nothing is saved until a person checks the form and presses
// Save, exactly like a hand-typed visit. No report text is stored anywhere by the read.

export const VISIT_REPORT_BUCKET = "facility-documents";
// Images and PDFs are sent base64-encoded; 4.5 MB raw keeps the request inside the model's limits. Photos are shrunk first.
export const MAX_REPORT_BYTES = Math.floor(4.5 * 1024 * 1024);
export const MAX_CITATIONS = 20;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** The path facility_visit_report_read_start() accepts: one file directly in <home>/licensing_visit/, image or PDF. */
export function validReportPath(facilityId: unknown, path: unknown): boolean {
  if (typeof facilityId !== "string" || typeof path !== "string") return false;
  if (!new RegExp(`^${UUID}$`).test(facilityId)) return false;
  const prefix = `${facilityId}/licensing_visit/`;
  if (!path.startsWith(prefix)) return false;
  const rest = path.slice(prefix.length);
  if (!rest || rest.includes("/") || rest.includes("..")) return false;
  return /\.(png|jpg|jpeg|webp|pdf)$/i.test(rest);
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
  "This file should be a California care home inspection or visit report: a Community Care Licensing (CCLD) report such as " +
  "a LIC 809 Facility Evaluation Report, LIC 809D deficiency page or LIC 9099 Licensing Report, or a Long-Term Care " +
  "Ombudsman visit report. Read ONLY what is printed or written on it. Never guess and never fill in a value you cannot see.\n\n" +
  "PRIVACY: never copy a resident's or a staff member's name. Where the report names a person, write the identifier the " +
  "report uses (R1, Resident #1, Staff A), or 'a resident' / 'a staff member'.\n\n" +
  "RESPOND WITH ONLY a JSON object (no markdown, no other text) in exactly this shape:\n" +
  '{ "is_visit_report": boolean, "visit_date": "YYYY-MM-DD"|null, "agency": "licensing"|"ombudsman"|null, ' +
  '"inspector_name": string|null, "cited": boolean|null, "confidence": "high"|"medium"|"low", ' +
  '"citations": [ { "type": "type_a"|"type_b"|null, "section": string|null, "title": string|null, ' +
  '"what_it_said": string|null, "plan_of_correction": string|null, "correction_due_date": "YYYY-MM-DD"|null } ] }\n\n' +
  "RULES:\n" +
  "- visit_date: the date of the visit or inspection on the report. null if not shown. Do not use today's date.\n" +
  "- agency: licensing for CCLD / Community Care Licensing / LIC forms, ombudsman for an Ombudsman report. null if unclear.\n" +
  "- inspector_name: the Licensing Program Analyst (LPA), evaluator or ombudsman named on the report. null if not shown.\n" +
  "- cited: true when the report lists one or more deficiencies or citations, false when it says none were cited, null if unclear.\n" +
  "- citations: one entry per deficiency. type is type_a for 'Type A', type_b for 'Type B', null if not shown. section is the " +
  "regulation section exactly as printed (for example 87303(a) or 1569.312). title is a few words naming what it is about. " +
  "what_it_said is the deficiency text, shortened to at most 600 characters. plan_of_correction is the plan of correction " +
  "text if the report has one (at most 600 characters), else null. correction_due_date is the plan of correction due date " +
  "or correction date printed for that deficiency, else null.\n" +
  "- confidence: high when the report is clear; medium when some text is hard to read; low when the scan is blurry, cut off " +
  "or not a visit report.\n" +
  "- If it is not a visit report: is_visit_report false, every value null, citations [], confidence low.";

export type ReportCitation = {
  type: "type_a" | "type_b" | null;
  section: string | null;
  title: string | null;
  whatItSaid: string | null;
  plan: string | null;
  dueDate: string | null;
};

export type VisitReportRead = {
  isReport: boolean;
  visitDate: string | null;
  agency: "licensing" | "ombudsman" | null;
  inspector: string | null;
  cited: boolean | null;
  confidence: "high" | "medium" | "low";
  citations: ReportCitation[];
};

function isRealDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, day] = s.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1, day));
  return y >= 2000 && y <= 2100 && d.getUTCFullYear() === y && d.getUTCMonth() === m - 1 && d.getUTCDate() === day;
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

/** Model text -> a clean read, or null when the answer is not usable JSON. Anything malformed becomes null, never a guess. */
export function parseVisitReportRead(rawText: string): VisitReportRead | null {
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
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;

  const confidence = p.confidence === "high" || p.confidence === "medium" ? p.confidence : "low";
  if (p.is_visit_report === false) {
    return { isReport: false, visitDate: null, agency: null, inspector: null, cited: null, confidence: "low", citations: [] };
  }
  const citations: ReportCitation[] = (Array.isArray(p.citations) ? p.citations : [])
    .slice(0, MAX_CITATIONS)
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object" && !Array.isArray(c))
    .map((c) => ({
      type: c.type === "type_a" || c.type === "type_b" ? c.type : null,
      section: text(c.section, 40),
      title: text(c.title, 120),
      whatItSaid: text(c.what_it_said, 600),
      plan: text(c.plan_of_correction, 600),
      dueDate: isRealDate(c.correction_due_date) ? c.correction_due_date : null,
    }))
    .filter((c) => c.section || c.title || c.whatItSaid);
  const cited = citations.length > 0 ? true : (typeof p.cited === "boolean" ? p.cited : null);
  return {
    isReport: true,
    visitDate: isRealDate(p.visit_date) ? p.visit_date : null,
    agency: p.agency === "licensing" || p.agency === "ombudsman" ? p.agency : null,
    inspector: text(p.inspector_name, 120),
    cited,
    confidence,
    citations,
  };
}
