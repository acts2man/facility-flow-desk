import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(p, "utf8");
const gen = read("supabase/functions/generate-admission-document/index.ts");
const mig = read("supabase/migrations/20261231170500_generated_forms_own_table.sql");
const send = read("supabase/functions/pandadoc-send/index.ts");

describe("generated forms are not Documents records", () => {
  it("the generator writes no resident_document or lead_document row", () => {
    expect(gen).not.toMatch(/from\("resident_document"\)\s*\.insert/);
    expect(gen).not.toMatch(/from\("lead_document"\)\s*\.insert/);
    expect(gen).toMatch(/saveGeneratedForm\(supa, \{ resident_id: residentId \}/);
  });
  it("no replace prompt is raised any more", () => {
    expect(gen).not.toMatch(/requires_replace_confirmation: true/);
  });
  it("the new table is closed to every client role", () => {
    expect(mig).toMatch(/alter table public\.generated_form enable row level security/);
    expect(mig).toMatch(/revoke all on public\.generated_form from public, anon, authenticated/);
    expect(mig).toMatch(/set local lock_timeout/);
  });
  it("the cleanup keeps a copy and skips signed, esign-linked and edited rows", () => {
    expect(mig).toMatch(/insert into public\.generated_form_removed_record/);
    expect(mig).toMatch(/not ilike '%signed%'/);
    expect(mig).toMatch(/esign_request/);
    expect(mig).toMatch(/updated_at <= created_at/);
    expect(mig.match(/delete from public\./g)?.length).toBe(1);
  });
  it("signing reads the form from generated_form and the signed copy still files to Documents", () => {
    expect(send).toMatch(/generated \? "generated_form"/);
    expect(send).toMatch(/from_generated: generated/);
    expect(send).toMatch(/Signed - /);
  });
});
