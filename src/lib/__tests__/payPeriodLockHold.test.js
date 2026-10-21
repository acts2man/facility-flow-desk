// Pins 20261021001240_hold_pay_period_lock_while_timesheets_outstanding.sql.
// The decisions were dry-run against production inside BEGIN ... ROLLBACK (PR
// body). This keeps the rules that make it safe from being edited away: only
// 'open' periods are read, nothing is ever reopened, the link-grace trigger and
// every payout path are untouched, and anon/authenticated cannot run it.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.cwd();
const VER = "20261021001240";
const sql = fs.readFileSync(
  path.join(ROOT, `supabase/migrations/${VER}_hold_pay_period_lock_while_timesheets_outstanding.sql`),
  "utf8",
);
const rollback = fs.readFileSync(
  path.join(ROOT, `supabase/rollback/${VER}_close_lapsed_pay_periods_before.sql`),
  "utf8",
);
// Executable SQL only: drop whole-line and trailing comments.
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .map((l) => l.replace(/\s--\s.*$/, ""))
  .join("\n");

function fnBody(name) {
  const start = code.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  // Up to the next function, or the grants at the bottom.
  const ends = ["\ncreate or replace function", "\nrevoke "]
    .map((m) => code.indexOf(m, start + 1))
    .filter((i) => i > start);
  return code.slice(start, Math.min(...ends));
}

describe("pay period lock hold", () => {
  it("keeps close_lapsed_pay_periods() callable by the existing cron", () => {
    expect(code).toMatch(/create or replace function public\.close_lapsed_pay_periods\(\)\s+returns integer/);
    expect(fnBody("close_lapsed_pay_periods")).toContain("pay_period_lock_sweep(false)");
  });

  it("reads only open periods whose lock has passed, and never reopens one", () => {
    const sweep = fnBody("pay_period_lock_sweep");
    expect(sweep).toMatch(/where pp\.status = 'open'\s+and pp\.lock_at < v_now/);
    expect(code).not.toMatch(/set\s+status\s*=\s*'open'/i);
    // The only status it ever writes is 'locked', guarded on the row still being open.
    expect(sweep.match(/set status = '(\w+)'/g)).toEqual(["set status = 'locked'"]);
    expect(sweep).toContain("where id = p.id and status = 'open'");
  });

  it("uses the Past due definition of outstanding", () => {
    const o = fnBody("pay_period_outstanding_shifts");
    expect(o).toContain("sa.status is distinct from 'cancelled'");
    expect(o).toContain("sa.staff_id is not null");
    expect(o).toContain("sa.shift_end < p_at");
    expect(o).toMatch(/not exists \(select 1 from timecard tc\s+where tc\.staff_id = sa\.staff_id\s+and tc\.work_date = sa\.service_date/);
  });

  it("takes grace and cap from app_config with the 7 / 21 defaults", () => {
    expect(code).toContain("('pay_period_hold_grace_days', '7')");
    expect(code).toContain("('pay_period_hold_max_days', '21')");
    expect(code).toMatch(/on conflict \(key\) do nothing/);
    const sweep = fnBody("pay_period_lock_sweep");
    expect(sweep).toContain("coalesce(nullif(v_grace, 0), 7)");
    expect(sweep).toContain("coalesce(nullif(v_max, 0), 21)");
  });

  it("alerts once per period per extension, to the two finance seats", () => {
    const sweep = fnBody("pay_period_lock_sweep");
    expect(sweep).toContain("'pay_period_held_open:' || p.id::text || ':'");
    expect(sweep).toContain("'pay_period_locked_outstanding:' || p.id::text");
    expect(sweep.match(/array\['executive_director', 'accounting_manager'\]/g)).toHaveLength(2);
    expect(sweep.match(/on conflict \(context_key\) where resolved_at is null/g)).toHaveLength(2);
  });

  it("only honours p_as_of in a dry run", () => {
    expect(fnBody("pay_period_lock_sweep")).toMatch(
      /if p_as_of is not null and not p_dry_run then\s+raise exception/,
    );
  });

  it("does not touch the link-grace trigger, the portal gates or any payout path", () => {
    expect(code).not.toMatch(/enforce_timesheet_link_grace/);
    expect(code).not.toMatch(
      /(update|insert into|delete from)\s+(public\.)?(timecard|contractor_payment|disbursement_\w+|staff_payroll_adjustment|accounting_payment)\b/i,
    );
    expect(code).not.toMatch(/\bcron\./);
  });

  it("revokes every new function and the old one from public, anon and authenticated", () => {
    for (const sig of [
      "close_lapsed_pay_periods()",
      "pay_period_lock_sweep(boolean, timestamptz)",
      "pay_period_outstanding_shifts(uuid, timestamptz)",
      "pay_period_outstanding_summary(uuid, timestamptz)",
      "pay_period_original_lock(date)",
    ]) {
      expect(code).toContain(`revoke all on function public.${sig} from public, anon, authenticated;`);
    }
    expect(code).not.toMatch(/grant execute[^;]*\b(anon|authenticated)\b/);
  });

  it("keeps the rollback reference byte for byte with live", () => {
    const head = "CREATE OR REPLACE FUNCTION public.close_lapsed_pay_periods()";
    const def = rollback.slice(rollback.indexOf(head), rollback.lastIndexOf("$function$;")) + "$function$\n";
    expect(crypto.createHash("md5").update(def).digest("hex")).toBe("b711562f8075dcb238b30e3fa25328bc");
  });
});
