// Facility "Compliance Docs": for each resident of one home, the latest LIC 602 / 603 / 625 record and whether it is
// expired, expiring within 30 days, current, or missing. Pure rules; the screen only draws them.
export const LIC_FORMS = [
  { key: "lic602", label: "LIC 602" },
  { key: "lic603", label: "LIC 603" },
  { key: "lic625", label: "LIC 625" },
];
// TB test: shown with the LIC forms, but most residents have none on file yet, so "none on file" is not counted or flagged for it.
export const TB_FORM = { key: "tb", label: "TB test", quietWhenMissing: true };
export const ALL_FORMS = [...LIC_FORMS, TB_FORM];
export const EXPIRING_DAYS = 30;

const dayNumber = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null;
};

/** Latest record by created_at (the section screens use the newest record the same way). */
export function latestRecord(records) {
  return [...(records || [])].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))[0] || null;
}

/** Latest TB test: newest test date, then entry time (same order as the TB Test card). */
export function latestTbRecord(records) {
  return [...(records || [])].sort((a, b) =>
    String(b.test_date || "").localeCompare(String(a.test_date || "")) ||
    String(b.created_at || "").localeCompare(String(a.created_at || "")))[0] || null;
}

/** today is a YYYY-MM-DD string (Pacific, from todayLA()). */
export function formState(record, today) {
  const exp = dayNumber(record?.expiration_date);
  if (!record || exp === null) return { state: "missing", days: null };
  const days = exp - dayNumber(today);
  if (days < 0) return { state: "expired", days };
  if (days <= EXPIRING_DAYS) return { state: "expiring", days };
  return { state: "current", days };
}

/**
 * residents: [{id, first_name, last_name}], records: { lic602: [...], lic603: [...], lic625: [...], tb: [...] } each with resident_id.
 * Returns one row per resident that has at least one expired or expiring form, expired first, plus counts.
 */
export function summarize(residents, records, today) {
  const byRes = (key) => {
    const m = new Map();
    for (const r of records?.[key] || []) {
      if (!m.has(r.resident_id)) m.set(r.resident_id, []);
      m.get(r.resident_id).push(r);
    }
    return m;
  };
  const maps = Object.fromEntries(ALL_FORMS.map((f) => [f.key, byRes(f.key)]));
  const rows = (residents || []).map((res) => {
    const forms = ALL_FORMS.map((f) => {
      const rec = (f.key === "tb" ? latestTbRecord : latestRecord)(maps[f.key].get(res.id));
      return { ...f, expiration_date: rec?.expiration_date || null, ...formState(rec, today) };
    });
    return { resident: res, forms };
  });
  const counts = { expired: 0, expiring: 0, missing: 0 };
  for (const r of rows) for (const f of r.forms) {
    if (f.state === "missing" && f.quietWhenMissing) continue;
    if (counts[f.state] !== undefined) counts[f.state] += 1;
  }
  const rank = (r) => (r.forms.some((f) => f.state === "expired") ? 0 : r.forms.some((f) => f.state === "expiring") ? 1 : 2);
  const flagged = rows.filter((r) => rank(r) < 2).sort((a, b) =>
    rank(a) - rank(b) || `${a.resident.last_name}${a.resident.first_name}`.localeCompare(`${b.resident.last_name}${b.resident.first_name}`));
  return { flagged, counts, total: rows.length };
}
