// Anthem Recuperative Care claim batches: builds and checks the 837P (005010X222A1) file for one batch.
// Pure functions only (no network): the data comes from public.recup_claim_batch_export(); see
// supabase/migrations/20261231181500_recup_claim_batches.sql. Nothing here sends anything anywhere.
//
// Questions still open for Anthem's EDI guide (the file is a TEST file until they are answered and the settings
// are filled in): the payer ID, the submitter / receiver IDs from Availity, the place of service code, and whether
// the subscriber address should be the member's home or the billing address (the Dec 23 call said the SERVICING
// address is our contracted billing address, so the billing address is used for both today).

// Twin of public.recup_claim_required_keys(); recupClaims.test.js checks they match.
export const REQUIRED_SETTINGS = [
  "submitter_name", "submitter_id", "receiver_name", "receiver_id", "payer_name", "payer_id",
  "billing_name", "billing_npi", "billing_tin", "billing_address1", "billing_city", "billing_state",
  "billing_zip", "contact_name", "contact_phone", "place_of_service", "procedure_code", "daily_rate",
  "billing_taxonomy", "claim_filing_code",
];

export const SETTING_LABELS = {
  enabled: "Claim batches turned on (true / false)",
  usage: "File type: T = test, P = production",
  submitter_name: "Submitter name (as registered in Availity)",
  submitter_id: "Submitter ID (Availity EDI sender ID)",
  receiver_name: "Receiver name",
  receiver_id: "Receiver ID (Availity)",
  payer_name: "Payer name",
  payer_id: "Anthem payer ID (from the EDI guide)",
  billing_name: "Billing provider legal name",
  billing_npi: "Billing provider NPI (10 digits)",
  billing_tin: "Billing provider tax ID (9 digits)",
  billing_address1: "Billing address (street)",
  billing_city: "Billing city",
  billing_state: "Billing state (2 letters)",
  billing_zip: "Billing ZIP+4 (9 digits)",
  contact_name: "Billing contact name",
  contact_phone: "Billing contact phone (10 digits)",
  place_of_service: "Place of service code",
  procedure_code: "Procedure code",
  procedure_modifier: "Procedure modifier",
  daily_rate: "Daily rate",
  billing_taxonomy: "Billing taxonomy code",
  claim_filing_code: "Claim filing indicator",
  timely_filing_days: "Timely filing limit (days)",
  bill_discharge_day: "Bill the discharge day (true / false)",
};

// 837P allows at most 50 service lines per claim and 12 diagnosis codes.
export const MAX_LINES_PER_CLAIM = 50;
export const MAX_DIAGNOSIS = 12;

/** Upper-case, drop the four delimiters and anything outside plain ASCII, squeeze spaces. */
export function clean(value, max = 60) {
  return String(value ?? "")
    .normalize("NFKD").replace(/[^\x20-\x7E]/g, "")
    .replace(/[*~:^|]/g, " ").replace(/\s+/g, " ").trim().toUpperCase().slice(0, max);
}

/** X12 decimal: no trailing zeros after the point. 213.37 -> "213.37", 1000 -> "1000", 426.7 -> "426.7". */
export function amount(n) {
  const s = (Math.round(Number(n) * 100) / 100).toFixed(2);
  return s.replace(/\.?0+$/, "");
}

const ymd = (d) => String(d).slice(0, 10).replace(/-/g, "");
const pad = (s, n) => String(s).padEnd(n, " ").slice(0, n);

/** Which settings are still blank. */
export function missingSettings(settings) {
  return REQUIRED_SETTINGS.filter((k) => !String(settings?.[k] ?? "").trim());
}

/** Split one member/authorization's days into claims of at most 50 lines. */
export function chunkLines(lines, size = MAX_LINES_PER_CLAIM) {
  const out = [];
  for (let i = 0; i < lines.length; i += size) out.push(lines.slice(i, i + size));
  return out;
}

