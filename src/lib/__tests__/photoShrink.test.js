// @vitest-environment jsdom
// photoShrink: the normal pass is unchanged; a photo still over the bucket's 1 MB gets a fallback ladder (smaller long edge, lower
// quality floor) before it is given up on; a photo that cannot get under 1 MB fails with a PhotoShrinkError the screen can act on
// (no "Retry" of the same file). Sizes here come from a SYNTHETIC size model (bytes = detail x pixels x f(quality)); the real byte
// numbers from a browser's JPEG encoder are measured separately (see the PR description).
import { describe, it, expect, vi } from "vitest";
import {
  TARGET_BYTES, MAX_LONG_EDGE, START_QUALITY, MIN_QUALITY, HARD_LIMIT_BYTES, FALLBACK_STAGES, SMALLEST_LONG_EDGE, LOWEST_QUALITY,
  CANT_DECODE_MESSAGE, TOO_BIG_MESSAGE, SHRINK_TOO_BIG, SHRINK_CANT_READ, PhotoShrinkError,
  planAttempts, shrinkToLimit, shrinkImage, encodeToTarget, nextQuality, computeTargetSize,
} from "@/lib/photoShrink";

// bytes of an encode: `detail` bytes per 1000 pixels at quality 0.85, scaled by quality (higher quality, bigger file).
const sizeModel = (detail) => (w, h, q) => Math.round((w * h / 1000) * detail * (q / 0.85) ** 2);
const synthetic = (detail) => {
  const calls = [];
  const encodeAt = async (w, h, q) => { const size = sizeModel(detail)(w, h, q); calls.push({ w, h, q, size }); return { size }; };
  return { encodeAt, calls };
};

describe("the constants the bucket depends on did not move", () => {
  it("1 MB hard limit, 200 KB target, 1600 px / 0.85 -> 0.50 for the normal pass", () => {
    expect(HARD_LIMIT_BYTES).toBe(1024 * 1024);
    expect(TARGET_BYTES).toBe(200 * 1024);
    expect(MAX_LONG_EDGE).toBe(1600);
    expect(START_QUALITY).toBe(0.85);
    expect(MIN_QUALITY).toBe(0.5);
  });
  it("the ladder's smallest rung is 700 px at quality 0.35, and every rung is smaller or lower than the one before", () => {
    expect(SMALLEST_LONG_EDGE).toBe(700);
    expect(LOWEST_QUALITY).toBe(0.35);
    const edges = FALLBACK_STAGES.map((s) => s.maxEdge);
    expect(edges).toEqual([1200, 900, 700]);
    for (const st of FALLBACK_STAGES) expect([...st.qualities].sort((a, b) => b - a)).toEqual(st.qualities);
  });
});

describe("planAttempts", () => {
  it("12 MP and 48 MP photos: six normal tries at 1600 px, then eleven fallback tries", () => {
    for (const [w, h] of [[4000, 3000], [8000, 6000], [3000, 4000]]) {
      const p = planAttempts(w, h);
      expect(p.primary.map((a) => a.quality)).toEqual([0.85, 0.77, 0.69, 0.61, 0.53, 0.5]);
      expect(Math.max(p.primary[0].width, p.primary[0].height)).toBe(1600);
      expect(p.fallback.length).toBe(11);
      const longEdges = [...new Set(p.fallback.map((a) => Math.max(a.width, a.height)))];
      expect(longEdges).toEqual([1200, 900, 700]);
      expect(p.fallback[p.fallback.length - 1]).toMatchObject({ quality: 0.35 });
    }
  });
  it("keeps the aspect ratio and never enlarges", () => {
    expect(computeTargetSize(4000, 3000, 1200)).toEqual({ width: 1200, height: 900 });
    expect(computeTargetSize(600, 400, 1200)).toEqual({ width: 600, height: 400 });
  });
  it("a picture already smaller than a rung is not drawn again at that size, only at lower qualities", () => {
    const p = planAttempts(600, 400);
    expect(p.primary.every((a) => a.width === 600 && a.height === 400)).toBe(true);
    expect(p.fallback).toEqual([{ width: 600, height: 400, quality: 0.4 }, { width: 600, height: 400, quality: 0.35 }]);
  });
  it("an unusable size gives null", () => {
    expect(planAttempts(0, 100)).toBeNull();
    expect(planAttempts("x", 100)).toBeNull();
  });
});

