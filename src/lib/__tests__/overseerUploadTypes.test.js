import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const mig = fs.readFileSync(path.join(root, "supabase/migrations/20261227090000_overseer_document_upload_types.sql"), "utf8");
const rb = fs.readFileSync(path.join(root, "supabase/rollbacks/20261227090000_rollback_overseer_document_upload_types.sql"), "utf8");

describe("overseer document upload types (20261227090000)", () => {
  it("lets an overseer insert only types on her visible list, not any type", () => {
    expect(mig).toMatch(/document_type = any \(public\.overseer_visible_doc_types\(\)\)/);
    expect(mig).not.toMatch(/with check \(true\)/i);
    expect(mig).toMatch(/as restrictive for insert/);
  });
  it("touches no other policy (update and delete stay refused for her)", () => {
    expect(mig).not.toMatch(/create policy resident_document_overseer_(no_update|no_delete|home_lock|visible_types)/);
  });
  it("rollback restores pcs_form only", () => {
    expect(rb).toMatch(/document_type = 'pcs_form'/);
  });
});
