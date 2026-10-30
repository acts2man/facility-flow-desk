import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// The scheduler token lives only in the CRON_TOKEN function secret (edge
// functions) and the Vault secret timesheet_cron_token (pg_cron job bodies).
// It must never be written into a function or a migration again.
const root = path.resolve(__dirname, "../../..");
const TOKEN = /tsk_[0-9a-f]{12,}/;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|js|mjs|sql)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("scheduler token is not in source", () => {
  it("no edge function or migration contains a literal cron token", () => {
    const hits = [...walk(path.join(root, "supabase/functions")), ...walk(path.join(root, "supabase/migrations"))]
      .filter((f) => TOKEN.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(root, f));
    expect(hits).toEqual([]);
  });

  it("the three timesheet cron functions read CRON_TOKEN from the environment", () => {
    for (const slug of ["issue-timesheet-links", "send-timesheet-reminders", "send-period-recaps"]) {
      const src = fs.readFileSync(path.join(root, "supabase/functions", slug, "index.ts"), "utf8");
      expect(src, slug).toContain('Deno.env.get("CRON_TOKEN")');
    }
  });
});
