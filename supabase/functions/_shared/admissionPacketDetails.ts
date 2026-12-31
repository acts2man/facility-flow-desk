/**
 * Admission packet: the responsible party, and the choices staff can tick before the forms are generated.
 *
 * Two sources, both optional:
 *   - the resident's own record (resident.responsible_party_*). Always used, so the responsible party prints even
 *     when the packet details step is skipped.
 *   - the packet details dialog (`packet_details` in the request): the responsible party as shown and edited there,
 *     plus the choices (room type, item 9 daily living, inventory, capacity...). Anything not answered stays blank
 *     on the form for the overseer to finish by hand.
 *
 * Works on the RENDERED word/document.xml, by the TEXT of each paragraph or table cell (same approach as
 * rateForm.ts), so no template file changes. A given answer whose spot cannot be found is reported back in
 * `missing`, and the screen tells the person to write it in by hand. Nothing is ever placed by guess.
 *
 * Pure: no Deno, no network. Tested from src/lib/__tests__/admissionPacketDetails.test.js.
 */
import { applyOps, fillOps, labelEnd, normalize, PARA_RE, readPara, tickFirstBoxOps, writePara, type Op } from "./rateForm.ts";

export type ResponsibleParty = { name: string; relationship: string; phone: string; email: string; address: string };

export type PacketDetails = {
  responsible_party?: Partial<ResponsibleParty> | null;
  room_type?: "single" | "double" | null;
  adl?: string[];
  adl_other?: string | null;
  other_meals?: string | null;
  bedside_care?: boolean;
  inventory?: "accept" | "decline" | null;
  capacity?: string | null;
  capacity_other?: string | null;
  notices_email?: string | null;
  notices_address?: string | null;
};

export const ADL_ITEMS = [
  { key: "dressing", label: "Dressing", on_form: "dressing" },
  { key: "eating", label: "Eating", on_form: "eating" },
  { key: "toileting", label: "Toileting", on_form: "toileting" },
  { key: "bathing", label: "Bathing", on_form: "bathing" },
  { key: "grooming", label: "Grooming", on_form: "grooming" },
  { key: "mobility", label: "Mobility tasks", on_form: "mobility tasks" },
  { key: "other", label: "Other personal care needs", on_form: "other personal care needs" },
] as const;

export const CAPACITY_OPTIONS = [
  { key: "power_of_attorney", label: "Power of Attorney" },
  { key: "conservator_person", label: "Conservator of Person" },
  { key: "conservator_estate", label: "Conservator of Estate" },
  { key: "authorized_representative", label: "Authorized Representative" },
  { key: "other", label: "Other" },
] as const;

const MAX_TEXT = 200;

