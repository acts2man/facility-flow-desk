// Make a screenshot fit the insurance-check-proofs bucket (PNG/JPEG/WebP,
// 5 MB) before upload. Browser only (canvas). A file that already fits and is
// an allowed type is returned unchanged; anything else is re-encoded as JPEG,
// scaled down step by step until it fits.
import { PROOF_TYPES, TARGET_PROOF_BYTES } from "@/lib/weeklyInsuranceCheck";

const QUALITIES = [0.9, 0.8, 0.7, 0.6];
const MAX_STEPS = 6;

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * @param {File} file
 * @returns {Promise<File>} a PNG/JPEG/WebP file of at most TARGET_PROOF_BYTES
 * @throws Error with a plain-language message when the image can't be read or shrunk
 */
export async function shrinkProofImage(file) {
  if (!file) throw new Error("No image selected.");
  if (!String(file.type || "").startsWith("image/")) {
    throw new Error("Only images can be attached (PNG, JPEG or WebP).");
  }
  if (PROOF_TYPES[file.type] && file.size <= TARGET_PROOF_BYTES) return file;

  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This image can't be read. Take a PNG or JPEG screenshot instead.");
  }
  let width = bitmap.width;
  let height = bitmap.height;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff"; // JPEG has no transparency
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    for (const q of QUALITIES) {
      const blob = await canvasToBlob(canvas, "image/jpeg", q);
      if (blob && blob.size <= TARGET_PROOF_BYTES) {
        bitmap.close?.();
        const base = String(file.name || "screenshot").replace(/\.[^.]+$/, "");
        return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
      }
    }
    width = Math.max(1, Math.round(width * 0.75));
    height = Math.max(1, Math.round(height * 0.75));
  }
  bitmap.close?.();
  throw new Error("This image is too big to attach. Take a smaller screenshot.");
}
