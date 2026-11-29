import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  SIGN_ON_READ_BUCKETS,
  clearSignedUrlCache,
  needsSigning,
  parseStorageUrl,
  resolveStorageRef,
  resolveStorageUrl,
} from "@/lib/storageUrls";
import SignedImage from "@/components/ui/SignedImage";

const BASE = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object";
const PUB = `${BASE}/public/zz-test-bucket/abc/1700-My_File.pdf`;

beforeEach(() => clearSignedUrlCache());

describe("parseStorageUrl", () => {
  it("reads the public, sign and authenticated shapes", () => {
    expect(parseStorageUrl(PUB)).toEqual({ bucket: "zz-test-bucket", path: "abc/1700-My_File.pdf" });
    expect(parseStorageUrl(`${BASE}/sign/billing-documents/x/y.png?token=abc`)).toEqual({
      bucket: "billing-documents",
      path: "x/y.png",
    });
    expect(parseStorageUrl(`${BASE}/authenticated/care-home-files/a/b.pdf`)).toEqual({
      bucket: "care-home-files",
      path: "a/b.pdf",
    });
  });

  it("decodes percent-escapes in the path", () => {
    expect(parseStorageUrl(`${BASE}/public/zz-test-bucket/a%20b/c%2B1.pdf`).path).toBe("a b/c+1.pdf");
  });

  it("returns null for anything that is not a storage object url", () => {
    for (const v of [null, undefined, "", "   ", 42, "https://example.com/a.pdf", "blob:http://x/1", "data:image/png;base64,AA", "abc/def.pdf", `${BASE}/public/only-bucket`, `${BASE}/public/bucket/`]) {
      expect(parseStorageUrl(v)).toBeNull();
    }
  });
});

describe("resolveStorageRef", () => {
  it("uses the url's own bucket, and a given bucket only for a bare path", () => {
    expect(resolveStorageRef(PUB, "billing-documents").bucket).toBe("zz-test-bucket");
    expect(resolveStorageRef("/a/b.pdf", "billing-documents")).toEqual({ bucket: "billing-documents", path: "a/b.pdf" });
    expect(resolveStorageRef("a/b.pdf")).toBeNull();
    expect(resolveStorageRef("https://example.com/a.pdf", "billing-documents")).toBeNull();
    expect(resolveStorageRef("blob:abc", "billing-documents")).toBeNull();
  });
});

describe("urls from another project", () => {
  const OLD = "https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/public/zz-test-bucket/r/f.pdf";

  it("are not ours: no ref, no signing, returned unchanged even for a flipped bucket", async () => {
    expect(resolveStorageRef(OLD, "zz-test-bucket")).toBeNull();
    expect(needsSigning(OLD, { signBuckets: new Set(["zz-test-bucket"]) })).toBe(false);
    const signer = vi.fn();
    expect(await resolveStorageUrl(OLD, { signBuckets: new Set(["zz-test-bucket"]), signer })).toBe(OLD);
    expect(signer).not.toHaveBeenCalled();
  });
});

describe("buckets that are not flipped are left alone", () => {
  it("SIGN_ON_READ_BUCKETS includes the batch 1 buckets (later batches add their own; see storageLinkShared.test.jsx)", () => {
    for (const b of ["facility-images", "ivr-audio", "kb-images", "user-profile-photos"]) {
      expect(SIGN_ON_READ_BUCKETS.has(b)).toBe(true);
    }
  });

  it("returns every value unchanged and never calls the signer", async () => {
    const signer = vi.fn();
    for (const v of [PUB, `${BASE}/sign/zz-unflipped-bucket/x.png?token=t`, "https://example.com/x.pdf", "blob:abc", "", null, undefined]) {
      expect(await resolveStorageUrl(v, { bucket: "zz-unflipped-bucket", signer })).toBe(v ?? "");
    }
    expect(signer).not.toHaveBeenCalled();
    expect(needsSigning(PUB)).toBe(false);
  });
});

describe("once a bucket is flipped", () => {
  const flipped = new Set(["zz-test-bucket"]);

  it("signs legacy public urls and bare paths in that bucket only", async () => {
    const signer = vi.fn(async (b, p) => `https://signed/${b}/${p}?t=1`);
    expect(await resolveStorageUrl(PUB, { signBuckets: flipped, signer })).toBe(
      "https://signed/zz-test-bucket/abc/1700-My_File.pdf?t=1",
    );
    expect(await resolveStorageUrl("q/r.pdf", { bucket: "zz-test-bucket", signBuckets: flipped, signer })).toBe(
      "https://signed/zz-test-bucket/q/r.pdf?t=1",
    );
    const other = `${BASE}/public/zz-other-bucket/p/1.jpg`;
    expect(await resolveStorageUrl(other, { signBuckets: flipped, signer })).toBe(other);
    expect(signer).toHaveBeenCalledTimes(2);
  });

  it("re-signs an old signed url from its path (the expired token is ignored)", async () => {
    const signer = vi.fn(async () => "https://signed/new");
    const old = `${BASE}/sign/zz-test-bucket/a/b.pdf?token=expired`;
    expect(await resolveStorageUrl(old, { signBuckets: flipped, signer })).toBe("https://signed/new");
    expect(signer).toHaveBeenCalledWith("zz-test-bucket", "a/b.pdf", 3600);
  });

  it("caches, shares one in-flight request, and refreshes before expiry", async () => {
    let t = 1_000_000;
    const now = () => t;
    const signer = vi.fn(async () => `https://signed/${t}`);
    const o = { signBuckets: flipped, signer, now, expiresIn: 3600 };
    const [a, b] = await Promise.all([resolveStorageUrl(PUB, o), resolveStorageUrl(PUB, o)]);
    expect(a).toBe(b);
    expect(signer).toHaveBeenCalledTimes(1);
    await resolveStorageUrl(PUB, o);
    expect(signer).toHaveBeenCalledTimes(1); // cache hit
    t += 3600 * 1000 - 30 * 1000; // inside the 60s refresh margin
    await resolveStorageUrl(PUB, o);
    expect(signer).toHaveBeenCalledTimes(2);
  });

  it("falls back to the stored value if signing fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const signer = vi.fn(async () => {
      throw new Error("nope");
    });
    expect(await resolveStorageUrl(PUB, { signBuckets: flipped, signer })).toBe(PUB);
    warn.mockRestore();
  });
});

describe("<SignedImage />", () => {
  it("renders the stored url unchanged while the bucket is public", () => {
    const html = renderToStaticMarkup(<SignedImage src={PUB} alt="x" className="c" />);
    expect(html).toContain(`src="${PUB}"`);
    expect(html).toContain('alt="x"');
    expect(html).toContain('class="c"');
  });

  it("renders nothing for a blank value", () => {
    expect(renderToStaticMarkup(<SignedImage src="" />)).toBe("");
  });
});
