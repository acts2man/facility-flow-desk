// Pure rules for email attachments (no network). Values are made up.
import { describe, it, expect, vi } from "vitest";
import { parseAttachment, prepareAttachments, SIGNED_URL_SECONDS, MAX_ATTACHMENTS } from "../crmSendAttachments.ts";

const BASE = "https://proj.supabase.co";
const ref = (path = "attachments/1-a.pdf", name = "a.pdf", bucket = "communication-attachments") => ({ bucket, path, name });
const deps = (over: Record<string, unknown> = {}) => ({
  supabaseUrl: BASE, via: "signed_in_user",
  canRead: vi.fn(async () => true),
  sign: vi.fn(async (_b: string, p: string) => `https://signed.example/${p}?token=T`),
  ...over,
}) as any;

describe("parseAttachment", () => {
  it("accepts a ref and an own-project URL of every shape, and ignores a token in the query", () => {
    expect(parseAttachment(ref(), BASE)).toEqual({ ok: true, ref: { bucket: "communication-attachments", path: "attachments/1-a.pdf", filename: "a.pdf" } });
    for (const k of ["public", "sign", "authenticated"]) {
      const r = parseAttachment(`${BASE}/storage/v1/object/${k}/communication-attachments/attachments/1700-My%20File.pdf?token=zzz`, BASE) as any;
      expect(r.ok).toBe(true);
      expect(r.ref.path).toBe("attachments/1700-My File.pdf");
      expect(r.ref.filename).toBe("My File.pdf"); // the numeric prefix is dropped
    }
  });
  it("refuses a URL on another host, another project, http, or that is not Storage", () => {
    for (const u of [
      "https://evil.example.org/storage/v1/object/public/communication-attachments/a.pdf",
      "http://proj.supabase.co/storage/v1/object/public/communication-attachments/a.pdf",
      "https://other.supabase.co/storage/v1/object/public/communication-attachments/a.pdf",
      "https://proj.supabase.co.evil.org/storage/v1/object/public/communication-attachments/a.pdf",
      "https://proj.supabase.co/rest/v1/x", "https://example.org/a.pdf", "not a url", "",
    ]) expect((parseAttachment(u, BASE) as any).reason).toBe("not_our_storage");
  });
  it("refuses every bucket except the allow-listed one", () => {
    for (const b of ["resident-documents", "billing-documents", "care-home-files", "discharge-paperwork", "Communication-Attachments", ""]) {
      expect((parseAttachment(ref("a/b.pdf", "b.pdf", b), BASE) as any).reason).toBe("bucket_not_allowed");
    }
    expect((parseAttachment(`${BASE}/storage/v1/object/public/resident-documents/x/y.pdf`, BASE) as any).reason).toBe("bucket_not_allowed");
  });
  it("refuses unsafe paths and malformed input", () => {
    for (const path of ["../x.pdf", "a/../../b", "/abs.pdf", "a//b.pdf", "a/./b", "a\\b", "a?x=1", "a#b", "", "a\u0000b", "x".repeat(600)]) {
      expect((parseAttachment(ref(path), BASE) as any).reason).toBe("bad_path");
    }
    for (const bad of [null, undefined, 5, {}, { bucket: "communication-attachments" }, { path: "a/b" }]) {
      expect((parseAttachment(bad, BASE) as any).reason).toBe("bad_path");
    }
  });
  it("a display name cannot carry a path or control characters", () => {
    const r = parseAttachment(ref("a/1-x.pdf", "../../etc/pass\nwd"), BASE) as any;
    expect(r.ref.filename).not.toMatch(/[\\/\n]/);
  });
});

