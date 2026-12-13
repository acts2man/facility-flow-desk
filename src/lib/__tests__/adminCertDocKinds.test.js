// Document kinds and Remove for Administrator Certificates: the pure rules, and the two new data calls against a FAKE
// Supabase client that records every call. What this shows: what the browser asks for. What it cannot show: row
// security, the trigger, the remove function's own checks (the database part's rolled-back proof covers those).
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const fake = vi.hoisted(() => ({ log: [], failInsert: null, rpcError: null }));

vi.mock("@/lib/supabaseClient", () => {
  const table = (name) => {
    const q = { name, op: "select", payload: null, filters: [] };
    const run = () => {
      fake.log.push({ table: q.name, op: q.op, payload: q.payload, filters: q.filters });
      if (q.op === "insert") {
        if (fake.failInsert) return Promise.resolve({ data: null, error: fake.failInsert });
        return Promise.resolve({ data: { id: "new-doc", ...q.payload, is_current: true }, error: null });
      }
      return Promise.resolve({ data: [], error: null });
    };
    const api = {
      select: () => api,
      insert: (p) => { q.op = "insert"; q.payload = p; return api; },
      update: (p) => { q.op = "update"; q.payload = p; return api; },
      eq: (c, v) => { q.filters.push(["eq", c, v]); return api; },
      in: (c, v) => { q.filters.push(["in", c, v]); return api; },
      order: () => api, limit: () => api, maybeSingle: () => run(), single: () => run(),
      then: (res, rej) => run().then(res, rej),
    };
    return api;
  };
  return {
    supabase: {
      from: table,
      rpc: async (fn, args) => {
        fake.log.push({ rpc: fn, args });
        return fake.rpcError ? { data: null, error: fake.rpcError } : { data: args.p_file_id, error: null };
      },
      storage: { from: () => ({}) },
    },
  };
});

import {
  CERT_DOC_KINDS, ADD_DOCUMENT_KINDS, CERT_NOTE_MAX, REMOVE_REASON_MIN, REMOVE_REASON_MAX,
  certDocKind, certDocKindLabel, isRemovedCertDoc, normalizeCertNote, validateCertNote, validateRemoveReason,
  currentCertFile, groupCertDocs, explainRemoveError,
} from "@/lib/adminCertFiles";
import { recordCertificateDocument, removeCertificateFile } from "@/lib/adminCertificatesData";

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
const MIGRATION = read("supabase/migrations/20261213161200_admin_cert_file_kinds_and_remove.sql");
const PENDING = { certificateId: "c-1", storagePath: "c-1/1765600000000-email.pdf", fileName: "email.pdf", mimeType: "application/pdf", sizeBytes: 900 };

beforeEach(() => { Object.assign(fake, { log: [], failInsert: null, rpcError: null }); });

