import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import {
  TYPE_BOXES, typeKeysForIncident, formatDatePT, ageOn, sexLetter, splitPhone, splitAddress, buildLic624Data,
  wrapText, fitIntoBoxes, DESCRIPTION_BOXES, COMMENT_BOXES,
} from "@/lib/lic624";
import { fillLic624 } from "@/lib/lic624Pdf";

const template = () => readFileSync("public/forms/lic624.pdf");

describe("LIC 624 boxes match the official form", () => {
  it("every type checkbox sits on a checkbox of the state's PDF, and every box is used once", async () => {
    const pdf = await PDFDocument.load(template());
    const rects = pdf.getForm().getFields().filter((f) => f.constructor.name === "PDFCheckBox")
      .flatMap((f) => f.acroField.getWidgets().map((w) => { const r = w.getRectangle(); return { x: Math.min(r.x, r.x + r.width), y: Math.min(r.y, r.y + r.height) }; }));
    const page1 = rects.filter((r) => r.y > 400);
    for (const [k, [x, y]] of Object.entries(TYPE_BOXES)) {
      expect(page1.some((r) => Math.abs(r.x - x) < 2 && Math.abs(r.y - y) < 2), k).toBe(true);
    }
    expect(Object.keys(TYPE_BOXES)).toHaveLength(27);
  });
  it("the form is the 4/99 LIC 624 with two pages", async () => {
    const pdf = await PDFDocument.load(template());
    expect(pdf.getPageCount()).toBe(2);
    expect(DESCRIPTION_BOXES).toHaveLength(5);
    expect(COMMENT_BOXES).toHaveLength(13);
  });
});

describe("filling rules", () => {
  it("only ticks an unambiguous type", () => {
    expect(typeKeysForIncident("fall")).toEqual(["injury_accident"]);
    expect(typeKeysForIncident("Fall (With Injury)")).toEqual(["injury_accident"]);
    expect(typeKeysForIncident("AWOL (Elopement)")).toEqual(["unauthorized_absence"]);
    expect(typeKeysForIncident("hospitalization")).toEqual(["hospitalization"]);
    expect(typeKeysForIncident("Death")).toEqual(["other_explain"]);
    for (const t of ["behavioral", "Behavioral Outburst", "Medication Error", "other", "", null]) expect(typeKeysForIncident(t)).toEqual([]);
  });
  it("dates, age, sex, phone and address", () => {
    expect(formatDatePT("2027-01-02T07:30:00Z")).toBe("01/01/2027");
    expect(formatDatePT("2025-03-04")).toBe("03/04/2025");
    expect(formatDatePT("junk")).toBe("");
    expect(ageOn("1940-05-05", "2027-05-04")).toBe("86");
    expect(ageOn("1940-05-05", "2027-05-05")).toBe("87");
    expect(ageOn("", "2027-05-05")).toBe("");
    expect(sexLetter("Female")).toBe("F");
    expect(sexLetter("other")).toBe("");
    expect(splitPhone("(916) 555-0100")).toEqual({ area: "916", number: "555-0100" });
    expect(splitPhone("555")).toEqual({ area: "", number: "555" });
    expect(splitAddress("100 Example St, Sacramento, CA 95814")).toEqual({ street: "100 Example St", cityStateZip: "Sacramento, CA 95814" });
    expect(splitAddress("somewhere odd")).toEqual({ street: "somewhere odd", cityStateZip: "" });
  });
  it("leaves unknowns blank and strips the #NN home prefix", () => {
    const d = buildLic624Data({
      incident: { reported_at: "2027-01-01T18:00:00Z", incident_type: "other", description: "  Something happened.  " },
      facility: { display_name: "#12 Example Home", phone: "9165550100" },
      residents: [{ first_name: "Ann", last_name: "Example", gender: "Female" }],
    });
    expect(d.facilityName).toBe("Example Home");
    expect(d.residents[0]).toMatchObject({ name: "Ann Example", age: "", sex: "F", admitted: "", dateOccurred: "01/01/2027" });
    expect(d.typeKeys).toEqual([]);
    expect(d.description).toBe("Something happened.");
    expect(d.observed + d.immediateAction + d.physician + d.submittedBy).toBe("");
    expect(d.medicalYes).toBeNull();
  });
  it("wraps and fits text, and reports overflow", () => {
    const m = (s) => s.length * 4;
    expect(wrapText("aaa bbb ccc", m, 40)).toEqual(["aaa bbb", "ccc"]);
    expect(fitIntoBoxes("short", DESCRIPTION_BOXES, (s, size) => s.length * size * 0.5).overflow).toBe("");
    const long = Array(400).fill("word").join(" ");
    const fit = fitIntoBoxes(long, DESCRIPTION_BOXES, (s, size) => s.length * size * 0.5);
    expect(fit.overflow.length).toBeGreaterThan(0);
    expect(fit.lines.at(-1).text).toMatch(/continued/);
  });
});

describe("the PDF", () => {
  const data = () => buildLic624Data({
    incident: { reported_at: "2027-01-01T18:00:00Z", incident_type: "fall", description: "Invented: resident slipped in the hall." },
    facility: { licensee_name: "Example Home LLC", phone: "(916) 555-0100", address: "100 Example St, Sacramento, CA 95814" },
    residents: [{ first_name: "Ann", last_name: "Example", date_of_birth: "1940-05-05", gender: "Female", move_in_date: "2025-01-02" }],
  });
  it("is two pages with no leftover fill-in fields", async () => {
    const out = await PDFDocument.load(await fillLic624(template(), data()));
    expect(out.getPageCount()).toBe(2);
    expect(out.getForm().getFields()).toHaveLength(0);
  });
  it("adds one continuation page only when text does not fit", async () => {
    const d = data();
    d.description = Array(500).fill("slipped").join(" ");
    expect((await PDFDocument.load(await fillLic624(template(), d))).getPageCount()).toBe(3);
  });
  it("handles characters the form font lacks", async () => {
    const d = data();
    d.description = "Resident\u2019s \u201cfall\u201d \u2014 caf\u00e9 \u2603";
    await expect(fillLic624(template(), d)).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe("read-only", () => {
  it("the generator code never writes a row or sends anything", () => {
    for (const f of ["src/lib/lic624Api.js", "src/components/documents/Lic624Generator.jsx", "src/components/residents/Lic624Button.jsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/\.(create|update|delete|insert|upsert)\s*\(|functions\.invoke|sendEmail|fetch\(["'`]\/api/);
    }
  });
});
