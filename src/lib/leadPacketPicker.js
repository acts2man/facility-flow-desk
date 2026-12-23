// Pure rules for the Document Generators lead picker (src/components/documents/LeadPacketPicker.jsx).

const CLOSED = new Set(["placed", "closed_lost"]);

export function leadDisplayName(lead) {
  const name = [lead?.first_name, lead?.last_name].map((s) => String(s || "").trim()).filter(Boolean).join(" ");
  return name || "Unnamed lead";
}

/** Open leads only (not placed, not closed, not converted), matched on every typed word, sorted by last name. */
export function filterOpenLeads(leads, query) {
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  return (Array.isArray(leads) ? leads : [])
    .filter((l) => l && !l.converted_resident_id && !CLOSED.has(String(l.status || "")))
    .filter((l) => {
      const hay = `${l.first_name || ""} ${l.last_name || ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => String(a.last_name || "").localeCompare(String(b.last_name || ""))
      || String(a.first_name || "").localeCompare(String(b.first_name || "")));
}
