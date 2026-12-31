import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const dir = path.resolve(__dirname, "../../../supabase/migrations");
const file = fs.readdirSync(dir).find((f) => f.includes("phone_format_xxx_xxx_xxxx"));
const sql = fs.readFileSync(path.join(dir, file), "utf8");

describe("phone format migration", () => {
  it("backs up every value before changing it and only moves the billing contact phone on billing_profile", () => {
    expect(sql).toMatch(/insert into public\.phone_format_backup/);
    expect(sql.indexOf("insert into public.phone_format_backup")).toBeLessThan(sql.indexOf("update public.%I set"));
    expect(sql).toMatch(/\['billing_profile','billing_contact_phone'\]/);
    expect(sql).not.toMatch(/disable trigger/i);
    expect(sql).not.toMatch(/\['(resident_transportation|mc_lt_track)'/);
  });
  it("locks the backup table and leaves extensions and words unchanged", () => {
    expect(sql).toMatch(/phone_format_backup enable row level security/);
    expect(sql).toMatch(/revoke all on public\.phone_format_backup from anon, authenticated, public/);
    expect(sql).toMatch(/p ~\* '\[a-z#\*\/@\]' then p/);
  });
});