function clean(v: unknown): string {
  return String(v ?? "").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Responsible party
// ---------------------------------------------------------------------------

const NOT_A_PERSON = /^(self|himself|herself|n\s*[/.]?\s*a\.?|none|no|no one|nobody|resident|the resident|same|same as resident|unknown|tbd|[-–—.]+)$/i;

/** A name typed in the CRM that really names somebody other than the resident; "" otherwise. */
export function responsibleName(raw: unknown, residentName: unknown): string {
  const n = clean(raw);
  if (!n || NOT_A_PERSON.test(n) || /^self\b/i.test(n) || /[@\d]/.test(n)) return "";
  if (normalize(n) === normalize(clean(residentName))) return "";
  return n;
}

function relationshipText(rel: unknown, other: unknown): string {
  const r = clean(rel);
  if (/^other$/i.test(r)) return clean(other);
  return r ? r.charAt(0).toUpperCase() + r.slice(1).replace(/_/g, " ") : "";
}

/** The responsible party on the resident's record, or null when there is none. The CRM keeps no address for them. */
export function responsiblePartyFromResident(resident: Record<string, unknown>, residentName: string): ResponsibleParty | null {
  const name = responsibleName(resident?.responsible_party_name, residentName);
  if (!name) return null;
  return {
    name,
    relationship: relationshipText(resident.responsible_party_relationship, resident.responsible_party_relationship_other),
    phone: clean(resident.responsible_party_phone),
    email: clean(resident.responsible_party_email),
    address: "",
  };
}

/** What the forms print: the dialog's version when the dialog was answered, else the resident's record. */
export function resolveResponsibleParty(
  details: PacketDetails | null | undefined,
  resident: Record<string, unknown>,
  residentName: string,
): ResponsibleParty | null {
  const d = details?.responsible_party;
  if (!d || typeof d !== "object") return responsiblePartyFromResident(resident, residentName);
  const name = responsibleName(d.name, residentName);
  if (!name) return null;
  return { name, relationship: clean(d.relationship), phone: clean(d.phone), email: clean(d.email), address: clean(d.address) };
}

// ---------------------------------------------------------------------------
// Validation (the dialog and the edge function run the same checks)
// ---------------------------------------------------------------------------

export function validatePacketDetails(d: PacketDetails | null | undefined): string[] {
  if (!d) return [];
  const errors: string[] = [];
  if (d.room_type && !["single", "double"].includes(d.room_type)) errors.push("Unknown room type.");
  if (d.inventory && !["accept", "decline"].includes(d.inventory)) errors.push("Unknown inventory choice.");
  const adl = d.adl || [];
  if (!Array.isArray(adl) || adl.some((a) => !ADL_ITEMS.some((i) => i.key === a))) errors.push("Unknown daily living item.");
  else {
    if (adl.includes("other") && !clean(d.adl_other)) errors.push("Type the other personal care needs.");
    if (!adl.includes("other") && clean(d.adl_other)) errors.push("Tick Other personal care needs to describe them.");
  }
  if (d.capacity && !CAPACITY_OPTIONS.some((c) => c.key === d.capacity)) errors.push("Unknown signing capacity.");
  if (d.capacity === "other" && !clean(d.capacity_other)) errors.push("Type the other signing capacity.");
  const rp = d.responsible_party || {};
  if (!clean(rp.name) && (clean(rp.relationship) || clean(rp.phone) || clean(rp.email) || clean(rp.address))) {
    errors.push("Enter the responsible party's name, or clear their other details.");
  }
  const texts = [d.adl_other, d.other_meals, d.capacity_other, d.notices_email, d.notices_address, rp.name, rp.relationship, rp.phone, rp.email, rp.address];
  if (texts.some((t) => clean(t).length > MAX_TEXT)) errors.push(`Keep each typed answer under ${MAX_TEXT} characters.`);
  return errors;
}

// ---------------------------------------------------------------------------
// Choices
// ---------------------------------------------------------------------------

const ADL_LABEL = "(9) Assistance with personal activities of daily living";

/** Puts an X on the short blank in front of each chosen item, and the typed needs on the long blank at the end. */
function adlOps(text: string, keys: string[], other: string): { ops: Op[]; missing: string[] } {
  const ops: Op[] = [];
  const missing: string[] = [];
  for (const item of ADL_ITEMS) {
    if (!keys.includes(item.key)) continue;
    const m = new RegExp(`_+(?=[\\s\\u00a0]*${item.on_form.replace(/ /g, "[\\s\\u00a0]+")})`, "i").exec(text);
    if (!m) { missing.push(`Item 9: ${item.label}`); continue; }
    // "____" becomes "_X__": the middle of the blank, so the line under it still shows.
    ops.push({ pos: m.index + Math.floor((m[0].length - 1) / 2), ch: "X" });
  }
  if (keys.includes("other") && other) {
    const at = /other[\s\u00a0]+personal[\s\u00a0]+care[\s\u00a0]+needs[\s\u00a0]*:?/i.exec(text);
    if (at) {
      const end = at.index + at[0].length;
      const fill = fillOps(text, end, other);
      // The long blank can sit in the next paragraph: then the words go right after the label.
      ops.push(...(fill || [{ pos: end - 1, ch: `${text[end - 1]} ${other}` }]));
    }
  }
  return { ops, missing };
}

type Spot = { key: string; label: string; kind: "tick" | "fill" | "adl"; value?: string; after?: RegExp; say: string };

function spotsFor(form: string, d: PacketDetails): Spot[] {
  const out: Spot[] = [];
  const tick = (key: string, label: string, say: string, after?: RegExp) => out.push({ key, label, kind: "tick", say, after });
  const fill = (key: string, label: string, value: unknown, say: string, after?: RegExp) => {
    const v = clean(value);
    if (v) out.push({ key, label, kind: "fill", value: v, say, after });
  };
  if (form === "lic_604") {
    if (d.room_type) tick("room_type", `${d.room_type} room`, "Room type");
    if (clean(d.other_meals)) {
      fill("other_meals", "Other meal services described as follows:", d.other_meals, "Other meal services");
      tick("other_meals_box", "Other meal services described as follows:", "Other meal services");
    }
    if ((d.adl || []).length) out.push({ key: "adl", label: ADL_LABEL, kind: "adl", say: "Item 9 daily living" });
    if (d.bedside_care) tick("bedside_care", "(17) Bedside care", "Item 17 bedside care");
    if (d.inventory) tick("inventory", d.inventory, "Personal items inventory", /theft and loss program/i);
  }
  if (form === "admissions_addendum") {
    if (d.room_type) tick("room_type", d.room_type === "single" ? "Single (private) room" : "Double (shared) room", "Room type");
    fill("notices_email", "Email for notices:", d.notices_email, "Email for notices");
    fill("notices_address", "Mailing address for notices:", d.notices_address, "Mailing address for notices");
  }
  if (["admissions_addendum", "fee_schedule", "house_rules"].includes(form) && d.capacity) {
    const c = CAPACITY_OPTIONS.find((o) => o.key === d.capacity);
    const gate = /^capacity \(check one\)/i;
    if (c?.key === "other") fill("capacity_other", "Other:", d.capacity_other, "Signing capacity", gate);
    if (c) tick("capacity", c.key === "other" ? "Other:" : c.label, "Signing capacity", gate);
  }
  return out;
}

export function patchChoicesXml(xml: string, form: string, d: PacketDetails | null | undefined): { xml: string; placed: string[]; missing: string[] } {
  const spots = d ? spotsFor(form, d).map((s) => ({ s, done: false, open: !s.after })) : [];
  if (!spots.length) return { xml, placed: [], missing: [] };
  const extraMissing: string[] = [];
  const out = xml.replace(PARA_RE, (paraXml) => {
    const p = readPara(paraXml);
    if (!p.text) return paraXml;
    const ops: Op[] = [];
    for (const e of spots) {
      if (!e.open && e.s.after!.test(p.text.trim())) e.open = true;
      if (e.done || !e.open) continue;
      // "(9)" and "(17)" may be typed in the paragraph or come from Word's own numbering.
      const end = Math.max(labelEnd(p.text, e.s.label), labelEnd(p.text, e.s.label.replace(/^\(\d+\) /, "")));
      if (end < 0) continue;
      let mine: Op[] | null;
      if (e.s.kind === "adl") {
        const r = adlOps(p.text, d!.adl || [], clean(d!.adl_other));
        mine = r.ops;
        extraMissing.push(...r.missing);
      } else {
        // "accept" must be the whole line, not the start of a sentence.
        if (e.s.key === "inventory" && p.text.slice(end).trim()) continue;
        mine = e.s.kind === "tick" ? tickFirstBoxOps(p.text) : fillOps(p.text, end, e.s.value!);
      }
      if (!mine) continue;
      ops.push(...mine);
      e.done = true;
    }
    if (!ops.length) return paraXml;
    applyOps(p, ops);
    return writePara(paraXml, p);
  });
  return {
    xml: out,
    placed: spots.filter((e) => e.done).map((e) => e.s.key),
    missing: [...new Set([...spots.filter((e) => !e.done).map((e) => e.s.say), ...extraMissing])],
  };
}

// ---------------------------------------------------------------------------
// Responsible party on the forms
// ---------------------------------------------------------------------------

export const ROW_RE = /<w:tr(?: [^>]*)?>(?:(?!<w:tr[ >])[\s\S])*?<\/w:tr>/g;
export const CELL_RE = /<w:tc(?: [^>]*)?>(?:(?!<w:tc[ >])[\s\S])*?<\/w:tc>/g;
const RPR_RE = /<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>/;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const textRun = (rPr: string, text: string) => `<w:r>${rPr}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
const plain = (rPr: string) => rPr.replace(/<w:(highlight|u)\b[^>]*\/>/g, "");
const underlined = (rPr: string) => (plain(rPr) || "<w:rPr></w:rPr>").replace("</w:rPr>", '<w:u w:val="single"/></w:rPr>');
const lastRunRPr = (p: string) => [...p.matchAll(/<w:r(?: [^>]*)?>(<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>)?/g)].pop()?.[1] || "";

/** Which LIC 604 section 2 value sits under this label cell. */
function section2Field(cellText: string): keyof ResponsibleParty | null {
  const t = normalize(cellText).trim().replace(/[–—]/g, "-");
  if (t === "responsible person") return "name";
  if (t === "relationship") return "relationship";
  if (/^responsible person\s*-\s*address/.test(t)) return "address";
  if (/^responsible person\s*-\s*email/.test(t)) return "email";
  return t === "telephone" ? "phone" : null;
}

const LIC604_RP_SIGNATURE = /^resident's responsible person or conservator\b.*:$/;

export function patchResponsiblePartyXml(xml: string, form: string, rp: ResponsibleParty | null): { xml: string; placed: string[]; missing: string[] } {
  if (!rp) return { xml, placed: [], missing: [] };
  const placed: string[] = [];
  let out = xml;

  if (form === "lic_604") {
    // Section 2: each value goes in the empty cell right below its label.
    let waiting: (keyof ResponsibleParty | null)[] | null = null;
    let valueRPr = "";
    out = out.replace(ROW_RE, (row) => {
      const cells = row.match(CELL_RE) || [];
      const texts = cells.map((c) => readPara(c).text.trim());
      if (waiting && waiting.length === cells.length) {
        const fields = waiting;
        waiting = null;
        let i = 0;
        return row.replace(CELL_RE, (cell) => {
          const field = fields[i];
          const empty = !texts[i++];
          const value = field ? rp[field] : "";
          if (!field || !value || !empty) return cell;
          const at = cell.indexOf("</w:p>");
          if (at < 0) {
            // An empty cell can hold a self-closed paragraph.
            if (!/<w:p(?: [^>]*)?\/>/.test(cell)) return cell;
            placed.push(field);
            return cell.replace(/<w:p(?: [^>]*)?\/>/, () => `<w:p>${textRun(valueRPr, value)}</w:p>`);
          }
          placed.push(field);
          return cell.slice(0, at) + textRun(valueRPr, value) + cell.slice(at);
        });
      }
      // Copy the look of the resident's own row (the values under NAME OF RESIDENT).
      if (!valueRPr && placed.length === 0 && /^name of resident$/i.test(texts[0] || "")) valueRPr = "next";
      else if (valueRPr === "next") valueRPr = plain((cells[0].match(/<w:r(?: [^>]*)?>[\s\S]*/)?.[0].match(RPR_RE) || [""])[0]);
      const fields = texts.map(section2Field);
      // A TELEPHONE label only counts next to a responsible person label (the home has one of its own).
      waiting = fields.some((f) => f && f !== "phone" && f !== "relationship") ? fields : null;
      return row;
    });
  }

  let sawNameLine = false;
  out = out.replace(PARA_RE, (paraXml) => {
    const p = readPara(paraXml);
    const t = normalize(p.text).trim();
    if (form === "lic_604" && LIC604_RP_SIGNATURE.test(t)) {
      placed.push("signature_name");
      return paraXml.replace(/<\/w:p>$/, textRun(plain(lastRunRPr(paraXml)), ` ${rp.name}`) + "</w:p>");
    }
    if (/^responsible party name:/.test(t)) {
      sawNameLine = true;
      if (!/_{3,}\s*$/.test(p.text)) return paraXml;
      placed.push("signature_name");
      const rPr = lastRunRPr(paraXml);
      const pPr = (paraXml.match(/^<w:p(?: [^>]*)?>(<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<\/w:pPr>)?/) || [])[1] || "";
      return `<w:p>${pPr}${textRun(plain(rPr), "Responsible Party Name: ")}${textRun(underlined(rPr), rp.name)}</w:p>`;
    }
    if (/^responsible party \(if any\):/.test(t)) {
      const ops = fillOps(p.text, p.text.indexOf(":") + 1, rp.name);
      if (!ops) return paraXml;
      applyOps(p, ops);
      return writePara(paraXml, p);
    }
    // The rate form has a signature line and no printed-name line: add one above it.
    if (/^responsible party signature\b/.test(t) && !sawNameLine) {
      placed.push("signature_name");
      sawNameLine = true;
      const rPr = lastRunRPr(paraXml);
      const pPr = (paraXml.match(/^<w:p(?: [^>]*)?>(<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<\/w:pPr>)?/) || [])[1] || "";
      return `<w:p>${pPr}${textRun(plain(rPr), "Responsible Party Name: ")}${textRun(underlined(rPr), rp.name)}</w:p>${paraXml}`;
    }
    return paraXml;
  });

  const missing: string[] = [];
  const need = (key: string, say: string) => { if (!placed.includes(key)) missing.push(say); };
  if (form === "lic_604") {
    need("name", "Responsible person's name");
    if (rp.relationship) need("relationship", "Responsible person's relationship");
    if (rp.phone) need("phone", "Responsible person's telephone");
    if (rp.email) need("email", "Responsible person's email");
    if (rp.address) need("address", "Responsible person's address");
  }
  need("signature_name", "Responsible party's name in the signature area");
  return { xml: out, placed, missing };
}