/**
 * Build the 837P text for one exported batch.
 * @param {object} data  the recup_claim_batch_export() answer: { batch, settings, claims }
 * @param {Date} now     file date and time; defaults to the batch's file_created_at so a re-download is identical
 * @returns {{ text: string, usage: "T"|"P", claimCount: number, lineCount: number, total: number }}
 */
export function build837(data, when) {
  const s = data?.settings || {};
  const b = data?.batch || {};
  const now = when || (b.file_created_at ? new Date(b.file_created_at) : new Date());
  const missing = missingSettings(s);
  // A file is only ever production when every required setting is filled AND the batch was made as P.
  const usage = b.usage === "P" && missing.length === 0 ? "P" : "T";
  const ctrl = String(b.interchange_control || 0).padStart(9, "0");
  const gsCtrl = String(Number(b.interchange_control || 0));
  const d8 = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}${String(now.getUTCDate()).padStart(2, "0")}`;
  const hm = `${String(now.getUTCHours()).padStart(2, "0")}${String(now.getUTCMinutes()).padStart(2, "0")}`;
  const v = (k, max) => clean(s[k] || (usage === "T" ? `MISSING ${k}` : ""), max);
  const digits = (k) => String(s[k] || "").replace(/\D/g, "");

  const seg = [];
  const add = (...el) => seg.push(el.join("*").replace(/\*+$/, ""));

  // Transaction set (ST..SE); ISA/GS added after so SE counts only ST..SE.
  add("ST", "837", "0001", "005010X222A1");
  add("BHT", "0019", "00", clean(`RC${b.batch_no}`, 30), d8, hm, "CH");
  add("NM1", "41", "2", v("submitter_name", 60), "", "", "", "", "46", v("submitter_id", 80));
  add("PER", "IC", v("contact_name", 60), "TE", digits("contact_phone") || "0000000000");
  add("NM1", "40", "2", v("receiver_name", 60), "", "", "", "", "46", v("receiver_id", 80));
  let hl = 1;
  add("HL", String(hl), "", "20", "1");
  add("PRV", "BI", "PXC", v("billing_taxonomy", 50));
  add("NM1", "85", "2", v("billing_name", 60), "", "", "", "", "XX", digits("billing_npi") || "0000000000");
  add("N3", v("billing_address1", 55));
  add("N4", v("billing_city", 30), clean(s.billing_state, 2) || "CA", digits("billing_zip") || "000000000");
  add("REF", "EI", digits("billing_tin") || "000000000");

  let claimCount = 0;
  let lineCount = 0;
  let total = 0;
  const pos = clean(s.place_of_service, 2) || "99";
  const proc = ["HC", v("procedure_code", 48), clean(s.procedure_modifier, 2)].filter(Boolean).join(":");

  // One subscriber loop per member; one or more claims per authorization under it.
  const byMember = new Map();
  for (const c of data?.claims || []) {
    if (!byMember.has(c.track_id)) byMember.set(c.track_id, []);
    byMember.get(c.track_id).push(c);
  }
  for (const [trackId, claims] of byMember) {
    const m = claims[0];
    hl += 1;
    add("HL", String(hl), "1", "22", "0");
    add("SBR", "P", "18", "", "", "", "", "", "", clean(s.claim_filing_code, 2) || "MC");
    add("NM1", "IL", "1", clean(m.last_name, 60), clean(m.first_name, 35), "", "", "", "MI", clean(m.member_id, 80));
    add("N3", v("billing_address1", 55));
    add("N4", v("billing_city", 30), clean(s.billing_state, 2) || "CA", digits("billing_zip") || "000000000");
    const g = String(m.gender || "").toLowerCase();
    add("DMG", "D8", ymd(m.date_of_birth), g === "female" ? "F" : g === "male" ? "M" : "U");
    add("NM1", "PR", "2", v("payer_name", 60), "", "", "", "", "PI", v("payer_id", 80));
    for (const c of claims) {
      const parts = chunkLines([...(c.lines || [])].sort((a, z) => String(a.date).localeCompare(String(z.date))));
      parts.forEach((lines, i) => {
        claimCount += 1;
        const claimTotal = lines.reduce((t, l) => t + Math.round(Number(l.amount) * 100), 0) / 100;
        total += claimTotal;
        const pcn = clean(`R${b.batch_no}-${String(trackId).slice(0, 8)}-${claimCount}${parts.length > 1 ? `-${i + 1}` : ""}`, 38);
        add("CLM", pcn, amount(claimTotal), "", "", `${pos}:B:1`, "Y", "A", "Y", "Y");
        add("REF", "G1", clean(c.auth_number, 50));
        const dx = (c.diagnosis_codes || []).slice(0, MAX_DIAGNOSIS).map((x) => clean(x, 30).replace(/\./g, ""));
        add("HI", ...dx.map((x, j) => `${j === 0 ? "ABK" : "ABF"}:${x}`));
        lines.forEach((l, j) => {
          lineCount += 1;
          add("LX", String(j + 1));
          add("SV1", proc, amount(l.amount), "UN", String(l.units || 1), "", "", "1");
          add("DTP", "472", "D8", ymd(l.date));
        });
      });
    }
  }
  add("SE", String(seg.length + 1), "0001");

  const isa = [
    "ISA", "00", pad("", 10), "00", pad("", 10), "ZZ", pad(v("submitter_id", 15), 15), "ZZ",
    pad(v("receiver_id", 15), 15), d8.slice(2), hm, "^", "00501", ctrl, "0", usage, ":",
  ].join("*");
  const gs = ["GS", "HC", v("submitter_id", 15), v("receiver_id", 15), d8, hm, gsCtrl, "X", "005010X222A1"].join("*");
  const all = [isa, gs, ...seg, `GE*1*${gsCtrl}`, `IEA*1*${ctrl}`];
  return { text: all.join("~\n") + "~\n", usage, claimCount, lineCount, total: Math.round(total * 100) / 100 };
}

/**
 * Check a built 837P against the envelope and loop rules a clearinghouse checks first.
 * Returns a list of problems (empty = passed). It is a structural check, not Anthem's own edits.
 */
export function validate837(text) {
  const problems = [];
  const raw = String(text || "");
  if (!raw.startsWith("ISA")) return ["The file must start with ISA."];
  const isaEnd = raw.indexOf("~");
  if (isaEnd !== 105) problems.push(`The ISA segment must be 106 characters (is ${isaEnd + 1}).`);
  const segs = raw.split("~").map((x) => x.replace(/^\n/, "")).filter((x) => x.length > 0);
  const el = segs.map((x) => x.split("*"));
  const ids = el.map((e) => e[0]);
  const isa = el[0];
  if (isa.length !== 17) problems.push("ISA must have 16 elements.");
  if (!["T", "P"].includes(isa[15])) problems.push("ISA15 must be T or P.");
  if (ids[1] !== "GS") problems.push("GS must follow ISA.");
  if (ids[ids.length - 1] !== "IEA") problems.push("The file must end with IEA.");
  const iea = el[el.length - 1];
  if (iea[2] !== isa[13]) problems.push("IEA02 must equal ISA13.");
  const gs = el[1];
  const ge = el[el.length - 2];
  if (ge[0] !== "GE" || ge[2] !== gs[6]) problems.push("GE02 must equal GS06.");
  if (gs[8] !== "005010X222A1") problems.push("GS08 must be 005010X222A1.");
  const st = ids.indexOf("ST");
  const se = ids.indexOf("SE");
  if (st < 0 || se < 0) return [...problems, "ST/SE missing."];
  if (Number(el[se][1]) !== se - st + 1) problems.push(`SE01 must count ST..SE (${se - st + 1}), says ${el[se][1]}.`);
  if (el[se][2] !== el[st][2]) problems.push("SE02 must equal ST02.");
  if (el[st][3] !== "005010X222A1") problems.push("ST03 must be 005010X222A1.");
  for (let i = st; i <= se; i += 1) {
    if (/\*$/.test(segs[i])) problems.push(`Segment ${i + 1} (${ids[i]}) ends with an empty element.`);
    if (!/^[A-Z0-9]{2,3}$/.test(ids[i])) problems.push(`Segment ${i + 1} has a bad id.`);
  }
  // HL numbering and parents.
  let expected = 1;
  const hlLevel = {};
  let curClaim = null;
  let claims = 0;
  const closeClaim = () => {
    if (!curClaim) return;
    if (curClaim.lines === 0) problems.push(`Claim ${curClaim.id} has no service lines.`);
    if (curClaim.lines > MAX_LINES_PER_CLAIM) problems.push(`Claim ${curClaim.id} has more than 50 lines.`);
    if (Math.round(curClaim.sum * 100) !== Math.round(curClaim.total * 100)) {
      problems.push(`Claim ${curClaim.id}: CLM02 ${curClaim.total} does not equal its lines ${curClaim.sum}.`);
    }
    if (!curClaim.hi) problems.push(`Claim ${curClaim.id} has no diagnosis (HI).`);
    if (!curClaim.auth) problems.push(`Claim ${curClaim.id} has no authorization number (REF*G1).`);
  };
  for (let i = st; i <= se; i += 1) {
    const e = el[i];
    if (e[0] === "HL") {
      closeClaim(); curClaim = null;
      if (Number(e[1]) !== expected) problems.push(`HL ${e[1]} is out of order (expected ${expected}).`);
      hlLevel[e[1]] = e[3];
      if (e[3] === "22" && hlLevel[e[2]] !== "20") problems.push(`Subscriber HL ${e[1]} must sit under a billing provider HL.`);
      expected += 1;
    } else if (e[0] === "CLM") {
      closeClaim();
      claims += 1;
      curClaim = { id: e[1], total: Number(e[2]), sum: 0, lines: 0, hi: false, auth: false };
      if (!e[1] || e[1].length > 38) problems.push("CLM01 must be 1-38 characters.");
    } else if (e[0] === "HI" && curClaim) {
      curClaim.hi = e.length > 1;
      if (e.length - 1 > MAX_DIAGNOSIS) problems.push(`Claim ${curClaim.id} has more than 12 diagnosis codes.`);
      if (e[1] && !e[1].startsWith("ABK:")) problems.push(`Claim ${curClaim.id}: the first diagnosis must be ABK.`);
    } else if (e[0] === "REF" && e[1] === "G1" && curClaim) {
      curClaim.auth = Boolean(e[2]);
    } else if (e[0] === "SV1" && curClaim) {
      curClaim.lines += 1; curClaim.sum += Number(e[2]);
      if (!/^HC:[A-Z0-9]{5}/.test(e[1] || "")) problems.push(`Claim ${curClaim.id}: SV101 needs HC and a procedure code.`);
      if (e[3] !== "UN") problems.push(`Claim ${curClaim.id}: SV103 must be UN.`);
    } else if (e[0] === "DTP" && e[1] === "472") {
      if (!/^\d{8}$/.test(e[3] || "")) problems.push("DTP*472 needs a CCYYMMDD date.");
    } else if (e[0] === "DMG") {
      if (!/^\d{8}$/.test(e[2] || "")) problems.push("DMG02 needs a CCYYMMDD date of birth.");
    } else if (e[0] === "SBR") {
      if (!e[9]) problems.push("SBR09 (claim filing indicator) is missing.");
    } else if (e[0] === "N4") {
      if (!/^\d{9}$/.test(e[3] || "")) problems.push("N4 needs a 9-digit ZIP.");
    } else if (e[0] === "NM1" && e[1] === "IL") {
      if (!e[3] || !e[9]) problems.push("Every member needs a last name and a member ID.");
    }
  }
  closeClaim();
  if (claims === 0) problems.push("The file has no claims.");
  return problems;
}
