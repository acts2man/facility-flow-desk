/**
 * Admission packet -> PandaDoc: put signing fields on the filled Word form.
 *
 * PandaDoc places a signature / date / initials field wherever the uploaded Word file has a text tag such as
 * {signature:resident___} (docs: "How to Add Field Tags to Documents"). This turns the signer spots found by
 * admissionSignerSpots.ts into those tags. Only roles that have a recipient get tags; a spot for a role nobody signs
 * for is left exactly as it is (still a blank line for ink). Role names have no underscores (PandaDoc rule).
 *
 * Pure: no Deno, no network. Tested from src/lib/__tests__/pandadocFieldTags.test.js.
 */
import { applyOps, PARA_RE, readPara, writePara, type Op } from "./rateForm.ts";
import { CELL_RE, ROW_RE } from "./admissionPacketDetails.ts";
import { cellRole, isDateCell, isInitials, lineRole, type SignerRole } from "./admissionSignerSpots.ts";

export const PANDADOC_ROLE: Record<SignerRole, string> = {
  resident: "resident",
  responsible_party: "responsibleparty",
  administrator: "administrator",
};

export type Assigned = Partial<Record<SignerRole, boolean>>;
export type TagReport = { role: SignerRole; kind: "signature" | "date" | "initials" }[];

/** How one spot is written into the Word file: (kind, role) -> tag text. PandaDoc by default; SignWell in signwellSend.ts. */
export type TagFormat = (kind: "signature" | "date" | "initials", role: SignerRole) => string;
export const pandadocFormat: TagFormat = (kind, role) => `{${kind}:${PANDADOC_ROLE[role]}___}`;

/** Put `t` where the paragraph has a blank line (first run of 3+ underscores at or after `from`), else after the text. */
function placeTag(paraXml: string, t: string, from = 0): string | null {
  const p = readPara(paraXml);
  if (!p.text.trim()) return null;
  const re = /_{3,}/g;
  re.lastIndex = from;
  const m = re.exec(p.text);
  const ops: Op[] = [];
  if (m) {
    ops.push({ pos: m.index, ch: t });
    for (let i = m.index + 1; i < m.index + m[0].length; i++) ops.push({ pos: i, ch: "" });
  } else {
    const last = p.text.length - 1;
    ops.push({ pos: last, ch: p.text[last] + " " + t });
  }
  applyOps(p, ops);
  return writePara(paraXml, p);
}

function inFirstTextPara(cellXml: string, t: string): { xml: string; ok: boolean } {
  let done = false;
  const xml = cellXml.replace(PARA_RE, (para) => {
    if (done) return para;
    const r = placeTag(para, t);
    if (!r) return para;
    done = true;
    return r;
  });
  return { xml, ok: done };
}

export function addSigningTags(xml: string, assigned: Assigned, tag: TagFormat = pandadocFormat): { xml: string; tags: TagReport } {
  const tags: TagReport = [];
  const has = (r: SignerRole) => !!assigned[r];

  // 1. LIC 604 signature table: the signature cell, and the date cell that follows it.
  let out = xml.replace(ROW_RE, (row) => {
    let prev: SignerRole | null = null;
    return row.replace(CELL_RE, (cell) => {
      const text = readPara(cell).text;
      const mine = cellRole(text);
      const role = mine || (prev && isDateCell(text) ? prev : null);
      const kind = mine ? "signature" : "date";
      prev = mine;
      if (!role || !has(role)) return cell;
      const r = inFirstTextPara(cell, tag(kind, role));
      if (r.ok) tags.push({ role, kind });
      return r.xml;
    });
  });

  // 2. Signature lines ("Resident Signature: ____  Date: ____") and initials lines.
  const initialsRole: SignerRole | null = has("resident") ? "resident" : has("responsible_party") ? "responsible_party" : null;
  out = out.replace(PARA_RE, (para) => {
    const text = readPara(para).text;
    const role = lineRole(text);
    if (role) {
      if (!has(role)) return para;
      let r = placeTag(para, tag("signature", role));
      if (!r) return para;
      tags.push({ role, kind: "signature" });
      const after = readPara(r).text.search(/date:/i);
      if (after >= 0) {
        const d = placeTag(r, tag("date", role), after);
        if (d) {
          r = d;
          tags.push({ role, kind: "date" });
        }
      }
      return r;
    }
    if (isInitials(text) && initialsRole) {
      const r = placeTag(para, tag("initials", initialsRole));
      if (r) tags.push({ role: initialsRole, kind: "initials" });
      return r || para;
    }
    return para;
  });
  return { xml: out, tags };
}
