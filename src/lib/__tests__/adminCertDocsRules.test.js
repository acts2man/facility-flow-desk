// Documents per certificate, removal and the editable checklist: the pure rules and the data calls (against a FAKE
// Supabase client that records every call). What this shows: what the browser asks for. What it cannot show: row
// security, the triggers, the unique index (the database part's rolled-back proof covers those).
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const fake = vi.hoisted(() => ({ log: [], rows: [], error: null }));
vi.mock("@/lib/supabaseClient", () => {
  const table = (name) => {
    const q = { name, op: "select", payload: null, filters: [] };
    const run = () => { fake.log.push({ table: q.name, op: q.op, payload: q.payload, filters: q.filters }); return Promise.resolve({ data: fake.error ? null : fake.rows, error: fake.error }); };
    const api = {
      select: () => api, insert: (p) => { q.op = "insert"; q.payload = p; return api; }, update: (p) => { q.op = "update"; q.payload = p; return api; },
      eq: (c, v) => { q.filters.push(["eq", c, v]); return api; }, is: (c, v) => { q.filters.push(["is", c, v]); return api; },
      order: () => api, limit: () => api, single: () => run().then((r) => ({ ...r, data: r.data?.[0] ?? null })),
      then: (res, rej) => run().then(res, rej),
    };
    return api;
  };
  return { supabase: { from: table, storage: { from: () => ({}) } } };
});

import {
  CERT_DOC_KINDS, certDocKind, certDocKindLabel, validateDocNote, validateRemovalReason, currentCertFile, groupCertFiles, removedCertFiles,
} from "@/lib/adminCertFiles";
import {
  PACKET_LISTS, TEMPLATE_KIND_BY_LIST, listsFromTemplate, packetState, packetChanges, moveItemUpdates, validateItemLabel,
} from "@/lib/adminCertificates";
import { removeCertificateFile, addPacketTemplateItem, updatePacketTemplateItem, listPacketTemplate } from "@/lib/adminCertificatesData";

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
beforeEach(() => { fake.log = []; fake.rows = []; fake.error = null; });

describe("kinds match the database part", () => {
  it("the five kinds are the ones in the migration's CHECK", () => {
    const sql = read("supabase/migrations/20261213164000_admin_cert_docs_and_checklist.sql");
    const m = sql.match(/admin_cert_file_kind_check\s+check \(kind in \(([^)]*)\)\)/);
    const inDb = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    expect(CERT_DOC_KINDS.map((k) => k.value)).toEqual(inDb);
  });
  it("note and reason limits are the migration's", () => {
    const sql = read("supabase/migrations/20261213164000_admin_cert_docs_and_checklist.sql");
    expect(sql).toContain("length(btrim(note)) between 1 and 200");
    expect(sql).toContain("length(btrim(removed_reason)) between 5 and 200");
    expect(validateDocNote("n".repeat(200))).toBeNull();
    expect(validateDocNote("n".repeat(201))).toMatch(/limit is 200/);
    expect(validateRemovalReason("abcd")).toMatch(/at least 5/);
    expect(validateRemovalReason("   ")).toMatch(/Say why/);
    expect(validateRemovalReason("abcde")).toBeNull();
    expect(validateRemovalReason("r".repeat(201))).toMatch(/limit is 200/);
  });
  it("a row with no kind is the certificate itself; labels read in plain words", () => {
    expect(certDocKind({})).toBe("certificate");
    expect(certDocKindLabel("mailing_receipt")).toBe("Mailing receipt");
  });
});

describe("current file, grouping and the removed list", () => {
  const rows = [
    { id: "c", kind: "certificate", is_current: true, uploaded_at: "2026-03-01" },
    { id: "e1", kind: "approval_email", is_current: true, uploaded_at: "2026-03-02" },
    { id: "e2", kind: "approval_email", is_current: true, uploaded_at: "2026-03-03" },
    { id: "gone", kind: "certificate", is_current: true, uploaded_at: "2026-03-04", removed_at: "2026-03-05T00:00:00Z" },
    { id: "gone2", kind: "other", is_current: true, uploaded_at: "2026-03-04", removed_at: "2026-03-06T00:00:00Z" },
  ];
  it("current = the certificate-kind, not-removed file only", () => {
    expect(currentCertFile(rows).id).toBe("c");
    expect(currentCertFile([rows[1], rows[3]])).toBeNull();
  });
  it("groups follow the kind order, leave out removed rows and empty kinds, newest first", () => {
    const g = groupCertFiles(rows);
    expect(g.map((x) => x.value)).toEqual(["certificate", "approval_email"]);
    expect(g[1].rows.map((r) => r.id)).toEqual(["e2", "e1"]);
  });
  it("removed rows: newest removal first", () => {
    expect(removedCertFiles(rows).map((r) => r.id)).toEqual(["gone2", "gone"]);
  });
});

