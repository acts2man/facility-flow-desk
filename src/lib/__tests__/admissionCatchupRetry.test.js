// Pins the safety properties of the admission catch-up retry (migration 20261214222500, owner decision 2026-12-14).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const sql = fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261214222500_admission_catchup_retry.sql"), "utf8");
const body = sql.slice(sql.indexOf("create or replace function public.run_pending_admission_catchups"));

describe("run_pending_admission_catchups", () => {
  it("is a dry run unless told otherwise", () => {
    expect(body).toMatch(/p_dry_run boolean default true/);
    expect(body).toMatch(/if p_dry_run then[\s\S]*?continue;/);
  });
  it("reuses the existing stub function and never writes an invoice itself", () => {
    expect(body).toMatch(/generate_admission_catchup_for_profile\(prof\.id, v_run\)/);
    expect(body).not.toMatch(/insert into accounting_invoice/i);
    expect(body).not.toMatch(/update billing_profile/i);
  });
  it("only touches profiles activated before move-in, recently started, with no invoice yet", () => {
    for (const cond of [
      "(bp.created_at at time zone 'America/Los_Angeles')::date < bp.start_date",
      "bp.start_date >= v_run - 45",
      "bp.start_date <= v_run",
      "pa.billing_type = 'calendar_based'",
      "pa.invoice_schedule <> 'manual'",
      "bp.recurring_enabled = true",
      "coalesce(bp.rate_amount, 0) > 0",
      "i.status <> 'void'",
      "h.status = 'active'",
      "bp.activation_mode is distinct from 'existing_resident_import'",
    ]) expect(body).toContain(cond);
  });
  it("cannot be called from the browser", () => {
    expect(sql).toMatch(/revoke all on function public\.run_pending_admission_catchups\(date, boolean\) from public, anon, authenticated/);
    expect(body).toMatch(/security invoker/);
  });
  it("is scheduled once, before the recurring billing run, as a real run", () => {
    expect(sql).toMatch(/cron\.schedule\('admission-catchup-retry-daily', '40 12 \* \* \*'/);
    expect(sql).toMatch(/run_pending_admission_catchups\(null, false\)/);
    expect(sql).toMatch(/if exists \(select 1 from cron\.job where jobname = 'admission-catchup-retry-daily'\)/);
  });
});
