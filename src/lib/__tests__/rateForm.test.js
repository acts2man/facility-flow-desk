// Rate form dialog -> Rate Disclosure & Change Addendum (supabase/functions/_shared/rateForm.ts).
// The fixtures are the text of both live templates (read 2026-12-15 from the document-templates bucket), turned
// into word/document.xml here: one paragraph per line, and each line cut into several runs at awkward places so
// every label, blank and box is split across <w:t> nodes the way Word often saves them.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  validateRateForm,
  buildPlacements,
  patchRateFormXml,
  applyRateForm,
  blockTotal,
  formatDate,
  parseAmount,
  labelEnd,
} from "../../../supabase/functions/_shared/rateForm.ts";
import { applySignatureNames } from "../../../supabase/functions/_shared/admissionSignatureNames.ts";

const FIX = path.join(__dirname, "fixtures");
const lines = (v) =>
  fs.readFileSync(path.join(FIX, `rate_disclosure_${v}.txt`), "utf8")
    .split("\n")
    .map((l) => l.replace(/\{\{resident_name\}\}/, "Jane Doe").replace(/\{\{facility_name\}\}/, "Rose Home"))
    .filter(Boolean);

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Cut a line into runs of 1..7 characters (deterministic), so labels, underscores and boxes straddle runs.
function toParagraph(line, seed) {
  const runs = [];
  let i = 0;
  let k = seed;
  while (i < line.length) {
    const n = 1 + (k % 7);
    k = (k * 31 + 7) % 101;
    const t = line.slice(i, i + n);
    runs.push(`<w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`);
    i += n;
  }
  return `<w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${runs.join("")}</w:p>`;
}
const docXml = (v, seed = 3, edit = (l) => l) =>
  `<?xml version="1.0"?><w:document><w:body>${lines(v).map((l, i) => toParagraph(edit(l), seed + i)).join("")}</w:body></w:document>`;

