// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  SIGN_TIMEOUT_MS,
  POPUP_BLOCKED_MESSAGE,
  clearSignedUrlCache,
  openStorageFile,
  resolveStorageUrl,
} from "@/lib/storageUrls";
import StorageLink from "@/components/ui/StorageLink";
import SignedImage from "@/components/ui/SignedImage";

// Hardening of the shared storage-link helpers: a timeout on the signing request that falls back to the stored link, the
// blank tab cannot reach back into the app, and a short message when the browser blocks the new tab. Storage, the login and
// the toast are mocked; nothing here touches the network.

const toast = vi.fn();
vi.mock("@/components/ui/use-toast", () => ({ toast: (...a) => toast(...a) }));
const auth = { current: { actualUser: { role: "user" }, actualFunctionalRole: "executive_director", actualAdditionalRoles: [] } };
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => auth.current }));
const createSignedUrl = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { storage: { from: () => ({ createSignedUrl }) } } }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const BASE = "https://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public";
// user-profile-photos is signed on read (batch 1) and open to every signed-in login: a stand-in for any signed bucket.
const SIGNED = `${BASE}/user-profile-photos/u1/profile-1.jpg`;
const PUBLIC_BUCKET = `${BASE}/zz-test-bucket/a/b.pdf`;
const SIGNED_OK = "https://signed.example/u1/profile-1.jpg?token=t";

let mounted = [];
async function mount(el) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(el);
  });
  mounted.push({ host, root });
  return host;
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