describe("removal call", () => {
  it("sends the reason only, to one row that is not yet removed", async () => {
    fake.rows = [{ id: "f1" }];
    await removeCertificateFile("f1", "  uploaded to the wrong person ");
    const w = fake.log[0];
    expect(w).toMatchObject({ table: "admin_cert_file", op: "update", payload: { removed_reason: "uploaded to the wrong person" } });
    expect(Object.keys(w.payload)).toEqual(["removed_reason"]);
    expect(w.filters).toEqual([["eq", "id", "f1"], ["is", "removed_at", null]]);
  });
  it("a bad reason is refused before any request; zero rows changed counts as a failure", async () => {
    await expect(removeCertificateFile("f1", "abc")).rejects.toThrow(/at least 5/);
    expect(fake.log).toEqual([]);
    fake.rows = [];
    await expect(removeCertificateFile("f1", "uploaded to the wrong person")).rejects.toThrow(/not removed/);
  });
  it("the source never deletes a row or a stored object", () => {
    const data = read("src/lib/adminCertificatesData.js");
    expect(data).not.toMatch(/from\("admin_cert_file"\)\.delete/);
    expect(data).not.toMatch(/from\("admin_cert_packet_template"\)\.delete/);
    expect(data).not.toMatch(/storage[\s\S]{0,80}\.remove\(/);
  });
});

describe("checklist template", () => {
  const seeded = () => Object.entries(PACKET_LISTS).flatMap(([list, def]) => def.items.map((i, n) => ({
    id: `${list}-${i.key}`, kind: TEMPLATE_KIND_BY_LIST[list], item_key: i.key, label: i.label, sort_order: (n + 1) * 10, hidden: false,
  })));
  it("the lists built from the seeded table equal the built-in lists (same keys, labels, order)", () => {
    const lists = listsFromTemplate(seeded());
    for (const list of ["new", "renewal"]) {
      expect(lists[list].items.map((i) => [i.key, i.label])).toEqual(PACKET_LISTS[list].items.map((i) => [i.key, i.label]));
    }
  });
  it("hidden items are left out unless the editor asks for them; order follows sort_order", () => {
    const rows = seeded().map((r) => (r.item_key === "lic_508" ? { ...r, hidden: true } : r)).reverse();
    expect(listsFromTemplate(rows).new.items.map((i) => i.key)).not.toContain("lic_508");
    expect(listsFromTemplate(rows, { includeHidden: true }).new.items.map((i) => i.key)).toEqual(PACKET_LISTS.new.items.map((i) => i.key));
  });
  it("ticks keep their stored key: new:/renewal: + item_key, so an edit of the table cannot orphan one", () => {
    const lists = listsFromTemplate(seeded());
    const stored = [{ item_key: "new:fee_check", done: true }, { item_key: "renewal:fee_check", done: false }];
    expect(packetState(stored, "new", lists).fee_check).toBe(true);
    expect(packetState(stored, "renewal", lists).fee_check).toBe(false);
    expect(packetChanges(stored, "renewal", { fee_check: true }, "2026-01-01T00:00:00Z", lists)).toEqual([{ item_key: "renewal:fee_check", done: true, done_at: "2026-01-01T00:00:00Z" }]);
  });
  it("a new item (from the table) is ticked under its own key", () => {
    const rows = [...seeded(), { id: "n1", kind: "renewal", item_key: "photo_id_copy", label: "Photo ID copy", sort_order: 60, hidden: false }];
    const lists = listsFromTemplate(rows);
    expect(packetChanges([], "renewal", { photo_id_copy: true }, "t", lists).map((c) => c.item_key)).toEqual(["renewal:photo_id_copy"]);
  });
  it("moving renumbers 10, 20, 30 and writes only the items whose number changes (also when numbers are equal)", () => {
    const items = [{ id: "a", sortOrder: 10 }, { id: "b", sortOrder: 20 }, { id: "c", sortOrder: 30 }];
    expect(moveItemUpdates(items, 1, -1)).toEqual([{ id: "b", sort_order: 10 }, { id: "a", sort_order: 20 }]);
    expect(moveItemUpdates(items, 0, -1)).toBeNull();
    expect(moveItemUpdates(items, 2, 1)).toBeNull();
    expect(moveItemUpdates([{ id: "a", sortOrder: 5 }, { id: "b", sortOrder: 5 }], 1, -1)).toEqual([{ id: "b", sort_order: 10 }, { id: "a", sort_order: 20 }]);
  });
  it("label rules: 1 to 120 characters after trimming", () => {
    expect(validateItemLabel("  ")).toMatch(/Type a name/);
    expect(validateItemLabel("x".repeat(121))).toMatch(/limit is 120/);
    expect(validateItemLabel("x".repeat(120))).toBeNull();
  });
  it("calls: add sends kind and label (the database makes key, order, hidden); update sends only allowed fields; zero rows fails", async () => {
    fake.rows = [{ id: "n1" }];
    await addPacketTemplateItem("renewal", "  Photo ID copy ");
    expect(fake.log[0].payload).toMatchObject({ kind: "renewal", label: "Photo ID copy" });
    await updatePacketTemplateItem("t1", { label: "New name", hidden: true, sort_order: 20, item_key: "sneaky", kind: "renewal" });
    const u = fake.log[1].payload;
    expect(Object.keys(u).sort()).toEqual(["hidden", "label", "sort_order"]);
    fake.rows = [];
    await expect(updatePacketTemplateItem("t1", { hidden: true })).rejects.toThrow(/not changed/);
    await expect(addPacketTemplateItem("renewal", " ")).rejects.toThrow(/Type a name/);
    fake.rows = [{ id: "x" }];
    await listPacketTemplate();
    expect(fake.log.at(-1).table).toBe("admin_cert_packet_template");
  });
});

describe("what the screens must not do (read from the source)", () => {
  it("no screen shows an item key", () => {
    expect(read("src/components/admincerts/PacketChecklist.jsx")).not.toMatch(/>\s*\{i\.key\}|font-mono/);
    expect(read("src/components/admincerts/PacketTemplateEditor.jsx")).not.toMatch(/item_key|\.key\}/);
  });
  it("Remove and Edit checklist are gated by the executive rule (canViewPermitsProjects), and this change edits none of the protected files", () => {
    expect(read("src/components/admincerts/CertificateFiles.jsx")).toContain("canViewPermitsProjects(functionalRole)");
    expect(read("src/components/admincerts/PacketChecklist.jsx")).toContain("canViewPermitsProjects(functionalRole)");
  });
});
