// Tax info links (electronic W-9 for 1099 payees with no CRM login).
//
// Office calls are SECURITY DEFINER functions from migration
// 20261231124500_tax_info_request_links.sql; nothing reads or writes a table
// from the browser. The public page talks only to the tax-info-portal edge
// function. Pure rules live at the top so they can be tested without a client.

import { SUPABASE_FUNCTIONS_URL } from "@/lib/supabaseConfig";

export const TAX_INFO_PORTAL_URL = `${SUPABASE_FUNCTIONS_URL}/tax-info-portal`;

/** The token in /tax-info/<48 hex>, or null. */
export function taxInfoTokenFromPath(pathname) {
  const m = /^\/tax-info\/([0-9a-f]{48})\/?$/.exec(String(pathname || ""));
  return m ? m[1] : null;
}

/** What a row is still missing, in plain words, in the order the 1099 needs them. */
export function missingItems(row) {
  const out = [];
  if (!row?.has_tin) out.push("tax ID");
  if (!row?.has_legal_name) out.push("legal name");
  if (!row?.has_address) out.push("mailing address");
  if (!row?.has_w9) out.push("W-9");
  return out;
}

/** How the office can reach the person. */
export function reachLabel(row) {
  if (row?.has_login) return "Has a CRM login";
  if (row?.has_phone && row?.has_email) return "Phone and email on file";
  if (row?.has_phone) return "Phone on file";
  if (row?.has_email) return "Email on file";
  return "No phone or email: hand them a paper W-9";
}

export const TIN_TYPES = [
  { value: "ssn", label: "Social Security number (SSN)" },
  { value: "itin", label: "Individual taxpayer ID (ITIN)" },
  { value: "ein", label: "Employer ID number (EIN)" },
];

export const CLASSIFICATIONS = [
  { value: "individual", label: "Individual / sole proprietor or single-member LLC" },
  { value: "c_corp", label: "C corporation" },
  { value: "s_corp", label: "S corporation" },
  { value: "partnership", label: "Partnership" },
  { value: "trust_estate", label: "Trust / estate" },
  { value: "llc_c", label: "LLC taxed as a C corporation" },
  { value: "llc_s", label: "LLC taxed as an S corporation" },
  { value: "llc_p", label: "LLC taxed as a partnership" },
  { value: "other", label: "Other" },
];

export const PORTAL_ERROR_TEXT = {
  not_found: "This link is not valid. Ask the office for a new one.",
  link_not_open: "This link is no longer open. Ask the office for a new one.",
  link_closed: "This link was closed after too many wrong last names. Ask the office for a new one.",
  name_mismatch: "That last name does not match our records. Check the spelling and try again.",
  tin_type_required: "Pick the kind of tax ID.",
  tin_invalid: "The tax ID must be 9 digits.",
  ssn_invalid: "That is not a valid Social Security number. Check it and try again.",
  itin_invalid: "An ITIN starts with 9. Check it, or pick SSN or EIN.",
  legal_name_required: "Enter your name as shown on your income tax return.",
  address_required: "Enter your street, city and two-letter state.",
  zip_invalid: "Enter a 5-digit ZIP code (or ZIP+4).",
  signature_required: "Read the certification, check the box and type your name to sign.",
  signature_must_match_name: "Type your signature exactly as the name on line 1.",
  classification_required: "Pick your federal tax classification.",
  file_type: "The W-9 upload must be a PDF or a photo (JPG, PNG, HEIC, WebP).",
  file_too_big: "The W-9 upload must be 10 MB or smaller.",
  upload_failed: "The file could not be uploaded. Try again, or send the form without it.",
  server_error: "Something went wrong on our side. Nothing was saved. Try again in a few minutes.",
};

export function portalErrorText(code) {
  return PORTAL_ERROR_TEXT[code] || PORTAL_ERROR_TEXT.server_error;
}

/** Client-side checks, the same rules the database applies (it re-checks all of them). */
export function validateTin(type, raw) {
  const d = String(raw || "").replace(/\D/g, "");
  if (!["ssn", "itin", "ein"].includes(type)) return "tin_type_required";
  if (!/^\d{9}$/.test(d) || /^(\d)\1{8}$/.test(d) || d === "123456789" || d === "987654321") return "tin_invalid";
  if (type === "ssn" && (["000", "666"].includes(d.slice(0, 3)) || d[0] === "9" || d.slice(3, 5) === "00" || d.slice(5) === "0000")) return "ssn_invalid";
  if (type === "itin" && d[0] !== "9") return "itin_invalid";
  return null;
}

export function nameKey(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z]/g, "");
}

// ── Public page calls (no login) ───────────────────────────────────────────
export async function callTaxInfoPortal(action, payload, file) {
  let res;
  if (file) {
    const form = new FormData();
    form.append("action", action);
    for (const [k, v] of Object.entries(payload)) if (v != null) form.append(k, String(v));
    form.append("file", file);
    res = await fetch(TAX_INFO_PORTAL_URL, { method: "POST", body: form });
  } else {
    res = await fetch(TAX_INFO_PORTAL_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...payload }),
    });
  }
  return await res.json().catch(() => ({ ok: false, error: "server_error" }));
}
