// The parts of the admission forms the CRM writes on, as word/document.xml. The wording, cell layout and old
// highlights are those of the live templates (read from a generated packet, 2026-12-28). People are made up.
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const run = (text, { hl, b } = {}) =>
  `<w:r><w:rPr>${hl ? `<w:highlight w:val="${hl}"/>` : ""}${b ? "<w:b/><w:bCs/>" : ""}<w:sz w:val="17"/><w:szCs w:val="17"/></w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
export const para = (...runs) => `<w:p><w:pPr><w:spacing w:after="60"/></w:pPr>${runs.map((r) => (r.startsWith("<") ? r : run(r))).join("")}</w:p>`;
const BORDERS = ["top", "left", "bottom", "right"].map((s) => `<w:${s} w:val="single" w:color="999999" w:sz="4"/>`).join("");
const cell = (w, content, fill) =>
  `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${w}"/><w:tcBorders>${BORDERS}</w:tcBorders>${fill ? `<w:shd w:fill="${fill}" w:val="clear"/>` : ""}<w:tcMar><w:left w:type="dxa" w:w="100"/></w:tcMar><w:vAlign w:val="center"/></w:tcPr>${content}</w:tc>`;
const row = (...cells) => `<w:tr>${cells.join("")}</w:tr>`;
const table = (...rows) => `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/></w:tblPr>${rows.join("")}</w:tbl>`;
const labels = (widths, texts) => row(...texts.map((t, i) => cell(widths[i], para(run(t, { b: true })), "EAF3EF")));
const values = (widths, texts) => row(...texts.map((t, i) => cell(widths[i], t ? para(run(t)) : "<w:p><w:pPr/></w:p>")));
const sign = (label, hl) => row(cell(6360, para(run(label, { hl, b: true })) + para(" "), "EAF3EF"), cell(3000, para(run("DATE:", { b: true })), "EAF3EF"));
const initials = para(run("______ ("), run("Resident or Responsible Person", { hl: "yellow" }), run("'s Initials)"));

const W4 = [3360, 2000, 2000, 2000];
export const LIC_604 = [
  table(
    labels([6360, 3000], ["NAME OF FACILITY", "TELEPHONE"]),
    values([6360, 3000], ["Rose Home", "916-555-0000"]),
  ),
  table(
    labels(W4, ["NAME OF RESIDENT", "SOCIAL SECURITY NO. (VOLUNTARY)", "BIRTHDATE", "DATE OF ADMISSION"]),
    values(W4, ["Sam Sample", "", "01/02/1950", ""]),
    labels([6360, 3000], ["RESPONSIBLE PERSON", "RELATIONSHIP"]),
    values([6360, 3000], ["", ""]),
    labels([6360, 3000], ["RESPONSIBLE PERSON — ADDRESS", "TELEPHONE"]),
    values([6360, 3000], ["", ""]),
    labels([9360], ["RESPONSIBLE PERSON — EMAIL (optional, for notice delivery)"]),
    values([9360], [""]),
  ),
  para("(4) Lodging:"),
  para("☐ single room"),
  para("☐ double room"),
  para("☐ Other meal services described as follows: ______________________________"),
  initials,
  para(run("(9) Assistance with personal activities of daily living as follows (check all applicable): ____ dressing, ____ eating, ____ toileting, ____ bathing, ____ grooming, ____ mobility tasks, and ____ other personal care needs: ", { hl: "yellow" }), run("____________________")),
  para("☐ (17) Bedside care and tray service when the resident is ill."),
  para("The licensee must have a theft and loss program. I"),
  para(run("☐ accept", { hl: "yellow" })),
  para(run("☐ decline", { hl: "yellow" })),
  para("to have my personal items inventoried."),
  para("☒ I accept the terms above."),
  table(
    sign("RESIDENT:", "yellow"),
    sign("RESIDENT'S RESPONSIBLE PERSON OR CONSERVATOR (IF APPLICABLE):"),
    sign("LICENSEE / FACILITY REPRESENTATIVE:", "green"),
  ),
].join("");

const LINE = "_".repeat(50);
const acknowledgment = [
  para(`Resident Name: ${LINE}`),
  para(run("Resident Signature", { hl: "yellow" }), run(`: ${LINE}  Date: ____________________`)),
  para("If signed by someone other than the Resident:"),
  para(`Responsible Party Name: ${LINE}`),
  para("Capacity (check one):"),
  ...["Power of Attorney", "Conservator of Person", "Conservator of Estate", "Authorized Representative"].map((c) => para(`☐ ${c}`)),
  para("☐ Other: ______________________________"),
  para(`Responsible Party Signature: ${LINE}  Date: ____________________`),
  para(run("Administrator Signature", { hl: "green" }), run(`: ${LINE}  Date: ____________________`)),
].join("");

export const ADDENDUM = [
  para("Room type at admission:"),
  para("☐ Single (private) room"),
  para("☐ Double (shared) room"),
  para("(check one)"),
  para("☐ Other: ______________________________"),
  initials,
  para("Email for notices: ______________________________"),
  para("Mailing address for notices: ______________________________"),
  acknowledgment,
].join("");

export const FEE_SCHEDULE = [
  table(
    row(cell(5000, para("Cash, check, or money order")), cell(4360, para("No processing fee"))),
    row(cell(5000, para("ACH / Electronic Transfer")), cell(4360, para("1% of the transaction amount"))),
    row(cell(5000, para("Credit/Debit Card")), cell(4360, para("3% of the transaction amount"))),
    row(cell(5000, para("Returned / Failed ACH or Check Fee")), cell(4360, para("$35 per item"))),
  ),
  acknowledgment,
].join("");

export const HOUSE_RULES = acknowledgment;

export const RATE_SIGNATURES = [
  para("Responsible Party (if any): ______________________________"),
  para(run("Resident Signature", { hl: "yellow" }), run(`: ${LINE}  Date: ____________________`)),
  para(`Responsible Party Signature: ${LINE}  Date: ____________________`),
  para(run("Administrator Signature", { hl: "green" }), run(`: ${LINE}  Date: ____________________`)),
].join("");

/** A stand-in for the PizZip object the edge function works on. */
export function zipOf(body) {
  let xml = `<w:document><w:body>${body}</w:body></w:document>`;
  return { file: (_n, d) => (d === undefined ? { asText: () => xml } : (xml = d)), xml: () => xml };
}

export const paragraphs = (xml) =>
  [...xml.matchAll(/<w:p(?: [^>]*)?>([\s\S]*?)<\/w:p>/g)].map((m) =>
    [...m[1].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join("").replace(/&apos;/g, "'").replace(/&amp;/g, "&"));
