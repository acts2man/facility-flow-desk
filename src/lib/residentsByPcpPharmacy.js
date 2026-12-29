// ─────────────────────────────────────────────────────────────────────────────
// Residents by PCP and Pharmacy — the rules behind the Financial Reports report
// of the same name (Reports > Financial Reports > Resident Data).
//
// READ ONLY. It reads what is already on the resident row and shapes it for a
// screen and CSV / XLSX / PDF. It writes nothing and guesses nothing.
//
// PCP (resident.pcp_status + current_pcp_name + cheema_pcp):
//   cheema          -> "Cheema"
//   existing        -> the doctor / clinic typed on the row (grouped by a
//                      normalized name: case, spacing, "Dr." and a leading
//                      comma-space are ignored, so the same doctor typed two
//                      ways is one group)
//   medicare_no_pcp -> "Medicare - No PCP required" (never "missing"); an
//                      optional chosen doctor is shown beside it
//   override        -> "Bypass (no appointment)"
//   unknown         -> "Unknown - to investigate"
//   blank           -> "Not recorded"
// Older rows hold the Medicare note as status `existing` with the typed name
// "MEDICARE ELIGIBLE- NO PCP REQUIRED"; they are counted as Medicare here and
// flagged "(old entry)" so they can be fixed, nothing is rewritten.
// A row whose status is not `cheema` but whose cheema_pcp flag is true, or whose
// doctor name contains "cheema", is counted under Cheema and marked "(from
// flag/name)", because that is what the row says.
//
// Pharmacy: resident.pharmacy_id -> pharmacy.name, else the write-in
// resident.pharmacy_other_name ("Other: ..."), else "Not recorded". No other
// source (notes, scanned papers, medication lines) is read or guessed.
// ─────────────────────────────────────────────────────────────────────────────

import { homeName, statusLabel } from "@/lib/billingContactResidents";
import { PCP_STATUS_LABELS } from "@/lib/pcpStatus";

export const NOT_RECORDED = "Not recorded";
export const CHEEMA = "Cheema";
export const MEDICARE_GROUP = "Medicare - No PCP required";

const clean = (v) => String(v ?? "").trim();
const notDeleted = (row) => row?.is_soft_deleted !== true;

/** Doctor / clinic name used only to GROUP: case, spacing and "Dr." ignored. */
export function normalizeDoctorKey(name) {
  return clean(name)
    .toLowerCase()
    .replace(/^dr\.?\s+/, "")
    .replace(/\s+/g, " ")
    .replace(/[.,]+$/, "")
    .trim();
}

const isOldMedicareEntry = (name) => /medicare\s+eligible.*no\s+pcp\s+required/i.test(clean(name));

/**
 * @returns {{ group: string, kind: string, doctor: string, note: string }}
 *   kind: cheema | doctor | medicare | bypass | unknown | none
 */
export function classifyPcp(resident) {
  const status = clean(resident?.pcp_status);
  const doctor = clean(resident?.current_pcp_name).replace(/\s+/g, " ");
  const cheemaFlag = resident?.cheema_pcp === true || /cheema/i.test(doctor);

  if (status === "cheema") return { group: CHEEMA, kind: "cheema", doctor, note: "" };
  if (status === "medicare_no_pcp") {
    return { group: MEDICARE_GROUP, kind: "medicare", doctor, note: "" };
  }
  if (status === "existing" && isOldMedicareEntry(doctor)) {
    return { group: MEDICARE_GROUP, kind: "medicare", doctor: "", note: "old entry" };
  }
  if (status === "override") return { group: PCP_STATUS_LABELS.override, kind: "bypass", doctor, note: "" };
  if (cheemaFlag) {
    return { group: CHEEMA, kind: "cheema", doctor, note: "from flag/name" };
  }
  if (status === "unknown") return { group: PCP_STATUS_LABELS.unknown, kind: "unknown", doctor, note: "" };
  if (status === "existing" && doctor) {
    return { group: `Existing: ${doctor}`, kind: "doctor", doctor, note: "", key: normalizeDoctorKey(doctor) };
  }
  if (status === "existing") return { group: "Existing PCP (no name entered)", kind: "doctor", doctor: "", note: "no name" };
  return { group: NOT_RECORDED, kind: "none", doctor, note: "" };
}

/** Pharmacy label for one resident, from the pharmacy list. */
export function pharmacyLabel(resident, pharmacies = []) {
  const id = clean(resident?.pharmacy_id);
  if (id) {
    const p = (pharmacies || []).find((x) => x.id === id);
    return p?.name ? clean(p.name) : "(pharmacy removed)";
  }
  const other = clean(resident?.pharmacy_other_name);
  return other ? `Other: ${other}` : NOT_RECORDED;
}

