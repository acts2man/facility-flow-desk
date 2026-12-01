// Shrinks a photo in the browser before upload (target about 200 KB, long edge
// about 1600 px). Sizing logic is pure so it can be tested in node; only
// shrinkImage() touches the canvas.
export const TARGET_BYTES = 200 * 1024;
export const MAX_LONG_EDGE = 1600;
export const START_QUALITY = 0.85;
export const MIN_QUALITY = 0.5; // floor: keeps small printed text and thermometer digits readable
export const QUALITY_STEP = 0.08;
export const HARD_LIMIT_BYTES = 1024 * 1024; // the bucket refuses anything over 1 MB
export const CANT_DECODE_MESSAGE = "This photo could not be read. Please take it again or pick a different one.";
export const TOO_BIG_MESSAGE = "This photo is still too large. Please take it again a little farther back.";

/** Target width/height keeping aspect ratio; never enlarges. */
export function computeTargetSize(width, height, maxEdge = MAX_LONG_EDGE) {
  const w = Number(width), h = Number(height);
  if (!(w > 0) || !(h > 0)) return null;
  const long = Math.max(w, h);
  if (long <= maxEdge) return { width: Math.round(w), height: Math.round(h) };
  const scale = maxEdge / long;
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** Next lower quality, or null when already at the floor. */
export function nextQuality(q) {
  if (q <= MIN_QUALITY + 1e-9) return null;
  return Math.max(MIN_QUALITY, Math.round((q - QUALITY_STEP) * 100) / 100);
}

/**
 * Step quality down until the encoded size fits the target (or the floor is hit).
 * `encode(quality)` returns a Blob-like with `.size`. Returns { blob, quality, fits }.
 */
export async function encodeToTarget(encode, targetBytes = TARGET_BYTES) {
  let q = START_QUALITY;
  let blob = await encode(q);
  while (blob && blob.size > targetBytes) {
    const n = nextQuality(q);
    if (n == null) break;
    q = n;
    blob = await encode(q);
  }
  return { blob, quality: q, fits: !!blob && blob.size <= targetBytes };
}

export function isImageFile(file) {
  if (!file) return false;
  if (file.type && file.type.startsWith("image/")) return true;
  return /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name || "");
}

async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(file); } catch { /* fall through */ }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("decode")); };
    img.src = url;
  });
}

/** Shrinks to a JPEG File. Throws Error(plain message) when it cannot. */
export async function shrinkImage(file) {
  if (!isImageFile(file)) throw new Error(CANT_DECODE_MESSAGE);
  let src;
  try { src = await decode(file); } catch { throw new Error(CANT_DECODE_MESSAGE); }
  const size = computeTargetSize(src.width || src.naturalWidth, src.height || src.naturalHeight);
  if (!size) throw new Error(CANT_DECODE_MESSAGE);
  const canvas = document.createElement("canvas");
  canvas.width = size.width; canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(CANT_DECODE_MESSAGE);
  ctx.drawImage(src, 0, 0, size.width, size.height);
  if (src.close) src.close();
  const encode = (q) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", q));
  const { blob } = await encodeToTarget(encode);
  if (!blob) throw new Error(CANT_DECODE_MESSAGE);
  if (blob.size > HARD_LIMIT_BYTES) throw new Error(TOO_BIG_MESSAGE);
  return new File([blob], "photo.jpg", { type: "image/jpeg" });
}
