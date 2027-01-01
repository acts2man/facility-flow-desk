// Discharge files on a hold event. The first file lives in discharge_document_url (older screens read it); every file is
// listed in discharge_document_urls once there are several. Adding a file only appends: nothing is replaced or removed.

export function dischargeUrlsOf(event) {
  const list = Array.isArray(event?.discharge_document_urls) ? event.discharge_document_urls.filter(Boolean) : [];
  if (list.length) return list;
  return event?.discharge_document_url ? [event.discharge_document_url] : [];
}

// Existing files first, new ones after, no repeats.
export function appendDischargeUrls(event, newUrls) {
  const out = [...dischargeUrlsOf(event)];
  for (const u of newUrls || []) if (u && !out.includes(u)) out.push(u);
  return out;
}

// Uploads are stored as <resident id>/<Date.now()>-<name>, so the file name itself says when it was added.
export function addedAtFromUrl(url) {
  if (!url) return null;
  let last = String(url).split("?")[0].split("/").pop() || "";
  try { last = decodeURIComponent(last); } catch { /* keep raw */ }
  const m = /^(\d{12,14})-/.exec(last);
  if (!m) return null;
  const d = new Date(Number(m[1]));
  return Number.isNaN(d.getTime()) ? null : d;
}

// The update an "Add discharge document" press sends: only the list column, so the first file, the pending flag, the
// compliance alerts and the return notification are all left exactly as they were.
export function buildAddDischargeUpdate(event, newUrls) {
  return { discharge_document_urls: appendDischargeUrls(event, newUrls) };
}
