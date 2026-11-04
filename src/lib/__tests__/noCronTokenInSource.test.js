import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// The scheduler token lives only in the CRON_TOKEN function secret (edge functions) and the Vault secret
// timesheet_cron_token (pg_cron job bodies). It must never be written into code, SQL or docs again.
//
// Two kinds of match, so a rotated token cannot be re-committed by accident:
//   1. the legacy format of the exposed token (`tsk_` + hex), anywhere;
//   2. ANY opaque literal (20+ characters) beside a cron-token NAME, whatever its format, in any of these forms:
//        const CRON_TOKEN = "…"     '{"cron_token":"…"}'     jsonb_build_object('cron_token', '…')
//        Deno.env.get("CRON_TOKEN") ?? "…"     vault.create_secret('…', 'timesheet_cron_token')
// Test code is skipped: its fixtures use made-up values, and the shape check would only flag them.
const root = path.resolve(__dirname, "../../..");
const LEGACY = /tsk_[0-9a-f]{12,}/;
const LIT = "[A-Za-z0-9._~+/=-]{20,}";
// An opaque literal next to a cron-token NAME, in each way code or SQL can write one:
const ASSIGNED = [
  // NAME = "…"   NAME: "…"   "cron_token":"…"   jsonb_build_object('cron_token', '…')   (also TIMESHEET_CRON_TOKEN, cronToken)
  new RegExp(`cron[_-]?token["']?\\s*[:=,]\\s*\\\\?["']${LIT}\\\\?["']`, "i"),
  // Deno.env.get("CRON_TOKEN") ?? "…"
  new RegExp(`cron[_-]?token["']\\)\\s*\\?\\?\\s*["']${LIT}["']`, "i"),
  // vault.create_secret('…', 'timesheet_cron_token')
  new RegExp(`create_secret\\(\\s*'${LIT}'\\s*,\\s*'[a-z_]*cron[_-]?token'`, "i"),
];
const isAssigned = (s) => ASSIGNED.some((re) => re.test(s));

// Everything that can carry code or config: the source folders, the workflows, and the files at the top of the repo
// and of supabase/ (config.toml, package.json, .env-style files).
const SCAN_DIRS = ["supabase/functions", "supabase/migrations", "supabase/rollback", "src", "scripts", "docs", "db", ".github"];
const TOP_LEVEL = [".", "supabase"];
const TEXT = /\.(ts|tsx|js|jsx|mjs|cjs|sql|sh|md|json|toml|yml|yaml|txt|env)$|^\.env/;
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
const topLevel = (dir) =>
  fs.readdirSync(path.join(root, dir), { withFileTypes: true }).filter((e) => e.isFile() && TEXT.test(e.name) && e.name !== "package-lock.json").map((e) => path.join(root, dir, e.name));

const files = [...SCAN_DIRS.flatMap((d) => walk(path.join(root, d))), ...TOP_LEVEL.flatMap(topLevel)];
const rel = (f) => path.relative(root, f);

describe("scheduler token is not in source", () => {
  it("scans a meaningful number of files (guards against the scan silently matching nothing)", () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it("no file contains the legacy-format token", () => {
    expect(files.filter((f) => LEGACY.test(fs.readFileSync(f, "utf8"))).map(rel)).toEqual([]);
  });

  it("no non-test file assigns an opaque literal to a cron-token name", () => {
    expect(files.filter((f) => isAssigned(fs.readFileSync(f, "utf8"))).map(rel)).toEqual([]);
  });

  it("the assignment check really fires on every shape it is meant to catch", () => {
    const L = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (const bad of [
      `const CRON_TOKEN = "${L}";`,
      `const TIMESHEET_CRON_TOKEN = "${L}";`,
      `const cronToken = "${L}"`,
      `body := '{"cron_token":"${L}"}'::jsonb`,
      `cron_token: '${L}'`,
      `jsonb_build_object('cron_token', '${L}')`,
      `Deno.env.get("CRON_TOKEN") ?? "${L}"`,
      `select vault.create_secret('${L}', 'timesheet_cron_token');`,
    ]) expect(isAssigned(bad), bad).toBe(true);
    for (const ok of [
      'const CRON_TOKEN = Deno.env.get("CRON_TOKEN") ?? "";',
      "'cron_token', trim(both '<>' from (select decrypted_secret from vault.decrypted_secrets where name = 'timesheet_cron_token'))",
      "if (opts?.cron_token !== CRON_TOKEN) return json({ ok: false }, 401);",
      "--   select vault.create_secret('<INVOICE_SWEEP_CRON_TOKEN>','invoice_sweep_cron_token');",
      "const cronToken = Deno.env.get(\"INVOICE_SWEEP_CRON_TOKEN\") ?? \"\";",
    ]) expect(isAssigned(ok), ok).toBe(false);
  });

  it("also scans the top of the repo, supabase/ and the workflows", () => {
    const rels = files.map(rel);
    expect(rels).toContain("package.json");
    expect(rels).toContain("supabase/config.toml");
    expect(rels.some((r) => r.startsWith(".github/workflows/"))).toBe(true);
  });

  it("the three timesheet cron functions read CRON_TOKEN from the environment", () => {
    for (const slug of ["issue-timesheet-links", "send-timesheet-reminders", "send-period-recaps"]) {
      const src = fs.readFileSync(path.join(root, "supabase/functions", slug, "index.ts"), "utf8");
      expect(src, slug).toContain('Deno.env.get("CRON_TOKEN")');
      expect(src, slug).not.toMatch(/const CRON_TOKEN\s*=\s*["'`]/);
    }
  });
});