describe("prepareAttachments", () => {
  it("no attachments: nothing to do, no Storage call", async () => {
    const d = deps();
    expect(await prepareAttachments(undefined, undefined, d)).toEqual({ ok: true, items: [] });
    expect(await prepareAttachments([], [null, ""], d)).toEqual({ ok: true, items: [] });
    expect(d.canRead).not.toHaveBeenCalled();
  });
  it("checks the sender may read each file, then signs it for 10 minutes; Resend gets only the server's link", async () => {
    const d = deps();
    const r = await prepareAttachments([ref("attachments/1-a.pdf", "a.pdf"), ref("attachments/2-b.pdf", "b.pdf")], undefined, d) as any;
    expect(r.ok).toBe(true);
    expect(r.items).toEqual([
      { path: "https://signed.example/attachments/1-a.pdf?token=T", filename: "a.pdf" },
      { path: "https://signed.example/attachments/2-b.pdf?token=T", filename: "b.pdf" },
    ]);
    expect(d.canRead).toHaveBeenCalledTimes(2);
    expect(d.sign.mock.calls.every((c: any[]) => c[2] === SIGNED_URL_SECONDS && SIGNED_URL_SECONDS === 600)).toBe(true);
  });
  it("a legacy attachment_urls link is turned into a ref and re-checked; the caller's link is never forwarded", async () => {
    const d = deps();
    const url = `${BASE}/storage/v1/object/sign/communication-attachments/attachments/9-z.pdf?token=CALLER_TOKEN`;
    const r = await prepareAttachments(undefined, [url], d) as any;
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain("CALLER_TOKEN");
    expect(d.canRead).toHaveBeenCalledWith("communication-attachments", "attachments/9-z.pdf");
  });
  it("a file the sender may not read fails the WHOLE request and signs nothing for it", async () => {
    const d = deps({ canRead: vi.fn(async (_b: string, p: string) => !p.includes("secret")) });
    const r = await prepareAttachments([ref("attachments/1-ok.pdf", "ok.pdf"), ref("attachments/2-secret.pdf", "secret.pdf")], undefined, d) as any;
    expect(r.ok).toBe(false);
    expect(r.error).toBe("attachment_unavailable");
    expect(r.files).toEqual(["secret.pdf"]);
    expect(r.message).toMatch(/Nothing was emailed/);
    expect(d.sign.mock.calls.some((c: any[]) => String(c[1]).includes("secret"))).toBe(false);
  });
  it("a file that cannot be signed (missing, error, empty answer, thrown) fails the whole request", async () => {
    for (const sign of [async () => null, async () => "", async () => { throw new Error("boom"); }]) {
      const r = await prepareAttachments([ref()], undefined, deps({ sign })) as any;
      expect(r.ok).toBe(false);
      expect(r.error).toBe("attachment_unavailable");
    }
    const r = await prepareAttachments([ref()], undefined, deps({ canRead: async () => { throw new Error("net"); } })) as any;
    expect(r.ok).toBe(false);
  });
  it("one bad entry (other host, other bucket, bad path) fails the whole request before any Storage call", async () => {
    const d = deps();
    const r = await prepareAttachments([ref(), "https://evil.example.org/x.pdf"], undefined, d) as any;
    expect(r.ok).toBe(false);
    expect(r.error).toBe("attachment_invalid");
    expect(d.canRead).not.toHaveBeenCalled();
    expect(d.sign).not.toHaveBeenCalled();
  });
  it("only a signed-in person may attach files; a service key, the scheduler token or no one is refused", async () => {
    for (const via of ["service_key", "scheduler_token", null]) {
      const d = deps({ via });
      const r = await prepareAttachments([ref()], undefined, d) as any;
      expect(r.ok).toBe(false);
      expect(r.error).toBe("attachment_not_allowed");
      expect(d.canRead).not.toHaveBeenCalled();
    }
  });
  it("more than the limit is refused", async () => {
    const many = Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, i) => ref(`attachments/${i}-f.pdf`, "f.pdf"));
    expect(((await prepareAttachments(many, undefined, deps())) as any).error).toBe("attachment_invalid");
  });
  it("no message ever contains a link, token or path", async () => {
    const r = await prepareAttachments([ref("attachments/5-private.pdf", "private.pdf")], undefined, deps({ canRead: async () => false })) as any;
    expect(r.message).not.toMatch(/https?:|token|attachments\//);
  });
});
