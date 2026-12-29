// Pharmacy tracking on the MAR tab (migration 20261209044500_resident_pharmacy.sql).
//
// A resident uses EITHER a pharmacy from the shared list (resident.pharmacy_id -> pharmacy.id) OR a write-in "Other"
// pharmacy (resident.pharmacy_other_name + four contact boxes, stored on the resident). The database refuses both at once
// (CHECK resident_pharmacy_other_only_without_pharmacy), so every payload built here sets the unused side to null.
//
// Pure rules only, no React and no network, so they are unit-tested and the two MAR tabs (desktop + phone) share them.

/** The dropdown value for "Other" and for "nothing chosen". Never a pharmacy id (a uuid), never a stored value. */
export const OTHER_CHOICE = "__other__";
export const NO_CHOICE = "";

/**
 * The Administrator Overseer may pick each resident's pharmacy for her own homes (owner decision 2026-12-29). This is the
 * pharmacy only: medications on her MAR tab stay view-only (src/lib/marPhase.js). The database enforces her homes
 * (overseer_set_resident_pharmacy, migration 20261229202300).
 */
export const OVERSEER_PHARMACY_PICK_ENABLED = true;

/** The four contact boxes. Same names on the pharmacy row and (prefixed) on the resident for "Other". */
export const CONTACT_FIELDS = ["address", "phone", "fax", "email"];

export const CONTACT_LABELS = { address: "Address", phone: "Phone", fax: "Fax", email: "Email" };

const trimOrNull = (v) => {
  const t = typeof v === "string" ? v.trim() : "";
  return t === "" ? null : t;
};

/** What the dropdown shows for this resident row. */
export function choiceForResident(resident) {
  if (!resident) return NO_CHOICE;
  if (resident.pharmacy_id) return resident.pharmacy_id;
  if (trimOrNull(resident.pharmacy_other_name)) return OTHER_CHOICE;
  return NO_CHOICE;
}

/** The write-in values on a resident row as editable text (never null, so the inputs stay controlled). */
export function otherDraftFromResident(resident) {
  const r = resident || {};
  return {
    name: r.pharmacy_other_name || "",
    address: r.pharmacy_other_address || "",
    phone: r.pharmacy_other_phone || "",
    fax: r.pharmacy_other_fax || "",
    email: r.pharmacy_other_email || "",
  };
}

/** A pharmacy row's contact values as editable text. Empty boxes are "" and still shown. */
export function contactDraftFromPharmacy(pharmacy) {
  const p = pharmacy || {};
  return {
    address: p.address || "",
    phone: p.phone || "",
    fax: p.fax || "",
    email: p.email || "",
  };
}

/** Light check only: something@something.tld. Empty is fine (every contact box is optional). */
export function isPlausibleEmail(value) {
  const t = (value || "").trim();
  return t === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t);
}

/**
 * Check what the person typed. Returns a plain-words message, or null when it can be saved.
 *   choice      the dropdown value
 *   otherDraft  { name, address, phone, fax, email } for "Other"
 */
export function validateChoice(choice, otherDraft) {
  if (choice === OTHER_CHOICE) {
    if (!trimOrNull(otherDraft?.name)) return "Type the pharmacy's name.";
    if (!isPlausibleEmail(otherDraft?.email)) return "That email address does not look right.";
  }
  return null;
}

/**
 * The resident columns to write for a dropdown choice. ALWAYS carries all six columns so a switch from "Other" to a
 * listed pharmacy (or back) clears the side that no longer applies, which is what the database CHECK demands.
 */
export function residentPayloadForChoice(choice, otherDraft) {
  const none = {
    pharmacy_id: null,
    pharmacy_other_name: null,
    pharmacy_other_address: null,
    pharmacy_other_phone: null,
    pharmacy_other_fax: null,
    pharmacy_other_email: null,
  };
  if (choice === NO_CHOICE || choice == null) return none;
  if (choice === OTHER_CHOICE) {
    const o = otherDraft || {};
    return {
      pharmacy_id: null,
      pharmacy_other_name: trimOrNull(o.name),
      pharmacy_other_address: trimOrNull(o.address),
      pharmacy_other_phone: trimOrNull(o.phone),
      pharmacy_other_fax: trimOrNull(o.fax),
      pharmacy_other_email: trimOrNull(o.email),
    };
  }
  return { ...none, pharmacy_id: choice };
}

/** The pharmacy-row columns to write when the shared contact boxes are saved. Blank saves as null. */
export function pharmacyContactPayload(draft) {
  const d = draft || {};
  return {
    address: trimOrNull(d.address),
    phone: trimOrNull(d.phone),
    fax: trimOrNull(d.fax),
    email: trimOrNull(d.email),
  };
}

/** True when the contact boxes differ from what the pharmacy row holds (ignoring surrounding spaces). */
export function contactDraftDiffers(draft, pharmacy) {
  const a = pharmacyContactPayload(draft);
  const b = pharmacyContactPayload(contactDraftFromPharmacy(pharmacy));
  return CONTACT_FIELDS.some((f) => a[f] !== b[f]);
}

/** True when the write-in values (name + four boxes) differ from what the resident row holds. */
export function otherDraftDiffers(draft, resident) {
  const a = residentPayloadForChoice(OTHER_CHOICE, draft);
  const b = residentPayloadForChoice(OTHER_CHOICE, otherDraftFromResident(resident));
  return Object.keys(a).some((k) => a[k] !== b[k]);
}

/**
 * The dropdown options: active pharmacies by sort_order then name. A pharmacy that has since been retired
 * (is_active = false) still appears while a resident is on it, so the resident's choice never silently disappears.
 */
export function pharmacyOptions(pharmacies, selectedId) {
  return (pharmacies || [])
    .filter((p) => p.is_active !== false || p.id === selectedId)
    .slice()
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || String(a.name).localeCompare(String(b.name)));
}

/**
 * What the Pharmacy card lets this person do.
 *   canManage            canManageSensitiveResidentData(real role): the same seats that edit medications today, and the seats
 *                        the database lets write the shared pharmacy list (public.can_manage_sensitive_resident_data()).
 *   isOverseer           the real functional role is home_overseer
 *   overseerEditEnabled  OVERSEER_PHARMACY_PICK_ENABLED: the overseer may pick her residents' pharmacy (owner decision
 *                        2026-12-29), while the rest of her MAR tab stays view-only (canOverseerEditMar() is still false)
 *
 *   canPick         may change which pharmacy THIS resident uses (and the write-in values)
 *   canEditContact  may edit the shared pharmacy row, which changes it for every resident on it
 *
 * An overseer may pick her residents' pharmacy (saved through overseer_set_resident_pharmacy(), her own homes only); she never
 * edits the shared list (the database would refuse it).
 */
export function pharmacyCardAccess({ canManage, isOverseer, overseerEditEnabled }) {
  const overseerMayPick = !!isOverseer && overseerEditEnabled === true;
  return {
    canPick: !!canManage || overseerMayPick,
    canEditContact: !!canManage,
    readOnly: !canManage && !overseerMayPick,
  };
}