let tab;
let openSpy;
beforeEach(() => {
  vi.useFakeTimers();
  clearSignedUrlCache();
  createSignedUrl.mockReset();
  toast.mockReset();
  tab = { location: { href: "" }, close: vi.fn(), opener: { sentinel: true }, document: { title: "", body: { textContent: "" } } };
  openSpy = vi.spyOn(window, "open").mockImplementation(() => tab);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  for (const m of mounted) await act(async () => m.root.unmount());
  mounted = [];
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("resolveStorageUrl: a signing request that never answers falls back to the stored link", () => {
  it("the shipped timeout is 8 seconds", () => {
    expect(SIGN_TIMEOUT_MS).toBe(8000);
  });

  it("a hung signer gives back the STORED value after the timeout, logs a warning, and is not cached", async () => {
    const signer = vi.fn(() => new Promise(() => {})); // never settles
    const p = resolveStorageUrl(SIGNED, { signer });
    let settled = false;
    p.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(SIGN_TIMEOUT_MS - 1);
    expect(settled).toBe(false); // still waiting just before the limit
    await vi.advanceTimersByTimeAsync(2);
    expect(await p).toBe(SIGNED);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("timed out"));
    // not cached: the next call asks again, and now succeeds
    signer.mockResolvedValueOnce(SIGNED_OK);
    expect(await resolveStorageUrl(SIGNED, { signer })).toBe(SIGNED_OK);
    expect(signer).toHaveBeenCalledTimes(2);
  });

  it("a custom limit is honoured, and 0 turns the limit off", async () => {
    const hung = vi.fn(() => new Promise(() => {}));
    const p = resolveStorageUrl(SIGNED, { signer: hung, signTimeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(51);
    expect(await p).toBe(SIGNED);
    clearSignedUrlCache();
    const slow = vi.fn(() => new Promise((r) => setTimeout(() => r(SIGNED_OK), 20000)));
    const q = resolveStorageUrl(SIGNED, { signer: slow, signTimeoutMs: 0 });
    await vi.advanceTimersByTimeAsync(20001);
    expect(await q).toBe(SIGNED_OK);
  });

  it("callers waiting on the same link share ONE request and ONE timeout", async () => {
    const signer = vi.fn(() => new Promise(() => {}));
    const a = resolveStorageUrl(SIGNED, { signer });
    const b = resolveStorageUrl(SIGNED, { signer });
    await vi.advanceTimersByTimeAsync(SIGN_TIMEOUT_MS + 1);
    expect(await a).toBe(SIGNED);
    expect(await b).toBe(SIGNED);
    expect(signer).toHaveBeenCalledTimes(1);
  });

  it("a signer that answers late does not reach back and replace the fallback or poison the cache", async () => {
    let release;
    const signer = vi.fn(() => new Promise((r) => { release = () => r(SIGNED_OK); }));
    const p = resolveStorageUrl(SIGNED, { signer, signTimeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(101);
    expect(await p).toBe(SIGNED);
    release(); // the late answer arrives
    await flush();
    signer.mockResolvedValueOnce("https://signed.example/fresh");
    expect(await resolveStorageUrl(SIGNED, { signer })).toBe("https://signed.example/fresh");
  });

  it("a signer that throws at once, or rejects, or answers empty, also gives back the stored link", async () => {
    expect(await resolveStorageUrl(SIGNED, { signer: () => { throw new Error("sync"); } })).toBe(SIGNED);
    expect(await resolveStorageUrl(SIGNED, { signer: async () => { throw new Error("async"); } })).toBe(SIGNED);
    expect(await resolveStorageUrl(SIGNED, { signer: async () => "" })).toBe(SIGNED);
  });

  it("a bucket that is not signed is returned untouched, with no timer and no request", async () => {
    const signer = vi.fn();
    expect(await resolveStorageUrl(PUBLIC_BUCKET, { signer })).toBe(PUBLIC_BUCKET);
    expect(signer).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("openStorageFile", () => {
  it("cuts the opener link on the blank tab (the file's tab cannot reach back into the app) and says it is opening", async () => {
    createSignedUrl.mockResolvedValue({ data: { signedUrl: SIGNED_OK }, error: null });
    const result = await openStorageFile(SIGNED);
    expect(result).toBe("opened");
    expect(openSpy).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    expect(tab.document.title).toBe("Opening file…");
    expect(tab.document.body.textContent).toBe("Opening file…");
    expect(tab.location.href).toBe(SIGNED_OK);
  });

  it("a tab that refuses the opener write or the placeholder text is still navigated", async () => {
    createSignedUrl.mockResolvedValue({ data: { signedUrl: SIGNED_OK }, error: null });
    const locked = { location: { href: "" }, close: vi.fn() };
    Object.defineProperty(locked, "opener", { set() { throw new Error("no"); }, get() { return {}; } });
    openSpy.mockImplementation(() => locked);
    expect(await openStorageFile(SIGNED)).toBe("opened");
    expect(locked.location.href).toBe(SIGNED_OK);
  });

  it("POPUP BLOCKED: shows a short message, signs nothing, returns 'blocked'", async () => {
    openSpy.mockImplementation(() => null);
    const result = await openStorageFile(SIGNED);
    expect(result).toBe("blocked");
    expect(createSignedUrl).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toEqual(expect.objectContaining({ title: "Pop-up blocked", description: POPUP_BLOCKED_MESSAGE }));
    expect(POPUP_BLOCKED_MESSAGE.length).toBeLessThan(120);
  });

  it("a hung signing request: the tab lands on the ORIGINAL stored link after the timeout", async () => {
    createSignedUrl.mockImplementation(() => new Promise(() => {}));
    const pending = openStorageFile(SIGNED);
    await vi.advanceTimersByTimeAsync(SIGN_TIMEOUT_MS + 1);
    expect(await pending).toBe("opened");
    expect(tab.location.href).toBe(SIGNED);
    expect(tab.close).not.toHaveBeenCalled();
  });

  it("an error from signing also lands on the stored link", async () => {
    createSignedUrl.mockResolvedValue({ data: null, error: new Error("denied") });
    expect(await openStorageFile(SIGNED)).toBe("opened");
    expect(tab.location.href).toBe(SIGNED);
  });

  it("a bucket that is not signed is the plain old window.open with noopener, noreferrer; no placeholder tab", async () => {
    expect(await openStorageFile(PUBLIC_BUCKET)).toBe("opened");
    expect(openSpy).toHaveBeenCalledWith(PUBLIC_BUCKET, "_blank", "noopener,noreferrer");
    expect(createSignedUrl).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("a blank value does nothing", async () => {
    expect(await openStorageFile("")).toBe("none");
    expect(openSpy).not.toHaveBeenCalled();
  });
});

describe("<StorageLink> under the same failures", () => {
  const click = async (a) => {
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => { a.dispatchEvent(ev); await Promise.resolve(); });
    return ev;
  };

  it("pop-up blocked: the message appears, the app page is not navigated, nothing throws", async () => {
    openSpy.mockImplementation(() => null);
    const host = await mount(<StorageLink value={SIGNED}>Open</StorageLink>);
    const ev = await click(host.querySelector("a"));
    await flush();
    expect(ev.defaultPrevented).toBe(true); // we handled it: the page itself does not follow the dead href
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Pop-up blocked" }));
  });

  it("a hung signing request: after the timeout the tab is on the stored link", async () => {
    createSignedUrl.mockImplementation(() => new Promise(() => {}));
    const host = await mount(<StorageLink value={SIGNED}>Open</StorageLink>);
    await click(host.querySelector("a"));
    expect(tab.location.href).toBe(""); // still waiting, tab says "Opening file…"
    expect(tab.document.body.textContent).toBe("Opening file…");
    await advance(SIGN_TIMEOUT_MS + 1);
    expect(tab.location.href).toBe(SIGNED);
  });

  it("an unexpected error inside openStorageFile does not become an unhandled rejection", async () => {
    openSpy.mockImplementation(() => { throw new Error("boom"); });
    const host = await mount(<StorageLink value={SIGNED}>Open</StorageLink>);
    await click(host.querySelector("a"));
    await flush();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("could not open the file"), "boom");
  });
});

describe("<SignedImage>", () => {
  it("signs, then shows the signed link", async () => {
    createSignedUrl.mockResolvedValue({ data: { signedUrl: SIGNED_OK }, error: null });
    const host = await mount(<SignedImage src={SIGNED} alt="a" className="c" />);
    await flush();
    expect(host.querySelector("img")?.getAttribute("src")).toBe(SIGNED_OK);
  });

  it("a hung signing request: nothing until the timeout, then the STORED link", async () => {
    createSignedUrl.mockImplementation(() => new Promise(() => {}));
    const host = await mount(<SignedImage src={SIGNED} alt="a" />);
    expect(host.querySelector("img")).toBeNull();
    await advance(SIGN_TIMEOUT_MS + 1);
    expect(host.querySelector("img")?.getAttribute("src")).toBe(SIGNED);
  });

  it("a signed link the browser cannot load: falls back to the stored link ONCE, then stays put (no loop)", async () => {
    createSignedUrl.mockResolvedValue({ data: { signedUrl: SIGNED_OK }, error: null });
    const onError = vi.fn();
    const host = await mount(<SignedImage src={SIGNED} alt="a" onError={onError} />);
    await flush();
    const img = () => host.querySelector("img");
    expect(img().getAttribute("src")).toBe(SIGNED_OK);
    await act(async () => { img().dispatchEvent(new Event("error")); });
    expect(img().getAttribute("src")).toBe(SIGNED);
    await act(async () => { img().dispatchEvent(new Event("error")); });
    expect(img().getAttribute("src")).toBe(SIGNED); // the stored link is not retried or swapped again
    expect(onError).toHaveBeenCalledTimes(2); // the caller's own handler still runs
  });

  it("a bucket that is not signed renders the stored link at once, and a load error is left alone", async () => {
    const host = await mount(<SignedImage src={PUBLIC_BUCKET} alt="a" />);
    const img = host.querySelector("img");
    expect(img.getAttribute("src")).toBe(PUBLIC_BUCKET);
    await act(async () => { img.dispatchEvent(new Event("error")); });
    expect(host.querySelector("img").getAttribute("src")).toBe(PUBLIC_BUCKET);
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it("a blank value renders nothing", async () => {
    expect((await mount(<SignedImage src="" />)).innerHTML).toBe("");
  });
});