// The text of the patched document, one string per paragraph.
function textLines(xml) {
  const out = [];
  xml.replace(/<w:p(?: [^>]*)?>(?:(?!<w:p[ >])[\s\S])*?<\/w:p>/g, (p) => {
    let t = "";
    p.replace(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g, (_m, x) => ((t += x), ""));
    out.push(t.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
    return "";
  });
  return out;
}
const lineStarting = (ls, start, nth = 0) => ls.filter((l) => l.replace(/^[☐☒\s]+/, "").startsWith(start))[nth];

const privateAnswers = () => ({
  type: "change",
  responsible_party: "John Doe (son)",
  original_admission_date: "2026-03-02",
  reasons: ["level_of_care", "other"],
  reason_other: "Added night checks",
  effective_date: "2027-01-01",
  previous: { resident_amount: "4,500", resident_per: "month" },
  new: { resident_amount: "5000", resident_per: "month" },
});

const programAnswers = () => ({
  type: "initial",
  responsible_party: "",
  original_admission_date: "2026-12-20",
  reasons: ["transition_program", "other"],
  reason_other: "Wrap approved",
  effective_date: "2026-12-20",
  new: {
    resident_amount: "1,234.5",
    resident_per: "month",
    program_amount: "150",
    program_per: "day",
    funding_source: "MasterCare Wrap",
    total: "5,734.50",
  },
  basis: ["authorization_letter", "other"],
  basis_letter_date: "2026-12-18",
  basis_other: "Navigator email",
});

describe("value helpers", () => {
  it("formats dates and amounts", () => {
    expect(formatDate("2026-12-01")).toBe("12/01/2026");
    expect(formatDate("2026-02-30")).toBeNull();
    expect(formatDate("12/01/2026")).toBeNull();
    expect(parseAmount("$1,250.5")).toBe(1250.5);
    expect(parseAmount("")).toBeNull();
    expect(Number.isNaN(parseAmount("12.345"))).toBe(true);
    expect(Number.isNaN(parseAmount("abc"))).toBe(true);
  });
  it("works out the monthly total only when every portion is per month", () => {
    expect(blockTotal({ resident_amount: "4500", resident_per: "month" }, "private_pay")).toBe(4500);
    expect(blockTotal({ resident_amount: "150", resident_per: "day" }, "private_pay")).toBeNull();
    expect(blockTotal({ resident_amount: "1000", resident_per: "month", program_amount: "3000", program_per: "month" }, "program_funded")).toBe(4000);
    expect(blockTotal({ resident_amount: "1000", resident_per: "month", program_amount: "100", program_per: "day" }, "program_funded")).toBeNull();
    expect(blockTotal({ resident_amount: "1", resident_per: "day", total: "3,100" }, "program_funded")).toBe(3100);
  });
  it("matches a label across spacing, case and curly apostrophes", () => {
    expect(labelEnd("☐  Resident’s portion:  $ ___", "Resident's portion:")).toBe(22);
    expect(labelEnd("Rate Correction — x", "Rate Change")).toBe(-1);
    expect(labelEnd("Dated:  ____", "Dated:")).toBe(6);
  });
});

describe("validateRateForm", () => {
  it("accepts complete answers for each version", () => {
    expect(validateRateForm(privateAnswers(), "private_pay")).toEqual([]);
    expect(validateRateForm(programAnswers(), "program_funded")).toEqual([]);
  });
  it("requires the type, the effective date and the new resident portion", () => {
    const e = validateRateForm({ new: {} }, "private_pay");
    expect(e).toContain("Choose the type of addendum.");
    expect(e).toContain("Enter the effective date.");
    expect(e).toContain("New rate: enter the resident's portion.");
  });
  it("requires the program portion and funding source on program-funded only", () => {
    const a = programAnswers();
    a.new = { resident_amount: "100", resident_per: "month" };
    const e = validateRateForm(a, "program_funded");
    expect(e).toContain("New rate: enter the program portion.");
    expect(e).toContain("New rate: enter the funding source.");
    const p = privateAnswers();
    p.new.program_amount = "5";
    expect(validateRateForm(p, "private_pay")).toContain("New rate: a private pay rate form has no program portion.");
  });
  it("refuses a reason or basis that is not on that version of the form", () => {
    const p = privateAnswers();
    p.reasons = ["transition_program"];
    expect(validateRateForm(p, "private_pay")).toContain("One of the reasons does not belong on this version of the form.");
    p.reasons = [];
    p.basis = ["share_of_cost"];
    expect(validateRateForm(p, "private_pay")).toContain("A private pay rate form has no Basis for New Rate section.");
  });
  it("needs the correction details for a correction, and only then", () => {
    const p = privateAnswers();
    p.type = "correction";
    let e = validateRateForm(p, "private_pay");
    expect(e).toContain("Choose which document is being corrected.");
    expect(e).toContain("Describe the error being corrected.");
    p.type = "change";
    p.correction_nature = "x";
    e = validateRateForm(p, "private_pay");
    expect(e).toContain("Correction details only apply to a Rate Correction.");
  });
  it("needs the other text when Other is ticked, and per day / month with an amount", () => {
    const p = privateAnswers();
    p.reason_other = "";
    p.new.resident_per = null;
    const e = validateRateForm(p, "private_pay");
    expect(e).toContain("Type the other reason.");
    expect(e).toContain("New rate: choose per day or per month for the resident's portion.");
  });
});

describe("patchRateFormXml on the private pay template", () => {
  const run = (answers, seed) => {
    const res = patchRateFormXml(docXml("private_pay", seed), buildPlacements(answers, "private_pay"));
    return { ...res, ls: textLines(res.xml) };
  };
  for (const seed of [1, 4, 9, 23]) {
    it(`places every answer (run split ${seed})`, () => {
      const { missing, ls } = run(privateAnswers(), seed);
      expect(missing).toEqual([]);
      expect(lineStarting(ls, "Rate Change")).toMatch(/^☒/);
      expect(lineStarting(ls, "Initial Rate Disclosure")).toMatch(/^☐/);
      expect(lineStarting(ls, "Rate Correction")).toMatch(/^☐/);
      expect(lineStarting(ls, "Responsible Party (if any):")).toBe("Responsible Party (if any):  John Doe (son)");
      expect(lineStarting(ls, "Original Admission Date:")).toBe("Original Admission Date:  03/02/2026");
      expect(lineStarting(ls, "Level-of-care increase")).toMatch(/^☒/);
      expect(lineStarting(ls, "General rate increase")).toMatch(/^☐/);
      expect(lineStarting(ls, "Other:")).toBe("☒  Other: Added night checks");
      expect(lineStarting(ls, "This addendum takes effect on:")).toBe("This addendum takes effect on:  01/01/2027");
      expect(lineStarting(ls, "Resident’s portion:", 0)).toBe("Resident’s portion:  $ 4,500.00  per  ☐ day    ☒ month");
      expect(lineStarting(ls, "Total monthly rate:", 0)).toBe("Total monthly rate:  $ 4,500.00");
      expect(lineStarting(ls, "Resident’s portion:", 1)).toBe("Resident’s portion:  $ 5,000.00  per  ☐ day    ☒ month");
      expect(lineStarting(ls, "Total monthly rate:", 1)).toBe("Total monthly rate:  $ 5,000.00");
      // Untouched: correction blanks, signatures.
      expect(lineStarting(ls, "Dated:")).toBe("Dated:  ____________________");
      expect(lineStarting(ls, "Resident Signature:")).toMatch(/_{10}/);
    });
  }
  it("leaves the previous rate blank when none is given (initial disclosure)", () => {
    const a = privateAnswers();
    a.type = "initial";
    a.previous = null;
    a.new.resident_per = "day";
    const { missing, ls } = run(a, 5);
    expect(missing).toEqual([]);
    expect(lineStarting(ls, "Resident’s portion:", 0)).toBe("Resident’s portion:  $ _______________  per  ☐ day    ☐ month");
    expect(lineStarting(ls, "Resident’s portion:", 1)).toBe("Resident’s portion:  $ 5,000.00  per  ☒ day    ☐ month");
    // Per day: no monthly total can be worked out, so it stays blank.
    expect(lineStarting(ls, "Total monthly rate:", 1)).toBe("Total monthly rate:  $ _______________");
  });
  it("ticks the corrected document(s) and fills the correction lines", () => {
    const a = privateAnswers();
    a.type = "correction";
    a.corrected_documents = ["agreement_addendum", "prior_rate_addendum"];
    a.corrected_dated = "2026-06-01";
    a.correction_nature = "Rate typed as $4,050 instead of $4,500 & missing date";
    const { missing, ls, xml } = run(a, 7);
    expect(missing).toEqual([]);
    expect(lineStarting(ls, "Rate Correction")).toMatch(/^☒/);
    expect(lineStarting(ls, "Original Admission Agreement")).toMatch(/^☐/);
    expect(lineStarting(ls, "Admissions Agreement Addendum")).toMatch(/^☒/);
    expect(lineStarting(ls, "Prior Rate Disclosure & Change Addendum")).toMatch(/^☒/);
    expect(lineStarting(ls, "Dated:")).toBe("Dated:  06/01/2026");
    expect(lineStarting(ls, "Nature of the error being corrected:")).toBe(
      "Nature of the error being corrected:  Rate typed as $4,050 instead of $4,500 & missing date",
    );
    expect(xml).toContain("&amp; missing date");
  });
  it("reports what it could not place instead of guessing", () => {
    const xml = docXml("private_pay", 3, (l) => l.replace("Total monthly rate", "Monthly total"));
    const res = patchRateFormXml(xml, buildPlacements(privateAnswers(), "private_pay"));
    expect(res.missing).toEqual(["previous:total", "new:total"]);
  });
});

describe("patchRateFormXml on the program-funded template", () => {
  for (const seed of [2, 6, 11]) {
    it(`places every answer (run split ${seed})`, () => {
      const res = patchRateFormXml(docXml("program_funded", seed), buildPlacements(programAnswers(), "program_funded"));
      expect(res.missing).toEqual([]);
      const ls = textLines(res.xml);
      expect(lineStarting(ls, "Initial Rate Disclosure")).toMatch(/^☒/);
      expect(lineStarting(ls, "Transition to ongoing program funding")).toMatch(/^☒/);
      expect(lineStarting(ls, "Initial Recuperative Care authorization")).toMatch(/^☐/);
      // "Other:" appears twice: once under the reasons, once under Basis for New Rate.
      expect(lineStarting(ls, "Other:", 0)).toBe("☒  Other: Wrap approved");
      expect(lineStarting(ls, "Other:", 1)).toBe("☒  Other: Navigator email");
      expect(lineStarting(ls, "Resident’s portion:", 0)).toBe("Resident’s portion:  $ _______________  per  ☐ day    ☐ month");
      expect(lineStarting(ls, "Resident’s portion:", 1)).toBe("Resident’s portion:  $ 1,234.50  per  ☐ day    ☒ month");
      expect(lineStarting(ls, "Program portion:", 1)).toBe("Program portion:  $ 150.00  per  ☒ day    ☐ month");
      expect(lineStarting(ls, "Funding source:", 0)).toMatch(/_{10}/);
      expect(lineStarting(ls, "Funding source:", 1)).toBe("Funding source:  MasterCare Wrap");
      expect(lineStarting(ls, "Total monthly cost:")).toBe("Total monthly cost:  $ 5,734.50");
      expect(lineStarting(ls, "Program authorization letter dated")).toBe("☒  Program authorization letter dated 12/18/2026");
      expect(lineStarting(ls, "Share-of-cost determination")).toMatch(/^☐/);
      expect(lineStarting(ls, "Original Admission Date:")).toBe("Original Admission Date:  12/20/2026");
      // Blank answer: the line keeps its blank.
      expect(lineStarting(ls, "Responsible Party (if any):")).toMatch(/_{10}/);
    });
  }
});

describe("applyRateForm", () => {
  const fakeZip = (xml) => {
    const files = { "word/document.xml": xml };
    return {
      files,
      file(name, content) {
        if (content !== undefined) {
          files[name] = content;
          return this;
        }
        return files[name] === undefined ? null : { asText: () => files[name] };
      },
    };
  };
  it("writes the patched XML, and works with the signature patch run after it", () => {
    const zip = fakeZip(docXml("private_pay"));
    const res = applyRateForm(zip, privateAnswers(), "private_pay");
    expect(res.errors).toEqual([]);
    expect(res.missing).toEqual([]);
    // The signature patch (admissionSignatureNames) runs next in the function and copies ☒ as is.
    const sigZip = {
      file: zip.file.bind(zip),
    };
    applySignatureNames(sigZip, "Jane Doe");
    const ls = textLines(zip.files["word/document.xml"]);
    expect(lineStarting(ls, "Rate Change")).toMatch(/^☒/);
    expect(lineStarting(ls, "Resident’s portion:", 1)).toContain("☒ month");
  });
  it("changes nothing when an answer is invalid or cannot be placed", () => {
    const xml = docXml("private_pay");
    const zip = fakeZip(xml);
    expect(applyRateForm(zip, { ...privateAnswers(), effective_date: "" }, "private_pay").errors).toContain("Enter the effective date.");
    expect(zip.files["word/document.xml"]).toBe(xml);
    const zip2 = fakeZip(docXml("private_pay", 3, (l) => l.replace("This addendum takes effect on", "Takes effect")));
    expect(applyRateForm(zip2, privateAnswers(), "private_pay").missing).toEqual(["effective_date"]);
    expect(zip2.files["word/document.xml"]).not.toContain("01/01/2027");
  });
});

describe("rate form dialog helpers (src/lib/rateFormDialog.js)", async () => {
  const d = await import("../rateFormDialog.js");
  it("lists the reasons printed on each version of the form", () => {
    expect(d.reasonOptions("private_pay").map((r) => r.value)).toEqual(["initial_admission", "general_increase", "level_of_care", "accommodation", "other"]);
    expect(d.reasonOptions("program_funded")).toHaveLength(9);
  });
  it("sends only what applies, and the server's checks pass on a filled-in dialog", () => {
    const s = d.emptyRateForm({ effective_date: "2027-01-01", original_admission_date: "2026-12-20" });
    s.new.resident_amount = "1200";
    s.new.program_amount = "3800";
    s.new.funding_source = "MasterCare Wrap";
    s.correction_nature = "left over from another try";
    s.basis_other = "ignored, Other not ticked";
    const pp = d.toRateFormPayload(s, "program_funded");
    expect(pp.correction_nature).toBe("");
    expect(pp.basis_other).toBe("");
    expect(pp.previous).toBeNull();
    expect(d.rateFormErrors(s, "program_funded")).toEqual([]);
    expect(d.suggestedTotal(s.new, "program_funded")).toBe("5,000.00");
    // The same answers on private pay: program portion not allowed there.
    const priv = d.toRateFormPayload(s, "private_pay");
    expect(priv.new.program_amount).toBeUndefined();
    expect(d.rateFormErrors(s, "private_pay")).toEqual([]);
  });
  it("shows the server's sentence when something is missing", () => {
    expect(d.rateFormErrors(d.emptyRateForm(), "private_pay")).toEqual(
      expect.arrayContaining(["Enter the effective date.", "New rate: enter the resident's portion."]),
    );
  });
});

import { emptyRateForm as _empty, toRateFormPayload as _payload, rateFormErrors as _errs, reasonOptions as _opts, INITIAL_REASON as _IR } from "../rateFormDialog";
import { describe as _d, it as _it, expect as _e } from "vitest";
_d("initial admission reason", () => {
  _it("is first in the list and the default for an initial disclosure", () => {
    _e(_opts("program_funded")[0].value).toBe(_IR);
    _e(_empty().reasons).toEqual([_IR]);
    _e(_empty({ type: "change" }).reasons).toEqual([]);
  });
  _it("prints as Other with the initial admission text", () => {
    const s = { ..._empty({ effective_date: "2026-12-01" }), new: { resident_amount: "100", resident_per: "month", program_amount: "", program_per: "month", funding_source: "", total: "" } };
    const p = _payload(s, "private_pay");
    _e(p.reasons).toEqual(["other"]);
    _e(p.reason_other).toBe("Initial admission rate");
    _e(_errs(s, "private_pay").filter((m) => /other/i.test(m))).toEqual([]);
  });
  _it("keeps another typed reason beside it", () => {
    const s = { ..._empty(), reasons: [_IR, "other"], reason_other: "Room change" };
    const p = _payload(s, "private_pay");
    _e(p.reason_other).toBe("Initial admission rate; Room change");
  });
});
