// Certificate files for Administrator Certificates: the pure rules, and the data calls against a FAKE Supabase client
// that records every call. What this shows: what the browser asks for and in which order. What it cannot show: row
// security, the stamp trigger, the unique index, the bucket's own limits (the database part's proofs cover those), or
// a real upload to live storage.
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const fake = vi.hoisted(() => ({ log: [], current: null, failUpdate: null, failInsert: null, failUpload: null, failSign: null, zeroUpdate: false }));

vi.mock("@/lib/supabaseClient", () => {
  const table = (name) => {
    const q = { name, op: "select", payload: null, filters: [] };
    const done = (result) => { fake.log.push({ table: q.name, op: q.op, payload: q.payload, filters: q.filters }); return Promise.resolve(result); };
    const run = () => {
      if (q.name !== "admin_cert_file") return done({ data: [], error: null });
      if (q.op === "select") return done({ data: fake.current, error: null });
      if (q.op === "update") {
        if (fake.failUpdate) return done({ data: null, error: fake.failUpdate });
        return done({ data: fake.zeroUpdate ? [] : [{ id: fake.current?.id }], error: null });
      }
      if (q.op === "insert") {
        if (fake.failInsert) return done({ data: null, error: fake.failInsert });
        return done({ data: { id: "new-file", ...q.payload, is_current: true }, error: null });
      }
      return done({ data: null, error: null });
    };
    const api = {
      select: () => api,
      insert: (p) => { q.op = "insert"; q.payload = p; return api; },
      update: (p) => { q.op = "update"; q.payload = p; return api; },
      eq: (c, v) => { q.filters.push(["eq", c, v]); return api; },
      in: (c, v) => { q.filters.push(["in", c, v]); return api; },
      is: (c, v) => { q.filters.push(["is", c, v]); return api; },
      order: () => api, limit: () => api,
      maybeSingle: () => run(), single: () => run(),
      then: (res, rej) => run().then(res, rej),
    };
    return api;
  };
  return {
    supabase: {
      from: table,
      storage: {
        from: (bucket) => ({
          upload: async (p, file, opts) => { fake.log.push({ storage: "upload", bucket, path: p, opts }); return { data: fake.failUpload ? null : { path: p }, error: fake.failUpload }; },
          createSignedUrl: async (p, seconds) => { fake.log.push({ storage: "createSignedUrl", bucket, path: p, seconds }); return fake.failSign ? { data: null, error: fake.failSign } : { data: { signedUrl: `https://signed.example.test/${p}?token=fixture` }, error: null }; },
          getPublicUrl: (p) => { fake.log.push({ storage: "getPublicUrl", bucket, path: p }); return { data: { publicUrl: "never" } }; },
        }),
      },
    },
  };
});

import {
  ADMIN_CERT_FILES_BUCKET, MAX_CERT_FILE_BYTES, CERT_FILE_TYPES, CERT_FILE_SIGNED_URL_SECONDS,
  certFileType, validateCertFile, safeCertFileName, buildCertFilePath, formatFileSize, currentCertFile, sortCertFiles,
  certFileRecordFailureMessage,
} from "@/lib/adminCertFiles";
import {
  uploadCertificateObject, recordCertificateFile, getCertificateFileSignedUrl, openCertificateFile,
  listCertificateFiles, listCurrentCertificateFiles, updateCertificate, createCertificate,
} from "@/lib/adminCertificatesData";

const CERT = "11111111-2222-4333-8444-555555555555";
const file = (name, type, size) => ({ name, type, size });
const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");

beforeEach(() => { Object.assign(fake, { log: [], current: null, failUpdate: null, failInsert: null, failUpload: null, failSign: null, zeroUpdate: false }); });

describe("limits match the database part", () => {
  const migration = read("supabase/migrations/20261213063000_admin_certificate_files.sql");
  it("bucket name, 10 MB and the three types are the ones the migration sets", () => {
    expect(ADMIN_CERT_FILES_BUCKET).toBe("admin-certificate-files");
    expect(MAX_CERT_FILE_BYTES).toBe(10485760);
    expect(CERT_FILE_TYPES).toEqual(["application/pdf", "image/png", "image/jpeg"]);
    expect(migration).toContain("values ('admin-certificate-files', 'admin-certificate-files', false, 10485760, array['application/pdf', 'image/png', 'image/jpeg'])");
  });
  it("a signed link lasts 60 seconds", () => { expect(CERT_FILE_SIGNED_URL_SECONDS).toBe(60); });
});

