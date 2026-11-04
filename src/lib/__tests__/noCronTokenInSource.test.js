import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// The scheduler token lives only in the CRON_TOKEN function secret (edge functions) and the Vault secret
// timesheet_cron_token (pg_cron job bodies). It must never be written into code, SQL or docs again.
//
// Two shapes are caught, so a rotated token cannot be re-committed by accident:
//   1. the legacy format of the exposed token (`tsk_` + hex), anywhere;
//   2. ANY opaque literal assigned to a cron-token name, whatever its format:
//        const CRON_TOKEN = "…"      '{"cron_token":"…"}'      cron_token: '…'
// Test code is skipped: its fixtures use made-up values, and the shape check would only flag them.
const root = path.resolve(__dirname, "../../..");
const LEGACY = /tsk_[0-9a-f]{12,}/;
const ASSIGNED = /\bcron[_-]?token\b["']?\s*[:=]\s*\\?["'][A-Za-z0-9._~+/=-]{20,}\\?["']/i;

const SCAN_DIRS = ["supabase/functions", "supabase/migrations", "supabase/rollback", "src", "scripts", "docs", "db"];
const TEXT = /\.(ts|tsx|js|jsx|mjs|cjs|sql|sh|md|json|toml|yml|yaml|txt)$/;
const SKIP_DIR = new Set(["node_modules", "__tests__", "tests", ".git"]);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (TEXT.test(e.name)) out.push(p);
  }
  return out;
}

const files = SCAN_DIRS.flatMap((d) => walk(path.join(root, d)));
const rel = (f) => path.relative(root, f);

describe("scheduler token is not in source", () => {
  it("scans a meaningful number of files (guards against the scan silently matching nothing)", () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it("no file contains the legacy-format token", () => {
    expect(files.filter((f) => LEGACY.test(fs.readFileSync(f, "utf8"))).map(rel)).toEqual([]);
  });

  it("no non-test file assigns an opaque literal to a cron-token name", () => {
    expect(files.filter((f) => ASSIGNED.test(fs.readFileSync(f, "utf8"))).map(rel)).toEqual([]);
  });

  it("the assignment check really fires on every shape it is meant to catch", () => {
    for (const bad of [
      'const CRON_TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789";',
      `body := '{"cron_token":"abcdefghijklmnopqrstuvwxyz0123456789"}'::jsonb`,
      "cron_token: 'abcdefghijklmnopqrstuvwxyz0123456789'",
      'const cronToken = "abcdefghijklmnopqrstuvwxyz0123456789"',
    ]) expect(ASSIGNED.test(bad), bad).toBe(true);
    for (const ok of [
      'const CRON_TOKEN = Deno.env.get("CRON_TOKEN") ?? "";',
      "'cron_token', trim(both '<>' from (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'))",
      'if (opts?.cron_token !== CRON_TOKEN) return json({ ok: false }, 401);',
    ]) expect(ASSIGNED.test(ok), ok).toBe(false);
  });

  it("the three timesheet cron functions read CRON_TOKEN from the environment", () => {
    for (const slug of ["issue-timesheet-links", "send-timesheet-reminders", "send-period-recaps"]) {
      const src = fs.readFileSync(path.join(root, "supabase/functions", slug, "index.ts"), "utf8");
      expect(src, slug).toContain('Deno.env.get("CRON_TOKEN")');
      expect(src, slug).not.toMatch(/const CRON_TOKEN\s*=\s*["'`]/);
    }
  });
});