export const PCP_FILTERS = [
  { value: "all", label: "All PCPs" },
  { value: "cheema", label: "Cheema" },
  { value: "doctor", label: "Existing PCP (a doctor or clinic)" },
  { value: "medicare", label: "Medicare - No PCP required" },
  { value: "bypass", label: "Bypass" },
  { value: "unknown", label: "Unknown" },
  { value: "none", label: "Not recorded" },
];

const byName = (a, b) =>
  a.lastName.localeCompare(b.lastName, "en", { sensitivity: "base" }) ||
  a.firstName.localeCompare(b.firstName, "en", { sensitivity: "base" });

/** One row per active resident (status filter optional), sorted Last, First. */
export function buildPcpPharmacyRows({
  residents = [], facilities = [], pharmacies = [],
  statusFilter = "active", pcpFilter = "all", pharmacyFilter = "all",
  scopedLLCCodes = null, facilityId = null, residentId = null, search = "",
} = {}) {
  const facilityById = new Map((facilities || []).map((f) => [f.id, f]));
  const q = clean(search).toLowerCase();
  const rows = [];
  for (const r of residents || []) {
    if (!notDeleted(r)) continue;
    if (statusFilter !== "all" && clean(r.status) !== statusFilter) continue;
    if (residentId && r.id !== residentId) continue;
    if (scopedLLCCodes && !scopedLLCCodes.has(clean(r.llc_id))) continue;
    if (facilityId && r.assigned_facility_id !== facilityId) continue;

    const pcp = classifyPcp(r);
    const pharmacy = pharmacyLabel(r, pharmacies);
    if (pcpFilter !== "all" && pcp.kind !== pcpFilter) continue;
    if (pharmacyFilter !== "all" && pharmacy !== pharmacyFilter) continue;

    const first = clean(r.first_name);
    const last = clean(r.last_name);
    const row = {
      residentId: r.id,
      firstName: first,
      lastName: last,
      name: last && first ? `${last}, ${first}` : last || first || "(no name)",
      home: homeName(facilityById.get(r.assigned_facility_id)),
      status: clean(r.status),
      statusLabel: statusLabel(r.status),
      pcpKind: pcp.kind,
      pcpGroup: pcp.group,
      pcpLabel: pcp.kind === "doctor" ? "Existing PCP" : pcp.group,
      pcpNote: pcp.note,
      doctor: pcp.doctor,
      doctorKey: pcp.key || "",
      pharmacy,
    };
    if (q && ![row.name, row.home, row.doctor, row.pharmacy, row.pcpGroup].join(" ").toLowerCase().includes(q)) continue;
    rows.push(row);
  }
  return rows.sort(byName);
}

/** { label, count }[] largest first, "Not recorded" last. Doctors merge by normalized key. */
export function summarize(rows, labelOf) {
  const m = new Map();
  for (const r of rows) {
    const { key, label } = labelOf(r);
    const cur = m.get(key) || { label, count: 0 };
    cur.count += 1;
    m.set(key, cur);
  }
  return [...m.values()].sort((a, b) => {
    const an = a.label === NOT_RECORDED ? 1 : 0;
    const bn = b.label === NOT_RECORDED ? 1 : 0;
    return an - bn || b.count - a.count || a.label.localeCompare(b.label);
  });
}

export function summarizePcp(rows) {
  return summarize(rows, (r) => r.pcpKind === "doctor" && r.doctorKey
    ? { key: `doctor:${r.doctorKey}`, label: `Existing: ${r.doctor}` }
    : { key: `g:${r.pcpGroup}`, label: r.pcpGroup });
}

export const summarizePharmacy = (rows) => summarize(rows, (r) => ({ key: r.pharmacy, label: r.pharmacy }));

export const EXPORT_HEADERS = ["resident", "home", "status", "pcp", "doctor_or_clinic", "note", "pharmacy"];

export function buildPcpPharmacyExport(rows = [], { filename = "residents_pcp_pharmacy", title = "Residents by PCP and Pharmacy" } = {}) {
  const body = rows.map((r) => [r.name, r.home, r.statusLabel, r.pcpLabel, r.doctor, r.pcpNote, r.pharmacy]);
  body.push([`Total — ${rows.length} resident${rows.length === 1 ? "" : "s"}`, "", "", "", "", "", ""]);
  return { filename, title, headers: EXPORT_HEADERS, rows: body };
}
