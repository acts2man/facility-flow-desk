// Cheema packets / Social Security Card scans: the file is locked in storage, in place
// (migration 20261216003000), and opens only through sensitive-doc-access after the PIN.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { SSN_DOC_TYPES, SSN_DOC_BUCKET, ssnDocObjectName } from "../../../supabase/functions/_shared/ssnDocs.ts";
import { SENSITIVE_DOC_TYPES } from "@/lib/sensitiveDocTypes";

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const MIG = read("supabase/migrations/20261216003000_ssn_documents_storage_lock.sql");
const EDGE = read("supabase/functions/sensitive-doc-access/index.ts");
const PROJECT = "https://abc.supabase.co";

describe("one list of SSN document types", () => {
  it("edge function, screen and SQL agree", () => {
    expect([...SSN_DOC_TYPES].sort()).toEqual([...SENSITIVE_DOC_TYPES].sort());
    const sql = MIG.match(/select array\[([^\]]+)\]::text\[\]/)[1].match(/'([a-z_]+)'/g).map((s) => s.slice(1, -1));
    expect(sql.sort()).toEqual([...SENSITIVE_DOC_TYPES].sort());
    expect(SSN_DOC_BUCKET).toBe("resident-documents");
  });
});

describe("ssnDocObjectName", () => {
  it("reads public, signed and authenticated links on this project", () => {
    expect(ssnDocObjectName(`${PROJECT}/storage/v1/object/public/resident-documents/r1/1-a.pdf`, PROJECT)).toBe("r1/1-a.pdf");
    expect(ssnDocObjectName(`${PROJECT}/storage/v1/object/sign/resident-documents/r1/a.pdf?token=x`, PROJECT)).toBe("r1/a.pdf");
    expect(ssnDocObjectName(`${PROJECT}/storage/v1/object/authenticated/resident-documents/r1/a%20b.pdf`, PROJECT)).toBe("r1/a b.pdf");
  });
  it("refuses another project, another bucket, junk and path tricks", () => {
    expect(ssnDocObjectName("https://other.supabase.co/storage/v1/object/public/resident-documents/r1/a.pdf", PROJECT)).toBeNull();
    expect(ssnDocObjectName(`${PROJECT}/storage/v1/object/public/care-home-files/r1/a.pdf`, PROJECT)).toBeNull();
    expect(ssnDocObjectName(`${PROJECT}/storage/v1/object/public/resident-documents/r1/../x.pdf`, PROJECT)).toBeNull();
    expect(ssnDocObjectName(`${PROJECT}/storage/v1/object/public/resident-documents/r1//x.pdf`, PROJECT)).toBeNull();
    expect(ssnDocObjectName("", PROJECT)).toBeNull();
    expect(ssnDocObjectName(null, PROJECT)).toBeNull();
    expect(ssnDocObjectName("not a url", PROJECT)).toBeNull();
  });
});

describe("the migration locks in place and loses nothing", () => {
  it("moves, copies and deletes no file or document row", () => {
    const code = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(code).not.toMatch(/delete\s+from/i);
    expect(code).not.toMatch(/update\s+storage\.objects/i);
    expect(code).not.toMatch(/update\s+public\.resident_document\b/i);
    expect(code).not.toMatch(/drop\s+(table|column)/i);
  });
  it("adds one restrictive storage policy, for signed-in logins, scoped to resident-documents", () => {
    expect(MIG).toMatch(/create policy resident_documents_ssn_object_lock on storage\.objects\s+as restrictive\s+for all\s+to authenticated/);
    expect(MIG).toMatch(/using \(bucket_id <> 'resident-documents' or not public\.is_locked_resident_object\(bucket_id, name\)\)/);
  });
  it("keeps the lock list closed to every browser and anon off the helper", () => {
    expect(MIG).toMatch(/revoke all on table public\.resident_locked_object from public, anon, authenticated;/);
    expect(MIG).toMatch(/grant execute on function public\.is_locked_resident_object\(text, text\) to authenticated, service_role;/);
    expect(MIG).not.toMatch(/to anon/);
  });
  it("refuses a direct retype or repoint of an SSN document", () => {
    expect(MIG).toMatch(/before update on public\.resident_document/);
    expect(MIG).toMatch(/new\.document_type is distinct from old\.document_type/);
  });
});

describe("sensitive-doc-access opens them view-only after the PIN", () => {
  it("checks the PIN against the document row before signing", () => {
    const branch = EDGE.slice(EDGE.indexOf("Cheema packet / Social Security Card: view only"));
    const pinAt = branch.indexOf("checkPin(body.pin");
    const signAt = branch.indexOf("createSignedUrl(objectName");
    expect(pinAt).toBeGreaterThan(0);
    expect(signAt).toBeGreaterThan(pinAt);
    expect(branch).toMatch(/if \(action !== "view"\) return fail\("not_supported"\)/);
  });
});
