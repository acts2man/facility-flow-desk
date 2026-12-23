// LIC 9020A "Register of Facility Residents" (RCFE): rules for the Roster generator.
// The register is rebuilt from the CRM each time (anyone who moves in or out changes it), so nothing here is stored.
// Columns follow the state form as described by CDSS: resident name, language read, room, physician, representative,
// and ambulatory status. Everything fills from the CRM (language and ambulatory from the resident's Language & Mobility card).

export const AMBULATORY_OPTIONS = [
  { value: "", label: "" },
  { value: "ambulatory", label: "Ambulatory" },
  { value: "non_ambulatory", label: "Non-ambulatory" },
  { value: "bedridden", label: "Bedridden" },
];

export const AMBULATORY_LABEL = Object.fromEntries(AMBULATORY_OPTIONS.map((o) => [o.value, o.label]));

const roomSort = (a, b) =>
  String(a.room || "").localeCompare(String(b.room || ""), undefined, { numeric: true }) ||
  a.name.localeCompare(b.name);

// residents: [{ id, first_name, middle_name, last_name, responsible_party_name, current_pcp_name, language_read, ambulatory_status }]
// placements: Map resident id -> room label (from Assignment -> Bed -> Room)
export function buildRosterRows(residents, placements) {
  return (residents || [])
    .map((r) => ({
      id: r.id,
      name: [r.last_name, [r.first_name, r.middle_name].filter(Boolean).join(" ")].filter(Boolean).join(", ") || "(unnamed)",
      room: placements?.get?.(r.id) || "",
      language: r.language_read || "",
      physician: r.current_pcp_name || "",
      representative: r.responsible_party_name || "",
      ambulatory: r.ambulatory_status || "",
    }))
    .sort(roomSort);
}

// The form is one table; this splits rows across pages so a long roster prints with its header on every page.
export function chunkRows(rows, perPage = 14) {
  const out = [];
  for (let i = 0; i < rows.length; i += perPage) out.push(rows.slice(i, i + perPage));
  return out.length ? out : [[]];
}