describe("shrinkToLimit with synthetic images", () => {
  it("(1) an ordinary photo stops at the first try that is under 200 KB: no fallback, same as before", async () => {
    const { encodeAt, calls } = synthetic(30); // 1600x1200 @0.85 = 1.92M px * 30/1000 = ~57 KB
    const r = await shrinkToLimit({ width: 4000, height: 3000, encodeAt });
    expect(r.fits).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0]).toMatchObject({ w: 1600, h: 1200, q: 0.85 });
    expect(r.blob.size).toBeLessThanOrEqual(TARGET_BYTES);
  });
  it("(2) a busier photo steps quality down at 1600 px and stops as soon as it is under 200 KB", async () => {
    const { encodeAt, calls } = synthetic(150); // 288 KB at 0.85 ... falls under 200 KB as quality drops
    const r = await shrinkToLimit({ width: 4000, height: 3000, encodeAt });
    expect(r.fits).toBe(true);
    expect(calls.every((c) => c.w === 1600)).toBe(true);
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.length).toBeLessThan(6);
    expect(r.blob.size).toBeLessThanOrEqual(TARGET_BYTES);
  });
  it("(3) over 200 KB at the old floor but under 1 MB: kept as it always was (0.50 at 1600 px), the ladder is NOT used", async () => {
    const { encodeAt, calls } = synthetic(900); // 0.50 -> 1.92M * 0.9 * 0.346 = ~600 KB
    const r = await shrinkToLimit({ width: 4000, height: 3000, encodeAt });
    expect(r.fits).toBe(true);
    expect(calls.length).toBe(6);
    expect(calls.every((c) => c.w === 1600)).toBe(true);
    expect(r.quality).toBe(0.5);
    expect(r.blob.size).toBeGreaterThan(TARGET_BYTES);
    expect(r.blob.size).toBeLessThanOrEqual(HARD_LIMIT_BYTES);
  });
  it("(4) over 1 MB at 1600 px / 0.50: the ladder tries 1200 px and uses the first result under 1 MB", async () => {
    const { encodeAt, calls } = synthetic(1700); // 1600 px @0.50 ~1.13 MB; 1200 px @0.80 ~ 1.07M px * 1.7 * 0.885 ~ 1.6 MB, @0.65 ~ 1.06 MB, @0.50 ~ 0.63 MB
    const r = await shrinkToLimit({ width: 4000, height: 3000, encodeAt });
    expect(r.fits).toBe(true);
    expect(Math.max(r.width, r.height)).toBe(1200);
    expect(r.quality).toBe(0.5);
    expect(r.blob.size).toBeLessThanOrEqual(HARD_LIMIT_BYTES);
    expect(calls.length).toBe(6 + 3);
  });
  it("(5) reaches the 900 px rung when 1200 px is not enough", async () => {
    const { encodeAt } = synthetic(4000);
    const r = await shrinkToLimit({ width: 4000, height: 3000, encodeAt });
    expect(r.fits).toBe(true);
    expect(Math.max(r.width, r.height)).toBe(900);
    expect(r.blob.size).toBeLessThanOrEqual(HARD_LIMIT_BYTES);
  });
  it("(6) reaches the very last rung (700 px, quality 0.35) and still uses it if it is the one that fits", async () => {
    const { encodeAt, calls } = synthetic(14000);
    const r = await shrinkToLimit({ width: 4000, height: 3000, encodeAt });
    expect(r.fits).toBe(true);
    expect(Math.max(r.width, r.height)).toBe(700);
    expect(r.quality).toBe(0.35);
    expect(calls.length).toBe(6 + 11);
    expect(r.blob.size).toBeLessThanOrEqual(HARD_LIMIT_BYTES);
  });
  it("(7) a photo that cannot get under 1 MB at any rung: fits is false, every try is listed, the smallest is returned", async () => {
    const { encodeAt, calls } = synthetic(100000); // absurdly detailed: even 700 px @0.35 is far over 1 MB
    const r = await shrinkToLimit({ width: 8000, height: 6000, encodeAt });
    expect(r.fits).toBe(false);
    expect(calls.length).toBe(6 + 11);
    expect(r.attempts.length).toBe(17);
    expect(r.blob.size).toBe(Math.min(...calls.map((c) => c.size)));
    expect(r.blob.size).toBeGreaterThan(HARD_LIMIT_BYTES);
    expect(Math.max(r.width, r.height)).toBe(700);
    expect(r.quality).toBe(0.35);
  });
  it("(8) an encoder that returns nothing for every try: no blob, fits false", async () => {
    const r = await shrinkToLimit({ width: 4000, height: 3000, encodeAt: async () => null });
    expect(r.blob).toBeNull();
    expect(r.fits).toBe(false);
  });
  it("(9) the hard limit is never loosened: a result of exactly 1 MB + 1 byte does not count as fitting", async () => {
    let n = 0;
    const encodeAt = async () => ({ size: HARD_LIMIT_BYTES + 1 + (n++ ? 0 : 0) });
    const r = await shrinkToLimit({ width: 4000, height: 3000, encodeAt });
    expect(r.fits).toBe(false);
    const ok = await shrinkToLimit({ width: 4000, height: 3000, encodeAt: async () => ({ size: HARD_LIMIT_BYTES }) });
    expect(ok.fits).toBe(true); // exactly 1 MB is allowed, as it always was
  });
  it("old helpers still behave (encodeToTarget / nextQuality)", async () => {
    expect(nextQuality(0.5)).toBeNull();
    expect(nextQuality(0.85)).toBe(0.77);
    const r = await encodeToTarget(async (q) => ({ size: q * 1000 * 1000 }), 400 * 1000);
    expect(r.fits).toBe(false);
    expect(r.quality).toBe(0.5);
  });
});

