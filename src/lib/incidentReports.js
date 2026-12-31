// Rules for showing an incident report on a resident's record.
// A report names one main resident (client_profile_id) and may list others in involved_resident_ids.

/** Every resident id a report is about (main resident first), no blanks, no repeats. */
export function incidentResidentIds(inc) {
  const out = [];
  const add = (v) => { const s = v == null ? "" : String(v).trim(); if (s && !out.includes(s)) out.push(s); };
  add(inc?.client_profile_id);
  (Array.isArray(inc?.involved_resident_ids) ? inc.involved_resident_ids : []).forEach(add);
  return out;
}

/** True when the report is about this resident, as the main resident or as one of the others. */
export function incidentIsAbout(inc, residentId) {
  return !!residentId && incidentResidentIds(inc).includes(String(residentId));
}

/** Reports about this resident, newest first. */
export function incidentsForResident(list, residentId) {
  return (Array.isArray(list) ? list : [])
    .filter((i) => incidentIsAbout(i, residentId))
    .sort((a, b) => String(b?.reported_at || "").localeCompare(String(a?.reported_at || "")));
}

/** "First Last" for an id, or null when the resident is not in the lookup. */
export function residentNameFor(id, residents) {
  const r = (residents || []).find((x) => String(x.id) === String(id));
  return r ? `${r.first_name || ""} ${r.last_name || ""}`.trim() || null : null;
}

/** Names of the OTHER residents on a report (not the one whose record is open). */
export function otherResidentNames(inc, residentId, residents) {
  return incidentResidentIds(inc)
    .filter((id) => id !== String(residentId))
    .map((id) => residentNameFor(id, residents) || "Another resident");
}

export function scanFilesOf(inc) {
  return Array.isArray(inc?.scan_files) ? inc.scan_files.filter((f) => f && f.file_url) : [];
}
