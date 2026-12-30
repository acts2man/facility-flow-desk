// Shared wording for the tax info link (electronic Form W-9).
//
// The certification is the paper Form W-9's Part II, word for word (Rev. March
// 2024), because the IRS requires an electronic W-9 to be signed under
// penalties of perjury using the paper form's language. The exact text the
// person saw is stored with each submission (tax_info_submission.cert_text),
// so changing it here never rewrites what someone already signed. Change
// CERT_VERSION whenever the text changes.

export const CERT_VERSION = "w9-2024-03";

export const CERT_TEXT = [
  "Under penalties of perjury, I certify that:",
  "1. The number shown on this form is my correct taxpayer identification number (or I am waiting for a number to be issued to me); and",
  "2. I am not subject to backup withholding because (a) I am exempt from backup withholding, or (b) I have not been notified by the Internal Revenue Service (IRS) that I am subject to backup withholding as a result of a failure to report all interest or dividends, or (c) the IRS has notified me that I am no longer subject to backup withholding; and",
  "3. I am a U.S. citizen or other U.S. person; and",
  "4. The FATCA code(s) entered on this form (if any) indicating that I am exempt from FATCA reporting is correct.",
  "Certification instructions. You must cross out item 2 above if you have been notified by the IRS that you are currently subject to backup withholding because you have failed to report all interest and dividends on your tax return.",
  "The Internal Revenue Service does not require your consent to any provision of this document other than the certifications required to avoid backup withholding.",
].join("\n");

export const CLASSIFICATIONS = [
  "individual", "c_corp", "s_corp", "partnership", "trust_estate", "llc_c", "llc_s", "llc_p", "other",
] as const;

export const W9_MAX_BYTES = 10 * 1024 * 1024;
export const W9_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/webp": "webp",
};

/** A link token is 48 lower-case hex characters (24 random bytes). */
export function isToken(t: unknown): t is string {
  return typeof t === "string" && /^[0-9a-f]{48}$/.test(t);
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
