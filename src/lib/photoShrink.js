// Shrinks a photo in the browser before upload (target about 200 KB, long edge
// about 1600 px). Sizing logic is pure so it can be tested in node; only
// shrinkImage() touches the canvas.
export const TARGET_BYTES = 200 * 1024;
export const MAX_LONG_EDGE = 1600;
export const START_QUALITY = 0.85;
export const MIN_QUALITY = 0.5; // floor: keeps small printed text and thermometer digits readable
export const QUALITY_STEP = 0.08;
export const HARD_LIMIT_BYTES = 1024 * 1024; // the bucket refuses anything over 1 MB. NOT changed by the fallback ladder below.
export const CANT_DECODE_MESSAGE = "This photo could not be read. Please take it again or pick a different one.";
export const TOO_BIG_MESSAGE = "This photo is too large to send, even after shrinking it as far as we can. Please take a new photo (a little farther back, with less going on in the picture) or choose a different one.";
/** Error.code values of PhotoShrinkError. Either way the SAME file will fail again, so the screen asks for a different photo. */
export const SHRINK_TOO_BIG = "photo_too_big";
export const SHRINK_CANT_READ = "photo_unreadable";

/** A shrink failure that retrying the same file cannot fix. `code` is SHRINK_TOO_BIG or SHRINK_CANT_READ. */
export class PhotoShrinkError extends Error {
  constructor(message, code) { super(message); this.name = "PhotoShrinkError"; this.code = code; }
}

// The fallback ladder, used ONLY when the normal pass (1600 px, quality 0.85 down to 0.50) is still over HARD_LIMIT_BYTES.
// A photo that already fits is encoded exactly as before this ladder existed. Each rung re-draws from the ORIGINAL decoded
// picture (never from an already-shrunk copy), then steps quality down; the first result under HARD_LIMIT_BYTES wins.
//   1200 px: 0.80 0.65 0.50     900 px: 0.80 0.65 0.50 0.40     700 px: 0.65 0.50 0.40 0.35
// The last attempt is the smallest and the lowest: a 700 px long edge at JPEG quality 0.35.
export const FALLBACK_STAGES = [
  { maxEdge: 1200, qualities: [0.80, 0.65, 0.50] },
  { maxEdge: 900, qualities: [0.80, 0.65, 0.50, 0.40] },
  { maxEdge: 700, qualities: [0.65, 0.50, 0.40, 0.35] },
];
export const SMALLEST_LONG_EDGE = FALLBACK_STAGES[FALLBACK_STAGES.length - 1].maxEdge;
export const LOWEST_QUALITY = Math.min(...FALLBACK_STAGES.flatMap((st) => st.qualities));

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

/**
 * Every (size, quality) to try, in order, for a picture of this size. `primary` is the original pass (1600 px, 0.85 -> 0.50);
 * `fallback` is the ladder above. A fallback attempt is dropped when the same pixel size was already tried at that quality or lower
 * (a picture that is already small gets the lower qualities only, not a pointless re-draw). Returns null for an unusable size.
 */
export function planAttempts(width, height) {
  const first = computeTargetSize(width, height);
  if (!first) return null;
  const lowest = new Map(); // "WxH" -> lowest quality planned so far at that size
  const note = (sz, quality) => {
    const k = `${sz.width}x${sz.height}`;
    if (lowest.has(k) && quality >= lowest.get(k) - 1e-9) return false;
    lowest.set(k, quality);
    return true;
  };
  const primary = [];
  for (let q = START_QUALITY; q != null; q = nextQuality(q)) { note(first, q); primary.push({ ...first, quality: q }); }
  const fallback = [];
  for (const st of FALLBACK_STAGES) {
    const sz = computeTargetSize(width, height, st.maxEdge);
    for (const q of st.qualities) if (note(sz, q)) fallback.push({ ...sz, quality: q });
  }
  return { primary, fallback };
}

/**
 * The whole shrink decision, with no canvas: `encodeAt(width, height, quality)` returns a Blob-like with `.size` (or null).
 *  1. Normal pass: stop at the first result <= targetBytes (about 200 KB).
 *  2. Normal pass ended above the target but <= hardLimit: keep it (exactly what this file always did).
 *  3. Over hardLimit: walk the fallback ladder, stop at the first result <= hardLimit.
 *  4. Nothing fits: returns fits:false with the smallest result seen; the caller must ask for a different photo.
 * Returns { blob, width, height, quality, fits, attempts } where attempts lists every try as { width, height, quality, size }.
 */
export async function shrinkToLimit({ width, height, encodeAt, targetBytes = TARGET_BYTES, hardLimit = HARD_LIMIT_BYTES }) {
  const plan = planAttempts(width, height);
  if (!plan) return { blob: null, width: 0, height: 0, quality: 0, fits: false, attempts: [] };
  const attempts = [];
  let best = null;
  const run = async (a) => {
    const blob = await encodeAt(a.width, a.height, a.quality);
    attempts.push({ width: a.width, height: a.height, quality: a.quality, size: blob ? blob.size : null });
    if (blob && (!best || blob.size < best.blob.size)) best = { blob, width: a.width, height: a.height, quality: a.quality };
    return blob;
  };
  let last = null;
  for (const a of plan.primary) {
    last = await run(a);
    if (last && last.size <= targetBytes) return { blob: last, width: a.width, height: a.height, quality: a.quality, fits: true, attempts };
  }
  if (last && last.size <= hardLimit) {
    const a = plan.primary[plan.primary.length - 1];
    return { blob: last, width: a.width, height: a.height, quality: a.quality, fits: true, attempts };
  }
  for (const a of plan.fallback) {
    const blob = await run(a);
    if (blob && blob.size <= hardLimit) return { blob, width: a.width, height: a.height, quality: a.quality, fits: true, attempts };
  }
  return { ...(best || { blob: null, width: 0, height: 0, quality: 0 }), fits: false, attempts };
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

/** Shrinks to a JPEG File. Throws PhotoShrinkError(plain message, code) when it cannot: the same file will fail again. */
export async function shrinkImage(file) {
  if (!isImageFile(file)) throw new PhotoShrinkError(CANT_DECODE_MESSAGE, SHRINK_CANT_READ);
  let src;
  try { src = await decode(file); } catch { throw new PhotoShrinkError(CANT_DECODE_MESSAGE, SHRINK_CANT_READ); }
  try {
    const width = src.width || src.naturalWidth, height = src.height || src.naturalHeight;
    if (!computeTargetSize(width, height)) throw new PhotoShrinkError(CANT_DECODE_MESSAGE, SHRINK_CANT_READ);
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new PhotoShrinkError(CANT_DECODE_MESSAGE, SHRINK_CANT_READ);
    let drawn = "";
    const encodeAt = (w, h, q) => {
      if (drawn !== `${w}x${h}`) { // resizing a canvas clears it, so draw again from the original picture
        canvas.width = w; canvas.height = h;
        ctx.drawImage(src, 0, 0, w, h);
        drawn = `${w}x${h}`;
      }
      return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", q));
    };
    const r = await shrinkToLimit({ width, height, encodeAt });
    if (!r.blob) throw new PhotoShrinkError(CANT_DECODE_MESSAGE, SHRINK_CANT_READ);
    if (!r.fits || r.blob.size > HARD_LIMIT_BYTES) throw new PhotoShrinkError(TOO_BIG_MESSAGE, SHRINK_TOO_BIG);
    return new File([r.blob], "photo.jpg", { type: "image/jpeg" });
  } finally {
    if (src && src.close) src.close();
  }
}
