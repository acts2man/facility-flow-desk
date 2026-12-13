import { describe, it, expect } from "vitest";
import { toAttachmentRefs, EMAIL_ATTACHMENT_BUCKET } from "@/lib/crmAttachmentRefs";
import { SUPABASE_URL } from "@/lib/supabaseConfig";

const own = (bucket, path, kind = "public") => `${SUPABASE_URL}/storage/v1/object/${kind}/${bucket}/${path}`;

describe("toAttachmentRefs: the composers send files, not links", () => {
  it("turns a stored public link, a signed link and a bare path into { bucket, path, name }", () => {
    const p = "attachments/1700000000-Plan%20A.pdf";
    const out = toAttachmentRefs([
      { name: "Plan A.pdf", url: own(EMAIL_ATTACHMENT_BUCKET, p) },
      { name: "Plan A.pdf", url: own(EMAIL_ATTACHMENT_BUCKET, p, "sign") + "?token=abc" },
      { name: "b.pdf", url: "attachments/1-b.pdf" },
    ]);
    expect(out.map((o) => o.bucket)).toEqual([EMAIL_ATTACHMENT_BUCKET, EMAIL_ATTACHMENT_BUCKET, EMAIL_ATTACHMENT_BUCKET]);
    expect(out[0].path).toBe("attachments/1700000000-Plan A.pdf");
    expect(out[1].path).toBe("attachments/1700000000-Plan A.pdf");
    expect(out[2]).toEqual({ bucket: EMAIL_ATTACHMENT_BUCKET, path: "attachments/1-b.pdf", name: "b.pdf" });
    expect(JSON.stringify(out)).not.toMatch(/token|https?:/);
  });
  it("an upload still in flight (no link) is skipped, as before", () => {
    expect(toAttachmentRefs([{ name: "x", url: null, uploading: true }])).toEqual([]);
    expect(toAttachmentRefs(undefined)).toEqual([]);
  });
  it("anything that is not one of our own communication attachments stops the send with a plain sentence", () => {
    for (const url of [
      "https://evil.example.org/storage/v1/object/public/communication-attachments/a.pdf",
      "https://example.org/some.pdf",
      own("resident-documents", "x/y.pdf"),
      "blob:https://app/1234",
    ]) {
      expect(() => toAttachmentRefs([{ name: "Doc.pdf", url }])).toThrow(/"Doc\.pdf" cannot be sent/);
    }
  });
});