// ── the canvas part, with jsdom's canvas replaced by a model ───────────────────────────────────────────────────────────
function installFakeBrowser({ width, height, detail }) {
  const state = { drawn: [], closed: 0 };
  globalThis.createImageBitmap = async () => ({ width, height, close() { state.closed += 1; } });
  const proto = HTMLCanvasElement.prototype;
  proto.getContext = function getContext() { return { drawImage: (_s, _x, _y, w, h) => { state.drawn.push([w, h]); } }; };
  proto.toBlob = function toBlob(cb, type, q) {
    const size = sizeModel(detail)(this.width, this.height, q);
    cb(new Blob([new Uint8Array(size)], { type }));
  };
  return state;
}
const jpeg = () => new File([new Uint8Array(10)], "IMG_0001.jpg", { type: "image/jpeg" });

describe("shrinkImage (canvas replaced by the size model)", () => {
  it("an ordinary photo comes back as a small JPEG File and the decoded picture is released", async () => {
    const st = installFakeBrowser({ width: 4000, height: 3000, detail: 30 });
    const f = await shrinkImage(jpeg());
    expect(f.type).toBe("image/jpeg");
    expect(f.name).toBe("photo.jpg");
    expect(f.size).toBeLessThanOrEqual(TARGET_BYTES);
    expect(st.drawn).toEqual([[1600, 1200]]);
    expect(st.closed).toBe(1);
  });
  it("a very detailed photo is re-drawn at a smaller size and still uploads (a File under 1 MB)", async () => {
    const st = installFakeBrowser({ width: 4000, height: 3000, detail: 4000 });
    const f = await shrinkImage(jpeg());
    expect(f.size).toBeLessThanOrEqual(HARD_LIMIT_BYTES);
    expect(st.drawn.map(([w]) => w)).toEqual([1600, 1200, 900]); // drawn once per size, not once per quality
    expect(st.closed).toBe(1);
  });
  it("a photo that cannot get under 1 MB throws PhotoShrinkError(too big) with the plain message", async () => {
    const st = installFakeBrowser({ width: 8000, height: 6000, detail: 100000 });
    const err = await shrinkImage(jpeg()).catch((e) => e);
    expect(err).toBeInstanceOf(PhotoShrinkError);
    expect(err.code).toBe(SHRINK_TOO_BIG);
    expect(err.message).toBe(TOO_BIG_MESSAGE);
    expect(st.closed).toBe(1);
  });
  it("a file that is not a picture throws PhotoShrinkError(can't read)", async () => {
    const err = await shrinkImage(new File(["x"], "notes.txt", { type: "text/plain" })).catch((e) => e);
    expect(err).toBeInstanceOf(PhotoShrinkError);
    expect(err.code).toBe(SHRINK_CANT_READ);
    expect(err.message).toBe(CANT_DECODE_MESSAGE);
  });
  it("a picture the browser cannot decode throws PhotoShrinkError(can't read)", async () => {
    globalThis.createImageBitmap = async () => { throw new Error("nope"); };
    // the <img> fallback must fail too
    const RealImage = globalThis.Image;
    globalThis.Image = class { set src(_v) { setTimeout(() => this.onerror && this.onerror(), 0); } };
    URL.createObjectURL = URL.createObjectURL || (() => "blob:x");
    URL.revokeObjectURL = URL.revokeObjectURL || (() => {});
    const err = await shrinkImage(jpeg()).catch((e) => e);
    globalThis.Image = RealImage;
    expect(err).toBeInstanceOf(PhotoShrinkError);
    expect(err.code).toBe(SHRINK_CANT_READ);
  });
});

// ── the upload call tells the screen NOT to offer Retry ───────────────────────────────────────────────────────────────
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { storage: { from: () => ({ upload: vi.fn(async () => ({ error: null })) }) }, rpc: vi.fn() },
}));
describe("uploadWalkthroughPhoto", () => {
  it("a too-big photo comes back { ok:false, needsNewPhoto:true } with the plain message", async () => {
    installFakeBrowser({ width: 8000, height: 6000, detail: 100000 });
    const { uploadWalkthroughPhoto } = await import("@/lib/overseerPortalApi");
    const r = await uploadWalkthroughPhoto("wt-1", jpeg());
    expect(r).toEqual({ ok: false, error: TOO_BIG_MESSAGE, needsNewPhoto: true });
  });
  it("an ordinary photo uploads and has no needsNewPhoto", async () => {
    installFakeBrowser({ width: 4000, height: 3000, detail: 30 });
    const { uploadWalkthroughPhoto } = await import("@/lib/overseerPortalApi");
    const r = await uploadWalkthroughPhoto("wt-1", jpeg());
    expect(r.ok).toBe(true);
    expect(r.path).toMatch(/^wt-1\/.+\.jpg$/);
    expect(r.needsNewPhoto).toBeUndefined();
  });
});
