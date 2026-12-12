/**
 * Maintenance proof photos: pure rules (no network, no React).
 * Server rules live in supabase/migrations/20261212120100_maintenance_proof_photos.sql; these only decide what the screen shows.
 */
export const MAX_PROOF_PHOTOS = 8;
export const MAX_PROOF_BYTES = 1024 * 1024; // the private bucket refuses anything over 1 MB
export const PROOF_NOT_ON = "Proof photos are not turned on yet.";

/** Images only. A phone's camera and its photo library both produce images; anything else is refused before upload. */
export function proofFileProblem(file) {
  if (!file) return "Choose a photo first.";
  const type = String(file.type || "");
  const looksImage = type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name || "");
  if (!looksImage) return "Only photos can be added here.";
  return null;
}

/** After shrinking, the file must fit the bucket's limit. */
export function proofSizeProblem(file) {
  if (file && file.size > MAX_PROOF_BYTES) return "That photo is still too big. Take it again a little farther back.";
  return null;
}

/** Which buttons the panel offers, from the server's answer. Never trusts the client: the server re-checks every action. */
export function proofActions(status, photoCount = 0) {
  const s = status && status.enabled && status.applies ? status : null;
  if (!s) return { show: false, upload: false, submit: false, review: false };
  const photos = Array.isArray(s.photos) ? s.photos.length : photoCount;
  return {
    show: true,
    upload: !!s.can_upload && photos < MAX_PROOF_PHOTOS,
    submit: !!s.can_submit,
    review: !!s.can_review,
  };
}

/** Plain-words state line for the panel header. */
export function proofStateText(status) {
  if (!status || !status.applies) return "";
  switch (status.status) {
    case "submitted": return "Submitted - waiting for a team lead to approve.";
    case "rework": return "Sent back. Add new photos and submit again.";
    case "approved": return "Approved.";
    default: return "Add a photo of the finished fix, then submit it for approval.";
  }
}

export function sendBackBlockedReason(note, busy) {
  if (busy) return "Saving...";
  if (String(note ?? "").trim().length < 3) return "Tell them what to fix first.";
  return null;
}
