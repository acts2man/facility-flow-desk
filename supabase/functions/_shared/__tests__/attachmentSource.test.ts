import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { classifyAttachmentUrl, parseStorageObjectUrl } from "../attachmentSource";

const OWN = "https://ntkmjjfjlipdqxkykrtw.supabase.co";
const root = path.resolve(__dirname, "../../../..");

describe("classifyAttachmentUrl", () => {
  it("reads a file in this project's allowed buckets through Storage, whatever the url shape", () => {
    for (const shape of ["public", "sign", "authenticated"]) {
      expect(classifyAttachmentUrl(`${OWN}/storage/v1/object/${shape}/discharge-paperwork/1700-Form%20A.pdf?token=x`, OWN)).toEqual({
        kind: "storage",
        bucket: "discharge-paperwork",
        path: "1700-Form A.pdf",
      });
    }
    expect(classifyAttachmentUrl(`${OWN}/storage/v1/object/public/resident-documents/r1/a.pdf`, OWN)).toMatchObject({
      kind: "storage",
      bucket: "resident-documents",
    });
  });

  it("refuses a bucket outside the allow-list, even on this project", () => {
    for (const b of ["billing-documents", "invoices", "staff-sensitive-documents", "resident-sensitive-documents"]) {
      expect(classifyAttachmentUrl(`${OWN}/storage/v1/object/public/${b}/x.pdf`, OWN).kind).toBe("refused");
    }
  });

  it("refuses path tricks, non-storage urls, other hosts, and blanks", () => {
    for (const v of [
      `${OWN}/storage/v1/object/public/discharge-paperwork/../invoices/x.pdf`,
      "https://example.com/a.pdf",
      "http://169.254.169.254/latest/meta-data/",
      `${OWN}/rest/v1/resident`,
      "https://evil.example/storage/v1/object/public/discharge-paperwork/x.pdf",
      "javascript:alert(1)",
      "",
      "   ",
      null,
      undefined,
      42,
    ]) {
      expect(classifyAttachmentUrl(v, OWN).kind).toBe("refused");
    }
  });

  it("still lets the retired project's public files through by plain GET, on that exact host only", () => {
    const old = "https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/public/resident-documents/r/f.pdf";
    expect(classifyAttachmentUrl(old, OWN)).toEqual({ kind: "legacy", url: old });
    expect(classifyAttachmentUrl("https://qepeuszaemuuurlpnjfl.supabase.co.evil.example/storage/v1/object/public/x/y.pdf", OWN).kind).toBe("refused");
    expect(classifyAttachmentUrl("https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/sign/resident-documents/r/f.pdf?token=1", OWN).kind).toBe("refused");
  });

  it("parseStorageObjectUrl returns null for junk", () => {
    expect(parseStorageObjectUrl("not a url")).toBeNull();
    expect(parseStorageObjectUrl(`${OWN}/storage/v1/object/public/onlybucket`)).toBeNull();
  });
});

describe("send-mc-notification source", () => {
  const src = fs.readFileSync(path.join(root, "supabase/functions/send-mc-notification/index.ts"), "utf8");
  const code = src.replace(/\/\/.*$/gm, "");

  it("needs a signed-in user, refusing the anon and service keys, before reading the body", () => {
    expect(code).toMatch(/jwt === ANON \|\| jwt === SVC/);
    expect(code.indexOf("auth.getUser(")).toBeGreaterThan(-1);
    expect(code.indexOf("auth.getUser(")).toBeLessThan(code.indexOf("req.json()"));
  });

  it("reads the attachment through Storage or the classifier, never a bare fetch of the caller's url", () => {
    expect(code).toMatch(/classifyAttachmentUrl\(/);
    expect(code).toMatch(/storage\.from\(src\.bucket\)\.download\(/);
    expect(code).not.toMatch(/fetch\(attachment_url\)/);
  });

  it("keeps the sandbox switch as it was and is not declared in config.toml", () => {
    expect(code).toMatch(/\.eq\("key", "email_sandbox"\)/);
    expect(code).toMatch(/\(cfg\?\.value \?\? "on"\) !== "off"/);
    expect(fs.readFileSync(path.join(root, "supabase/config.toml"), "utf8")).not.toMatch(/send-mc-notification/);
  });
});
