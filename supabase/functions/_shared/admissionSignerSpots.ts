/**
 * Admission packet: where each person signs, dates and initials, and the soft color that marks it.
 *
 * One list of rules answers "whose spot is this", from the TEXT on the form, never from a color in the template. So
 * the originals can carry the old highlights or none at all; the result is the same. Two users:
 *   - applySignerHighlights: takes the old bright highlights off and puts the soft role colors on.
 *   - findSignerSpots: lists every spot in reading order (role + kind), for placing e-signature fields.
 *
 * Colors say WHO fills the spot in: yellow = resident, blue = responsible party, green = facility staff. The
 * responsible party's spots are only colored when there is a responsible party. Choices nobody has answered yet
 * (room type, item 9, inventory, capacity) are colored too, so the overseer can see what is left; an answered one
 * loses its color.
 *
 * Pure: no Deno, no network. Tested from src/lib/__tests__/admissionSignerSpots.test.js.
 */
import { applyOps, normalize, PARA_RE, readPara, writePara, type Op } from "./rateForm.ts";
import { CELL_RE, ROW_RE } from "./admissionPacketDetails.ts";

export type SignerRole = "resident" | "responsible_party" | "administrator";
export type SpotKind = "signature" | "date" | "initials";
export type SignerSpot = { role: SignerRole; kind: SpotKind; label: string };

export const ROLE_COLORS: Record<SignerRole, string> = {
  resident: "FFF2A8",
  responsible_party: "CFE8FF",
  administrator: "D3F0CC",
};

/** Signature lines that are a paragraph of their own ("Resident Signature: ____  Date: ____"). */
export function lineRole(text: string): SignerRole | null {
  const t = normalize(text).trim();
  if (/^resident signature\b/.test(t)) return "resident";
  if (/^responsible party signature\b/.test(t)) return "responsible_party";
  if (/^administrator signature\b/.test(t)) return "administrator";
  return null;
}