describe("type and size are checked in the browser", () => {
  it("accepts PDF, PNG and JPEG", () => {
    expect(validateCertFile(file("a.pdf", "application/pdf", 1000))).toBeNull();
    expect(validateCertFile(file("a.png", "image/png", 1000))).toBeNull();
    expect(validateCertFile(file("a.jpg", "image/jpeg", 1000))).toBeNull();
  });
  it("refuses other types, even with an allowed extension", () => {
    expect(validateCertFile(file("a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 1000))).toMatch(/PDF, PNG or JPEG/);
    expect(validateCertFile(file("a.gif", "image/gif", 1000))).toMatch(/not allowed/);
    expect(validateCertFile(file("looks.pdf", "text/html", 1000))).toMatch(/not allowed/);
  });
  it("falls back to the extension only when the browser gives no type", () => {
    expect(certFileType(file("scan.JPEG", "", 5))).toBe("image/jpeg");
    expect(certFileType(file("scan.pdf", "", 5))).toBe("application/pdf");
    expect(certFileType(file("scan.heic", "", 5))).toBeNull();
    expect(certFileType(file("noextension", "", 5))).toBeNull();
  });
  it("exactly 10 MB passes; one byte more, an empty file and no file do not", () => {
    expect(validateCertFile(file("a.pdf", "application/pdf", MAX_CERT_FILE_BYTES))).toBeNull();
    expect(validateCertFile(file("a.pdf", "application/pdf", MAX_CERT_FILE_BYTES + 1))).toMatch(/limit is 10 MB/);
    expect(validateCertFile(file("a.pdf", "application/pdf", 0))).toMatch(/empty/);
    expect(validateCertFile(null)).toMatch(/Choose a file/);
  });
});

describe("storage path", () => {
  it("is <certificateId>/<timestamp>-<safe file name>", () => {
    expect(buildCertFilePath(CERT, "My Cert (2026).pdf", 1765600000000)).toBe(`${CERT}/1765600000000-My_Cert__2026_.pdf`);
  });
  it("passes the database's folder rule: longer than 37 characters and starts with the certificate id and a slash", () => {
    const p = buildCertFilePath(CERT, "a.pdf", 1);
    expect(p.length).toBeGreaterThan(37);
    expect(p.slice(0, 37)).toBe(`${CERT}/`);
  });
  it("keeps no slash, space or dot-dot from the file name, and keeps the extension of a very long name", () => {
    expect(safeCertFileName("../../etc/passwd")).not.toMatch(/\/|^\./);
    expect(safeCertFileName("a b\tc.png")).toBe("a_b_c.png");
    const long = safeCertFileName(`${"x".repeat(300)}.jpeg`);
    expect(long).toHaveLength(120);
    expect(long.endsWith(".jpeg")).toBe(true);
    expect(safeCertFileName("")).toBe("file");
  });
  it("refuses to build a path with no certificate", () => { expect(() => buildCertFilePath(null, "a.pdf")).toThrow(); });
});

describe("small helpers", () => {
  it("file sizes read in plain units", () => {
    expect(formatFileSize(512)).toBe("512 bytes");
    expect(formatFileSize(2048)).toBe("2 KB");
    expect(formatFileSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });
  it("current file first, then newest first", () => {
    const rows = [
      { id: "old", is_current: false, uploaded_at: "2026-01-01T00:00:00Z" },
      { id: "cur", is_current: true, uploaded_at: "2026-03-01T00:00:00Z" },
      { id: "mid", is_current: false, uploaded_at: "2026-02-01T00:00:00Z" },
    ];
    expect(sortCertFiles(rows).map((r) => r.id)).toEqual(["cur", "mid", "old"]);
    expect(currentCertFile(rows).id).toBe("cur");
    expect(currentCertFile([])).toBeNull();
  });
});

describe("upload: the bytes", () => {
  it("goes to the private bucket, never overwrites, with the checked type", async () => {
    const pending = await uploadCertificateObject(CERT, file("Cert One.pdf", "application/pdf", 2000));
    const up = fake.log.find((l) => l.storage === "upload");
    expect(up.bucket).toBe("admin-certificate-files");
    expect(up.opts).toEqual({ upsert: false, contentType: "application/pdf" });
    expect(up.path).toMatch(new RegExp(`^${CERT}/\\d{13}-Cert_One\\.pdf$`));
    expect(pending).toEqual({ certificateId: CERT, storagePath: up.path, fileName: "Cert One.pdf", mimeType: "application/pdf", sizeBytes: 2000, kind: "certificate", note: null });
  });
  it("a wrong type or an oversize file never reaches storage", async () => {
    await expect(uploadCertificateObject(CERT, file("a.gif", "image/gif", 10))).rejects.toThrow(/not allowed/);
    await expect(uploadCertificateObject(CERT, file("a.pdf", "application/pdf", MAX_CERT_FILE_BYTES + 1))).rejects.toThrow(/10 MB/);
    expect(fake.log).toEqual([]);
  });
  it("reports a storage refusal and writes no record", async () => {
    fake.failUpload = { message: "new row violates row-level security policy" };
    await expect(uploadCertificateObject(CERT, file("a.pdf", "application/pdf", 10))).rejects.toThrow(/did not upload: new row violates/);
    expect(fake.log.filter((l) => l.table)).toEqual([]);
  });
});

describe("upload: the record", () => {
  const pending = () => ({ certificateId: CERT, storagePath: `${CERT}/1765600000000-a.pdf`, fileName: "a.pdf", mimeType: "application/pdf", sizeBytes: 2000 });

  it("first file: one insert, carrying only the seven columns the browser may set (the five file facts, kind and note)", async () => {
    await recordCertificateFile(pending());
    const ops = fake.log.filter((l) => l.table === "admin_cert_file").map((l) => l.op);
    expect(ops).toEqual(["select", "insert"]);
    const ins = fake.log.find((l) => l.op === "insert");
    expect(ins.payload).toEqual({ certificate_id: CERT, storage_path: `${CERT}/1765600000000-a.pdf`, file_name: "a.pdf", mime_type: "application/pdf", size_bytes: 2000, kind: "certificate", note: null });
    for (const k of ["uploaded_by", "uploaded_at", "is_current", "replaced_at", "id", "removed_at", "removed_by", "removed_reason"]) expect(ins.payload).not.toHaveProperty(k);
  });

  it("replacing: marks the old file replaced FIRST, sending is_current only, then inserts the new one", async () => {
    fake.current = { id: "old-file" };
    const p = pending();
    await recordCertificateFile(p);
    const ops = fake.log.filter((l) => l.table === "admin_cert_file");
    expect(ops.map((l) => l.op)).toEqual(["select", "update", "insert"]);
    expect(ops[1].payload).toEqual({ is_current: false });
    expect(ops[1].filters).toEqual([["eq", "id", "old-file"], ["eq", "is_current", true]]);
    // the lookup of the old file is limited to the certificate kind that is not removed
    expect(ops[0].filters).toEqual([["eq", "certificate_id", CERT], ["eq", "is_current", true], ["eq", "kind", "certificate"], ["is", "removed_at", null]]);
    expect(p.replacedPrevious).toBe(true);
  });

  it("if the old file cannot be marked replaced, nothing is inserted and the message names what is left in storage", async () => {
    fake.current = { id: "old-file" };
    fake.failUpdate = { message: "permission denied", code: "42501" };
    const err = await recordCertificateFile(pending()).catch((e) => e);
    expect(err.stage).toBe("replace");
    expect(err.storagePath).toBe(`${CERT}/1765600000000-a.pdf`);
    expect(err.message).toContain(`"${CERT}/1765600000000-a.pdf"`);
    expect(err.message).toContain("could not be marked replaced");
    expect(fake.log.some((l) => l.op === "insert")).toBe(false);
  });

  it("an update that changed no row counts as a failure, not as success", async () => {
    fake.current = { id: "old-file" };
    fake.zeroUpdate = true;
    const err = await recordCertificateFile(pending()).catch((e) => e);
    expect(err.stage).toBe("replace");
    expect(fake.log.some((l) => l.op === "insert")).toBe(false);
  });

  it("if the insert fails after the old file was marked replaced, the message says so and names the storage path", async () => {
    fake.current = { id: "old-file" };
    fake.failInsert = { message: "network error" };
    const err = await recordCertificateFile(pending()).catch((e) => e);
    expect(err.stage).toBe("record");
    expect(err.message).toContain("its record was not saved (network error)");
    expect(err.message).toContain("already marked replaced");
    expect(err.message).toContain(`"${CERT}/1765600000000-a.pdf"`);
  });

  it("a second current file (23505) is reported in plain words", async () => {
    fake.failInsert = { message: "duplicate key value violates unique constraint", code: "23505" };
    const err = await recordCertificateFile(pending()).catch((e) => e);
    expect(err.message).toContain("someone else added a file for this certificate at the same moment");
    expect(err.message).not.toContain("duplicate key");
  });

  it("trying again repeats only the record step: no second upload, and the old file is not marked twice", async () => {
    fake.current = { id: "old-file" };
    fake.failInsert = { message: "network error" };
    const p = pending();
    await recordCertificateFile(p).catch(() => {});
    fake.log = []; fake.failInsert = null; fake.current = null; // the old file is no longer current
    await recordCertificateFile(p);
    expect(fake.log.some((l) => l.storage)).toBe(false);
    expect(fake.log.filter((l) => l.table === "admin_cert_file").map((l) => l.op)).toEqual(["select", "insert"]);
  });

  it("the failure text covers both stages", () => {
    expect(certFileRecordFailureMessage({ stage: "replace", storagePath: "x/1-a.pdf", reason: "r" })).toContain("Try saving the record again");
    expect(certFileRecordFailureMessage({ stage: "record", storagePath: "x/1-a.pdf", reason: "r", hadCurrent: false })).not.toContain("already marked replaced");
  });
});

describe("opening a file", () => {
  const row = { id: "f1", storage_path: `${CERT}/1-a.pdf` };
  it("asks for a signed link on the private bucket for 60 seconds, and never a public link", async () => {
    const url = await getCertificateFileSignedUrl(row);
    expect(url).toContain("https://signed.example.test/");
    expect(fake.log).toEqual([{ storage: "createSignedUrl", bucket: "admin-certificate-files", path: `${CERT}/1-a.pdf`, seconds: 60 }]);
  });
  it("opens the tab first, then points it at the signed link", async () => {
    const win = { location: { href: "" }, close: vi.fn() };
    vi.stubGlobal("window", { open: vi.fn(() => win), location: { assign: vi.fn() } });
    await openCertificateFile(row);
    expect(window.open).toHaveBeenCalledWith("", "_blank");
    expect(win.location.href).toContain("token=fixture");
    vi.unstubAllGlobals();
  });
  it("closes the empty tab and throws when the link is refused", async () => {
    const win = { location: { href: "" }, close: vi.fn() };
    vi.stubGlobal("window", { open: vi.fn(() => win), location: { assign: vi.fn() } });
    fake.failSign = { message: "Object not found" };
    await expect(openCertificateFile(row)).rejects.toThrow("Object not found");
    expect(win.close).toHaveBeenCalled();
    expect(win.location.href).toBe("");
    vi.unstubAllGlobals();
  });
  it("a record with no path is refused before any request", async () => {
    await expect(getCertificateFileSignedUrl({ id: "x" })).rejects.toThrow(/no file/);
    expect(fake.log).toEqual([]);
  });
});

describe("reads", () => {
  it("history is asked for one certificate; current files for a list of certificates: current, certificate kind, not removed", async () => {
    await listCertificateFiles(CERT);
    await listCurrentCertificateFiles([CERT, "other"]);
    expect(fake.log[0].filters).toEqual([["eq", "certificate_id", CERT]]);
    expect(fake.log[1].filters).toEqual([["in", "certificate_id", [CERT, "other"]], ["eq", "is_current", true], ["eq", "kind", "certificate"], ["is", "removed_at", null]]);
  });
});

describe("the old free-text link is never written", () => {
  it("saving a certificate does not send certificate_file_url, even if a caller passes it", async () => {
    await updateCertificate("c1", { cert_number: "FIX-1", certificate_file_url: "https://example.test/x" });
    await createCertificate({ person_id: "p1", cert_number: "FIX-2", certificate_file_url: "https://example.test/y" });
    const writes = fake.log.filter((l) => l.table === "admin_certificate");
    expect(writes).toHaveLength(2);
    for (const w of writes) expect(w.payload).not.toHaveProperty("certificate_file_url");
  });
  it("the form has no link box and does not carry the column", () => {
    const fields = read("src/components/admincerts/CertificateFields.jsx");
    expect(fields).not.toContain("Certificate file link");
    expect(fields).not.toMatch(/form\.certificate_file_url|certificate_file_url:/);
  });
});

describe("what this change must not do (read from the source)", () => {
  const sources = [
    "src/lib/adminCertFiles.js", "src/lib/adminCertificatesData.js", "src/components/admincerts/CertificateFiles.jsx",
    "src/components/admincerts/StaffAdminCertCard.jsx", "src/components/admincerts/PersonDetail.jsx",
  ].map((f) => [f, read(f)]);
  it("never asks for a public link", () => {
    for (const [f, text] of sources) expect(text, f).not.toMatch(/getPublicUrl/);
  });
  it("never touches the public bucket or care_home_file", () => {
    for (const [f, text] of sources) expect(text, f).not.toMatch(/care-home-files|care_home_file|CareHomeFile/);
  });
  it("never removes or overwrites a stored certificate file", () => {
    const data = read("src/lib/adminCertificatesData.js");
    expect(data).not.toMatch(/storage[\s\S]{0,80}\.remove\(/);
    expect(data).not.toMatch(/upsert:\s*true/);
    expect(data).not.toMatch(/from\("admin_cert_file"\)\.delete/);
  });
});
