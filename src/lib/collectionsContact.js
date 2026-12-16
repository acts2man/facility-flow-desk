// Log Contact: who to call for a collection case, and keeping what was typed.
//
// Decided in the 2026-12-16 collections meeting: the Log Contact form should
// open with the payer's contact already filled in, and the phone / email the
// collector types must be kept (log_collection_effort stores only the name, so
// the rest is written into the effort's notes).

const clean = (v) => {
  const s = String(v ?? "").trim();
  return s || "";
};

/**
 * Suggested contact for a case.
 * Order: the resident's billing profile for THIS payer (active first; its
 * billing contact, else the payer name / email on the profile), then the
 * resident's responsible party. Returns null when nothing is on file.
 *
 * @param {{ profiles?: object[], resident?: object, payerAliasId?: string }} input
 * @returns {{ name: string, phone: string, email: string, source: "billing_profile"|"responsible_party" } | null}
 */
export function suggestCaseContact({ profiles = [], resident = null, payerAliasId = null } = {}) {
  const live = (profiles || []).filter((p) => p && !p.is_soft_deleted
    && (!payerAliasId || p.payer_alias_id === payerAliasId));
  const ordered = [...live.filter((p) => p.status === "active"), ...live.filter((p) => p.status !== "active")];
  for (const p of ordered) {
    const name = clean(p.billing_contact_name) || clean(p.payer_name);
    const phone = clean(p.billing_contact_phone);
    const email = clean(p.billing_contact_email) || clean(p.payer_email);
    if (name || phone || email) return { name, phone, email, source: "billing_profile" };
  }
  if (resident) {
    const name = clean(resident.responsible_party_name);
    const phone = clean(resident.responsible_party_phone);
    const email = clean(resident.responsible_party_email);
    if (name || phone || email) return { name, phone, email, source: "responsible_party" };
  }
  return null;
}

/**
 * Fill only the contact boxes that are still empty.
 * @returns {object} a new form object
 */
export function applyContactSuggestion(form, suggestion) {
  if (!suggestion) return form;
  return {
    ...form,
    contact_name: clean(form.contact_name) ? form.contact_name : suggestion.name,
    contact_phone: clean(form.contact_phone) ? form.contact_phone : suggestion.phone,
    contact_email: clean(form.contact_email) ? form.contact_email : suggestion.email,
  };
}

/**
 * The notes saved on the effort: the collector's own words, then one line with
 * the relationship, phone and email they used (the effort has no columns for
 * those). Nothing is added unless a phone or email was used.
 */
export function notesWithContactDetails(notes, { relationship, phone, email } = {}) {
  const base = clean(notes);
  if (!clean(phone) && !clean(email)) return base;
  const parts = [clean(relationship), clean(phone), clean(email)].filter(Boolean);
  const line = `Contact: ${parts.join(" · ")}`;
  return base ? `${base}\n${line}` : line;
}