/** Signature cells of the LIC 604 section 21 table. */
export function cellRole(text: string): SignerRole | null {
  const t = normalize(text).trim();
  if (/^resident:/.test(t)) return "resident";
  if (/^resident's responsible person or conservator\b/.test(t)) return "responsible_party";
  if (/^licensee \/ facility representative:/.test(t)) return "administrator";
  return null;
}
export const isDateCell = (text: string) => /^date:/.test(normalize(text).trim());
export const isInitials = (text: string) => /\(resident or responsible (person|party)'s initials\)/.test(normalize(text));

/** Every signing spot, in reading order. */
export function findSignerSpots(xml: string): SignerSpot[] {
  const found: { at: number; spot: SignerSpot }[] = [];
  for (const row of xml.matchAll(ROW_RE)) {
    const cells = [...row[0].matchAll(CELL_RE)];
    cells.forEach((c, i) => {
      const text = readPara(c[0]).text;
      const role = cellRole(text);
      if (!role) return;
      const at = row.index! + c.index!;
      const label = text.trim().replace(/:.*$/s, "");
      found.push({ at, spot: { role, kind: "signature", label } });
      const next = cells[i + 1];
      if (next && isDateCell(readPara(next[0]).text)) found.push({ at: at + 1, spot: { role, kind: "date", label } });
    });
  }
  for (const p of xml.matchAll(PARA_RE)) {
    const text = readPara(p[0]).text;
    const role = lineRole(text);
    if (role) {
      const label = text.trim().replace(/:.*$/s, "");
      found.push({ at: p.index!, spot: { role, kind: "signature", label } });
      if (/date:/i.test(text)) found.push({ at: p.index! + 1, spot: { role, kind: "date", label } });
    } else if (isInitials(text)) {
      found.push({ at: p.index!, spot: { role: "resident", kind: "initials", label: "Resident or Responsible Person's Initials" } });
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.spot);
}

const RUN_START_RE = /<w:r(?: [^>]*)?>(<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>)?/g;
const HIGHLIGHT_RE = /<w:highlight\b[^>]*\/>/g;

/** Color every run of a paragraph, or (color null) take any color off. */
function paintRuns(xml: string, color: string | null): string {
  return xml.replace(RUN_START_RE, (m, rPr = "") => {
    const open = m.slice(0, m.length - rPr.length);
    const base = rPr.replace(HIGHLIGHT_RE, "").replace(/<w:shd\b[^>]*\/>/g, "");
    if (!color) return open + base;
    return open + (base || "<w:rPr></w:rPr>").replace("</w:rPr>", `<w:shd w:val="clear" w:color="auto" w:fill="${color}"/></w:rPr>`);
  });
}

/** Color a whole table cell. w:shd has a fixed place in w:tcPr: after the borders, before noWrap / margins / vAlign. */
function paintCell(cell: string, color: string): string {
  const shd = `<w:shd w:val="clear" w:color="auto" w:fill="${color}"/>`;
  const cleaned = cell.replace(HIGHLIGHT_RE, "");
  const tcPr = cleaned.match(/<w:tcPr>[\s\S]*?<\/w:tcPr>/)?.[0];
  if (!tcPr) return cleaned.replace(/^(<w:tc(?: [^>]*)?>)/, `$1<w:tcPr>${shd}</w:tcPr>`);
  const bare = tcPr.replace(/<w:shd\b[^>]*\/>/g, "");
  const later = bare.search(/<w:(noWrap|tcMar|textDirection|tcFitText|vAlign|hideMark)\b/);
  const at = later >= 0 ? later : bare.length - "</w:tcPr>".length;
  return cleaned.replace(tcPr, bare.slice(0, at) + shd + bare.slice(at));
}

/** Longest signature blank that keeps "...Signature: ____  Date: ____" on one line of a letter page. */
const MAX_SIGNATURE_BLANK = 38;

function shortenSignatureBlank(paraXml: string): string {
  const p = readPara(paraXml);
  const m = /_{3,}/.exec(p.text);
  if (!m || m[0].length <= MAX_SIGNATURE_BLANK || !/date:/i.test(p.text)) return paraXml;
  const ops: Op[] = [];
  for (let i = m.index + MAX_SIGNATURE_BLANK; i < m.index + m[0].length; i++) ops.push({ pos: i, ch: "" });
  applyOps(p, ops);
  return writePara(paraXml, p);
}

export type HighlightOptions = {
  hasResponsibleParty: boolean;
  /** Keys of the choices already placed on this form (patchChoicesXml().placed). */
  answered?: string[];
};

export function applySignerHighlights(xml: string, opts: HighlightOptions): { xml: string; spots: number } {
  const answered = new Set(opts.answered || []);
  let spots = 0;
  const colorFor = (role: SignerRole) => (role === "responsible_party" && !opts.hasResponsibleParty ? null : ROLE_COLORS[role]);

  // 1. LIC 604 signature table: the whole box, with its date box.
  let out = xml.replace(ROW_RE, (row) => {
    let role: SignerRole | null = null;
    return row.replace(CELL_RE, (cell) => {
      const text = readPara(cell).text;
      const mine = cellRole(text);
      const paint = mine || (role && isDateCell(text) ? role : null);
      role = mine;
      const color = paint ? colorFor(paint) : null;
      if (!color) return cell;
      spots++;
      return paintCell(cell, color);
    });
  });

  // 2. Signature lines, initials, and the choices still waiting for an answer.
  const openChoice = (text: string): { color: string | null } | null => {
    const t = normalize(text).replace(/[☐☑☒]/g, "").trim();
    if (/^(\(9\) )?assistance with personal activities of daily living/.test(t)) return { color: answered.has("adl") ? null : ROLE_COLORS.administrator };
    if (/^(single room|double room|single \(private\) room|double \(shared\) room)$/.test(t)) return { color: answered.has("room_type") ? null : ROLE_COLORS.administrator };
    if (/^(accept|decline)$/.test(t)) return { color: answered.has("inventory") ? null : ROLE_COLORS.resident };
    if (/^capacity \(check one\):?$/.test(t)) return { color: answered.has("capacity") || !opts.hasResponsibleParty ? null : ROLE_COLORS.responsible_party };
    return null;
  };
  out = out.replace(PARA_RE, (paraXml) => {
    const text = readPara(paraXml).text;
    if (!text.trim()) return paraXml;
    const role = lineRole(text);
    if (role) {
      const color = colorFor(role);
      if (color) spots++;
      return paintRuns(shortenSignatureBlank(paraXml), color);
    }
    if (isInitials(text)) {
      spots++;
      return paintRuns(paraXml, ROLE_COLORS.resident);
    }
    const choice = openChoice(text);
    return choice ? paintRuns(paraXml, choice.color) : paraXml;
  });

  // 3. Any other old yellow or green highlight keeps its place and gets the matching soft color.
  out = out.replace(/<w:highlight w:val="(yellow|green)"\/>/g, (_m, c) =>
    `<w:shd w:val="clear" w:color="auto" w:fill="${c === "yellow" ? ROLE_COLORS.resident : ROLE_COLORS.administrator}"/>`);
  return { xml: out, spots };
}