describe("the screen's lists match the database part", () => {
  it("the five kinds are exactly the migration's CHECK list, certificate first", () => {
    const m = MIGRATION.match(/kind in \(([^)]*)\)/i);
    expect(m).toBeTruthy();
    const sqlKinds = m[1].split(",").map((s) => s.trim().replace(/'/g, ""));
    expect(CERT_DOC_KINDS.map((k) => k.value)).toEqual(sqlKinds);
    expect(CERT_DOC_KINDS[0].value).toBe("certificate");
  });
  it("Add document never offers the certificate kind (that goes through Upload / Replace)", () => {
    expect(ADD_DOCUMENT_KINDS.map((k) => k.value)).toEqual(["approval_email", "exam_results", "mailing_receipt", "other"]);
  });
  it("note and reason limits are the migration's", () => {
    expect(CERT_NOTE_MAX).toBe(200);
    expect([REMOVE_REASON_MIN, REMOVE_REASON_MAX]).toEqual([5, 200]);
    expect(MIGRATION).toMatch(/length\(note\) <= 200/);
    expect(MIGRATION).toMatch(/between 5 and 200/);
  });
});

describe("rules", () => {
  it("a row with no kind (an old tab's cache) counts as a certificate; labels read plainly", () => {
    expect(certDocKind({})).toBe("certificate");
    expect(certDocKind({ kind: "approval_email" })).toBe("approval_email");
    expect(certDocKindLabel("approval_email")).toBe("State approval email");
    expect(certDocKindLabel("nonsense")).toBe("Other");
    expect(isRemovedCertDoc({ removed_at: "2026-12-13T00:00:00Z" })).toBe(true);
    expect(isRemovedCertDoc({ removed_at: null })).toBe(false);
  });
  it("notes: blank saves as none, over 200 is refused", () => {
    expect(normalizeCertNote("  ")).toBeNull();
    expect(normalizeCertNote("  dated Dec 2 ")).toBe("dated Dec 2");
    expect(validateCertNote("x".repeat(200))).toBeNull();
    expect(validateCertNote("x".repeat(201))).toMatch(/limit is 200/);
  });
  it("reasons: 5 to 200 characters after trimming", () => {
    expect(validateRemoveReason("  abcd  ")).toMatch(/at least 5/);
    expect(validateRemoveReason("abcde")).toBeNull();
    expect(validateRemoveReason("x".repeat(201))).toMatch(/limit is 200/);
  });
  it("the current certificate ignores other kinds and removed rows", () => {
    const rows = [
      { id: "email", kind: "approval_email", is_current: true },
      { id: "gone", kind: "certificate", is_current: true, removed_at: "2026-12-13T00:00:00Z" },
    ];
    expect(currentCertFile(rows)).toBeNull();
    expect(currentCertFile([...rows, { id: "cert", kind: "certificate", is_current: true }]).id).toBe("cert");
  });
  it("groups by kind in a fixed order, leaves removed rows out of the groups, newest removal first", () => {
    const rows = [
      { id: "e1", kind: "approval_email", uploaded_at: "2026-12-01T00:00:00Z" },
      { id: "e2", kind: "approval_email", uploaded_at: "2026-12-05T00:00:00Z" },
      { id: "c1", kind: "certificate", is_current: true, uploaded_at: "2026-11-01T00:00:00Z" },
      { id: "r1", kind: "other", removed_at: "2026-12-02T00:00:00Z" },
      { id: "r2", kind: "certificate", removed_at: "2026-12-09T00:00:00Z" },
    ];
    const { groups, removed } = groupCertDocs(rows);
    expect(groups.map((g) => [g.kind, g.rows.map((r) => r.id)])).toEqual([["certificate", ["c1"]], ["approval_email", ["e2", "e1"]]]);
    expect(removed.map((r) => r.id)).toEqual(["r2", "r1"]);
  });
  it("the database's refusals are said plainly", () => {
    expect(explainRemoveError({ code: "42501" })).toMatch(/Executive Director or App Manager/);
    expect(explainRemoveError({ code: "P0002" })).toMatch(/already removed/);
    expect(explainRemoveError({ code: "22023" })).toMatch(/5 to 200/);
    expect(explainRemoveError({ message: "boom" })).toMatch(/not removed \(boom\)/);
  });
});

describe("recordCertificateDocument", () => {
  it("inserts one row with the kind and the trimmed note, and touches no other row", async () => {
    await recordCertificateDocument({ ...PENDING, kind: "approval_email", note: "  dated Dec 2  " });
    expect(fake.log).toHaveLength(1);
    expect(fake.log[0]).toMatchObject({ table: "admin_cert_file", op: "insert" });
    expect(fake.log[0].payload).toEqual({
      certificate_id: "c-1", storage_path: PENDING.storagePath, file_name: "email.pdf", mime_type: "application/pdf", size_bytes: 900,
      kind: "approval_email", note: "dated Dec 2",
    });
  });
  it("a blank note is saved as none", async () => {
    await recordCertificateDocument({ ...PENDING, kind: "other", note: "   " });
    expect(fake.log[0].payload.note).toBeNull();
  });
  it("refuses the certificate kind and a missing kind, writing nothing", async () => {
    await expect(recordCertificateDocument({ ...PENDING, kind: "certificate" })).rejects.toThrow(/Upload file/);
    await expect(recordCertificateDocument({ ...PENDING })).rejects.toThrow(/Upload file/);
    expect(fake.log).toEqual([]);
  });
  it("refuses a note over 200 characters, writing nothing", async () => {
    await expect(recordCertificateDocument({ ...PENDING, kind: "other", note: "x".repeat(201) })).rejects.toThrow(/limit is 200/);
    expect(fake.log).toEqual([]);
  });
  it("a failed insert says where the stored file is", async () => {
    fake.failInsert = { message: "denied", code: "42501" };
    const err = await recordCertificateDocument({ ...PENDING, kind: "other" }).catch((e) => e);
    expect(err.storagePath).toBe(PENDING.storagePath);
    expect(err.stage).toBe("record");
  });
});

describe("removeCertificateFile", () => {
  it("calls only the remove function, with the trimmed reason", async () => {
    await removeCertificateFile("f-1", "  wrong person  ");
    expect(fake.log).toEqual([{ rpc: "admin_cert_file_remove", args: { p_file_id: "f-1", p_reason: "wrong person" } }]);
  });
  it("a short reason is refused before anything is sent", async () => {
    const err = await removeCertificateFile("f-1", "abc").catch((e) => e);
    expect(err.code).toBe("22023");
    expect(fake.log).toEqual([]);
  });
  it("the database's refusal keeps its code", async () => {
    fake.rpcError = { message: "not allowed", code: "42501" };
    const err = await removeCertificateFile("f-1", "wrong person").catch((e) => e);
    expect(err.code).toBe("42501");
  });
});

describe("what the screens must not do (read from the source)", () => {
  const data = read("src/lib/adminCertificatesData.js");
  const screen = read("src/components/admincerts/CertificateFiles.jsx");
  it("no browser write sets removed_* directly, and nothing deletes a row or a stored file", () => {
    expect(data).not.toMatch(/removed_(at|by|reason)\s*:/);
    // (admin_cert_home rows have their own delete; that is the homes list, not a file.)
    expect(data).not.toMatch(/from\("admin_cert_file"\)\s*\.delete\(/);
    expect(data).not.toMatch(/\.remove\(\[/); // storage remove
    expect(screen).not.toMatch(/\.delete\(|\.remove\(\[/);
  });
  it("no public link anywhere", () => {
    expect(data).not.toMatch(/getPublicUrl/);
    expect(screen).not.toMatch(/getPublicUrl/);
  });
  it("Remove is gated on the existing executive rule, not a new role list", () => {
    expect(screen).toMatch(/canViewPermitsProjects\(/);
    expect(screen).not.toMatch(/"executive_director"|"app_manager"/);
  });
});
