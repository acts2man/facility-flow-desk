// Proof-of-correction email to the licensing evaluator (owner rules 2026-12-29). Pure rules only: no network, so the
// tests can import them. Calls live in visitCorrectionEmailApi.js; the database decides everything that matters
// (who may, the sender, the exact text, the blockers): migration 20261230235500_visit_correction_email.sql.

/** "Sacramento Senior Care" in any spacing or punctuation. Twin of facility_visit_correction_has_ssc(). */
export function hasSacSeniorCare(text) {
  return /(sacramento|sac)[^a-z0-9]*senior[^a-z0-9]*care/i.test(String(text || ""));
}

export const EMAIL_RE = /^[^@\s<>,;"]+@[^@\s<>,;"]+\.[a-z]{2,}$/i;
export function looksLikeEmail(v) {
  const s = String(v || "").trim();
  return s.length > 0 && s.length <= 200 && EMAIL_RE.test(s);
}

/** The visit kinds that get citations a proof of correction answers. */
export function visitTakesCorrectionEmail(visit) {
  return !!visit && visit.visit_agency !== "ombudsman";
}

export const CORRECTION_STATUS_LABEL = {
  draft: "Not sent yet",
  sent: "Sent",
  reply_received: "Evaluator replied",
};

/** A storage path the email's attachment name reads cleanly from: the send function drops a leading "<digits>-". */
export function correctionFilePath(facilityId, fileName, now = Date.now()) {
  const clean = String(fileName || "file").normalize("NFKD").replace(/[^\w.\- ]+/g, "").replace(/\s+/g, "_").slice(-120) || "file";
  return `${facilityId}/licensing_visit/${now}-${clean}`;
}

/** The statement sentence for one person, from the database's template. */
export function statementSentence(template, name) {
  const n = String(name || "").replace(/\s+/g, " ").trim();
  return template && n ? template.replace("{name}", n) : "";
}

export function isImageFile(file) {
  return /^image\//.test(file?.type || "") || /\.(jpe?g|png|webp|heic)$/i.test(file?.name || "");
}
