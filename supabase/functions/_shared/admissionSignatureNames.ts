/**
 * Admission packet: print the resident's name in every signature area and give
 * every checkbox character its own run in "Segoe UI Symbol".
 *
 * Runs on the FILLED word/document.xml (after docxtemplater has rendered the
 * tokens), so no template file and no document_template row changes. Used by
 * generate-admission-document for both the resident and the lead packet.
 *
 * Rules (owner spec, Dec 2):
 *   1. A run that reads "Resident Name: ______" (House Rules, Optional Services &
 *      Fee Schedule, Admissions Agreement Addendum) gets the name in place of the
 *      blank line, underlined.
 *   2. A paragraph that starts with "Resident Signature" and is NOT directly
 *      below a "Resident Name:" paragraph (Rate Disclosure & Change Addendum)
 *      gets a new "Resident Name: <name>" paragraph inserted above it.
 *   3. The LIC 604 signatures table cell "RESIDENT:" gets the name next to the
 *      label (same weight and size, no highlight).
 *   4. Every ☐ ☒ ☑ goes in its own run with rFonts "Segoe UI Symbol". Which box
 *      is ticked never changes: the characters are copied as they are.
 *
 * Rules 1-3 are skipped when there is no real name (blank, or the "Resident"
 * placeholder residentFullName() falls back to). Every rule is idempotent:
 * running the patch twice gives the same XML.
 */

export type SignaturePatchCounts = {
  name_lines: number;
  name_paragraphs_added: number;
  lic604_resident_cells: number;
  checkbox_runs: number;
};

const CHECKBOX_RE = /[☐☑☒]/;
const CHECKBOX_SPLIT_RE = /([☐☑☒])/;
const SYMBOL_FONT =
  '<w:rFonts w:ascii="Segoe UI Symbol" w:hAnsi="Segoe UI Symbol" w:eastAsia="Segoe UI Symbol" w:cs="Segoe UI Symbol"/>';

// One run holding exactly one <w:t>: <w:r ...>[<w:rPr>...</w:rPr>]<w:t ...>text</w:t></w:r>
const RUN_RE =
  /<w:r(?: [^>]*)?>(<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>)?<w:t(?: [^>]*)?>([^<]*)<\/w:t><\/w:r>/g;

// A paragraph (paragraphs do not nest; <w:pPr> is excluded by the [ >] after <w:p).
const PARA_RE = /<w:p(?: [^>]*)?>(?:(?!<w:p[ >])[\s\S])*?<\/w:p>/g;

export function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function decodeText(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function paragraphText(p: string): string {
  const parts: string[] = [];
  p.replace(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g, (_m, t) => {
    parts.push(t);
    return "";
  });
  return decodeText(parts.join(""));
}

function run(rPr: string, text: string): string {
  return `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
}

function withoutHighlight(rPr: string): string {
  return rPr.replace(/<w:highlight\b[^>]*\/>/g, "");
}

function withUnderline(rPr: string): string {
  const base = (rPr || "<w:rPr></w:rPr>").replace(/<w:u\b[^>]*\/>/g, "");
  return base.replace("</w:rPr>", '<w:u w:val="single"/></w:rPr>');
}

function withSymbolFont(rPr: string): string {
  const base = (rPr || "<w:rPr></w:rPr>").replace(/<w:rFonts\b[^>]*\/>/g, "");
  const style = base.match(/^<w:rPr><w:rStyle\b[^>]*\/>/);
  if (style) return style[0] + SYMBOL_FONT + base.slice(style[0].length);
  return base.replace("<w:rPr>", "<w:rPr>" + SYMBOL_FONT);
}

/** Usable name for the signature areas, or "" when there is none. */
export function signatureName(name: unknown): string {
  const n = String(name ?? "").replace(/\s+/g, " ").trim();
  return n && n !== "Resident" ? n : "";
}

export function patchSignatureXml(
  xml: string,
  rawName: unknown,
): { xml: string; counts: SignaturePatchCounts } {
  const counts: SignaturePatchCounts = {
    name_lines: 0,
    name_paragraphs_added: 0,
    lic604_resident_cells: 0,
    checkbox_runs: 0,
  };
  const name = signatureName(rawName);
  const nameXml = xmlEscape(name);
  let out = xml;

  if (name) {
    // Rule 1: "Resident Name: ______" -> "Resident Name: " + underlined name.
    out = out.replace(RUN_RE, (whole, rPr = "", text) => {
      const m = decodeText(text).match(/^(\s*Resident Name:\s*)_{3,}\s*$/);
      if (!m) return whole;
      counts.name_lines++;
      return run(rPr, xmlEscape(m[1].replace(/\s*$/, " "))) + run(withUnderline(withoutHighlight(rPr)), nameXml);
    });

    // Rule 3: LIC 604 "RESIDENT:" cell -> label + name, when nothing follows it yet.
    out = out.replace(RUN_RE, (whole, rPr = "", text, offset: number, all: string) => {
      if (decodeText(text).trim() !== "RESIDENT:") return whole;
      if (!all.startsWith("</w:p>", offset + whole.length)) return whole;
      counts.lic604_resident_cells++;
      return whole + run(withoutHighlight(rPr), " " + nameXml);
    });

    // Rule 2: printed name above a "Resident Signature" line that has none.
    let prevText = "";
    out = out.replace(PARA_RE, (p) => {
      const text = paragraphText(p).trim();
      let result = p;
      if (/^Resident Signature\b/.test(text) && !/^Resident Name:/.test(prevText)) {
        const pPr = (p.match(/^<w:p(?: [^>]*)?>(<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<\/w:pPr>)/) || [])[1] || "";
        const rPrs = [...p.matchAll(/<w:r(?: [^>]*)?>(<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>)?/g)].map((m) => m[1] || "");
        const plain = withoutHighlight(rPrs.find((r) => !/<w:highlight\b/.test(r)) ?? rPrs[0] ?? "");
        const added = `<w:p>${pPr}${run(plain, "Resident Name: ")}${run(withUnderline(plain), nameXml)}</w:p>`;
        counts.name_paragraphs_added++;
        result = added + p;
      }
      prevText = text;
      return result;
    });
  }

  // Rule 4: each checkbox character in its own run, font Segoe UI Symbol.
  out = out.replace(RUN_RE, (whole, rPr = "", text) => {
    if (!CHECKBOX_RE.test(text)) return whole;
    counts.checkbox_runs++;
    return text
      .split(CHECKBOX_SPLIT_RE)
      .filter((seg: string) => seg !== "")
      .map((seg: string) => (CHECKBOX_RE.test(seg) ? run(withSymbolFont(rPr), seg) : run(rPr, seg)))
      .join("");
  });

  return { xml: out, counts };
}

// deno-lint-ignore no-explicit-any
type ZipLike = { file: (...args: any[]) => any };

/** Patch word/document.xml inside a PizZip in place. Returns the counts. */
export function applySignatureNames(zip: ZipLike, name: unknown): SignaturePatchCounts | null {
  const f = zip.file("word/document.xml") as { asText(): string } | null;
  if (!f) return null;
  const { xml, counts } = patchSignatureXml(f.asText(), name);
  zip.file("word/document.xml", xml);
  return counts;
}
