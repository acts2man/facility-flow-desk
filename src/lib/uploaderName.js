// Show a document's uploader as a person's NAME instead of their email.
//
// resident_document.uploaded_by is free text: most upload paths already store
// a name, but some (the sensitive-doc-access edge function, the Revised SBA
// dialog) store the uploader's email. The stored value is left alone (it is
// the traceable record, and the access logs keep the email); this only
// changes what the screen shows.
//
//   email that matches a user with a name -> "First Last"
//   anything else (a name, an unknown email, "staff") -> shown as stored

/** Map of lower-cased email -> "First Last", for users that have a name. */
export function uploaderNameMap(profiles = []) {
  const map = new Map();
  for (const p of profiles) {
    const email = String(p?.email ?? "").trim().toLowerCase();
    const name = `${p?.first_name ?? ""} ${p?.last_name ?? ""}`.trim();
    if (email && name) map.set(email, name);
  }
  return map;
}

/** What to show for a stored uploaded_by value. */
export function uploaderLabel(value, nameMap) {
  const v = String(value ?? "").trim();
  if (!v) return "";
  if (v.includes("@")) {
    const name = nameMap?.get(v.toLowerCase());
    if (name) return name;
  }
  return v;
}
