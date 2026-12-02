// The storage lock (migration 4) lists the document types an overseer may read. It must be exactly the screen's list.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { OVERSEER_VISIBLE_DOC_TYPES } from "@/lib/overseerDocumentRules";

describe("migration 4 visible document types match the screen", () => {
  it("is the same list", () => {
    const sql = fs.readFileSync(path.resolve(process.cwd(), "supabase/migrations/20261201203000_overseer_portal_storage_locks.sql"), "utf8");
    const body = sql.slice(sql.indexOf("overseer_visible_doc_types()"), sql.indexOf("]::text[]"));
    const types = [...body.matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
    expect([...new Set(types)].sort()).toEqual([...OVERSEER_VISIBLE_DOC_TYPES].sort());
  });
});
