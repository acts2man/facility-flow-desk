import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SIGN_TIMEOUT_MS, clearSignedUrlCache } from "@/lib/storageUrls";
import { fetchStoredFile } from "@/lib/storageFetch";

// fetchStoredFile under the same failures as the other shared helpers: a signing request that never answers falls back to
// the stored link, and so does a signed fetch that fails. Storage and fetch are mocked; nothing touches the network.
vi.mock("@/components/ui/use-toast", () => ({ toast: vi.fn() }));
const createSignedUrl = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { storage: { from: () => ({ createSignedUrl }) } } }));

const BASE = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public";
const SIGNED = `${BASE}/resident-documents/r1/1700-receipt.png`; // resident-documents is signed on read in this PR
const PUBLIC_BUCKET = `${BASE}/zz-test-bucket/a/b.png`;
const SIGNED_OK = "https://signed.example/r1/1700-receipt.png?token=t";
const ok = (tag) => ({ ok: true, status: 200, tag });
const notOk = (status) => ({ ok: false, status });

let fetchMock;
beforeEach(() => {
  vi.useFakeTimers();
  clearSignedUrlCache();
  createSignedUrl.mockReset();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchStoredFile", () => {
  it("resident-documents is signed on read in this PR (so these tests exercise the signing path)", async () => {
    const { SIGN_ON_READ_BUCKETS } = await import("@/lib/storageUrls");
    expect(SIGN_ON_READ_BUCKETS.has("resident-documents")).toBe(true);
  });

  it("happy path: fetches the signed link once", async () => {
    createSignedUrl.mockResolvedValue({ data: { signedUrl: SIGNED_OK }, error: null });
    fetchMock.mockResolvedValue(ok("signed"));
    const res = await fetchStoredFile(SIGNED);
    expect(res.tag).toBe("signed");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(SIGNED_OK, undefined);
  });

  it("a signing request that never answers: after the timeout the STORED link is fetched, once", async () => {
    createSignedUrl.mockImplementation(() => new Promise(() => {}));
    fetchMock.mockResolvedValue(ok("stored"));
    const pending = fetchStoredFile(SIGNED, { method: "GET" });
    await vi.advanceTimersByTimeAsync(SIGN_TIMEOUT_MS - 1);
    expect(fetchMock).not.toHaveBeenCalled(); // still waiting for the signature
    await vi.advanceTimersByTimeAsync(2);
    const res = await pending;
    expect(res.tag).toBe("stored");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(SIGNED, { method: "GET" });
  });

  it("a signing error: the stored link is fetched once (nothing to retry)", async () => {
    createSignedUrl.mockResolvedValue({ data: null, error: new Error("denied") });
    fetchMock.mockResolvedValue(ok("stored"));
    expect((await fetchStoredFile(SIGNED)).tag).toBe("stored");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(SIGNED, undefined);
  });

  it("the signed fetch comes back not ok: retried ONCE with the stored link", async () => {
    createSignedUrl.mockResolvedValue({ data: { signedUrl: SIGNED_OK }, error: null });
    fetchMock.mockResolvedValueOnce(notOk(403)).mockResolvedValueOnce(ok("stored"));
    expect((await fetchStoredFile(SIGNED)).tag).toBe("stored");
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([SIGNED_OK, SIGNED]);
  });

  it("the signed fetch throws: retried once with the stored link", async () => {
    createSignedUrl.mockResolvedValue({ data: { signedUrl: SIGNED_OK }, error: null });
    fetchMock.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(ok("stored"));
    expect((await fetchStoredFile(SIGNED)).tag).toBe("stored");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("both fail: the caller sees exactly what a plain fetch of the stored link shows (the not-ok response, or the error)", async () => {
    createSignedUrl.mockResolvedValue({ data: { signedUrl: SIGNED_OK }, error: null });
    fetchMock.mockResolvedValueOnce(notOk(403)).mockResolvedValueOnce(notOk(404));
    expect((await fetchStoredFile(SIGNED)).status).toBe(404);
    clearSignedUrlCache();
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(notOk(403)).mockRejectedValueOnce(new Error("offline"));
    await expect(fetchStoredFile(SIGNED)).rejects.toThrow("offline");
  });

  it("a bucket that is not signed is exactly one plain fetch, no signing, no timer", async () => {
    fetchMock.mockResolvedValue(ok("plain"));
    expect((await fetchStoredFile(PUBLIC_BUCKET)).tag).toBe("plain");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(createSignedUrl).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
