// Area G: pins what the migration's header says about WHO calls the six functions, so the gate cannot quietly break a screen and a
// new caller cannot appear without this being revisited. The behaviour itself is proven on a real cluster:
//   runuser -u postgres -- bash scripts/verify-ungated-writers-gate-sql.sh
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const MIG = "supabase/migrations/20261212191350_ungated_writers_gate.sql";
const RB = "supabase/rollbacks/20261212191350_rollback_ungated_writers_gate.sql";
const mig = readFileSync(MIG, "utf8");

function* walk(dir, skip = ["node_modules", ".git", "__tests__"]) {
  for (const n of readdirSync(dir)) {
    if (skip.includes(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) yield* walk(p, skip);
    else if (/\.(jsx?|tsx?|mjs)$/.test(n)) yield p;
  }
}
const callers = (fn) => {
  const hits = [];
  for (const root of ["src", "supabase/functions", "scripts"]) {
    if (!existsSync(root)) continue;
    for (const f of walk(root)) {
      const t = readFileSync(f, "utf8");
      // a call, not a mention in a comment: the name inside quotes (rpc("name"...), rpc: 'name') only
      if (new RegExp(`["'\`]${fn}["'\`]`).test(t)) hits.push(f);
    }
  }
  return hits.sort();
};

describe("callers of the two functions that lose the signed-in grant", () => {
  it("record_email_delivery_event: only resend-inbound (service key)", () => {
    expect(callers("record_email_delivery_event")).toEqual(["supabase/functions/resend-inbound/index.ts"]);
  });
  it("ensure_pay_periods: no screen, no edge function", () => {
    expect(callers("ensure_pay_periods")).toEqual([]);
  });
  it("resend-inbound calls it with the SERVICE client", () => {
    const src = readFileSync("supabase/functions/resend-inbound/index.ts", "utf8");
    expect(src).toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    expect(src).toMatch(/supabase\.rpc\("record_email_delivery_event"/);
  });
});

describe("callers of the four guarded functions are the ones the migration header lists", () => {
  it("sync_resident_billing_flags: BillingProfileSection, IncomeTab; always with a resident id", () => {
    expect(callers("sync_resident_billing_flags")).toEqual(["src/components/billing/BillingProfileSection.jsx", "src/components/resident/IncomeTab.jsx"]);
    for (const f of callers("sync_resident_billing_flags")) {
      const t = readFileSync(f, "utf8");
      expect(t).not.toMatch(/sync_resident_billing_flags["'`],\s*\{\s*p_resident_id:\s*null/);
    }
  });
  it("ensure_mc_lt_billing_on_wrap: the Bed Lease wrap modal only", () => {
    expect(callers("ensure_mc_lt_billing_on_wrap")).toEqual(["src/components/bedlease/WrapResidentModal.jsx"]);
  });
  it("save_insurance_mailing_address: InsuranceTab only", () => {
    expect(callers("save_insurance_mailing_address")).toEqual(["src/components/residents/InsuranceTab.jsx"]);
  });
  it("list_internal_chat_users: the client alias only (chat pickers, overseer maintenance)", () => {
    expect(callers("list_internal_chat_users")).toEqual(["src/api/base44Client.js"]);
  });
});

describe("the Bed Lease routes that reach ensure_mc_lt_billing_on_wrap are all billing writers", () => {
  it("every role that can open /bed-lease is in BILLING_WRITE_ROLES or a full-access seat", async () => {
    const { canAccess, BILLING_WRITE_ROLES, FULL_ACCESS_ROLES } = await import("@/lib/permissions");
    const roles = ["executive_director", "app_manager", "office_manager", "accounting_manager", "resident_services_coordinator", "compliance_manager",
      "home_director", "home_admin", "placement_agent", "caregiver", "care_home_staff", "it_department", "home_overseer"];
    const open = roles.filter((r) => canAccess(r, "user", "/bed-lease"));
    expect(open.length).toBeGreaterThan(0);
    for (const r of open) expect(BILLING_WRITE_ROLES.includes(r) || (FULL_ACCESS_ROLES ?? []).includes(r), r).toBe(true);
  });
});

describe("the migration text", () => {
  it("each guard block sits at the top of the body and applies only when auth.uid() is set", () => {
    const blocks = [...mig.matchAll(/-- >>> G access guard\n([\s\S]*?)-- <<< G access guard/g)].map((m) => m[1]);
    expect(blocks).toHaveLength(4);
    for (const b of blocks) {
      expect(b.trimStart().startsWith("if auth.uid() is not null then")).toBe(true);
      expect(b).toContain("errcode = '42501'");
    }
  });
  it("the billing writer is gated by the same predicate the table policies use, and overseers are locked out of it", () => {
    expect(mig).toMatch(/public\.overseer_lock_applies\(\) or not public\.can_write_billing_data\(\)/);
  });
  it("save_insurance_mailing_address: an overseer is allowed only for a policy whose resident is in her own or a covered home (existing helper)", () => {
    const fn = mig.slice(mig.indexOf("function public.save_insurance_mailing_address"), mig.indexOf("function public.list_internal_chat_users"));
    const guard = fn.slice(fn.indexOf(">>> G access guard"), fn.indexOf("<<< G access guard"));
    expect(guard).toMatch(/up\.is_active = true/);
    expect(guard).toMatch(/public\.overseer_lock_applies\(\)\s+and not exists \(select 1 from public\.insurance_policy ip\s+where ip\.id = p_policy_id and public\.overseer_can_access_resident\(ip\.resident_id::text\)\)/);
    // the overseer lock is no longer part of the first (blanket) refusal
    expect(guard).not.toMatch(/is_active = true\)\s+or public\.overseer_lock_applies/);
  });
  it("the other overseer refusals stay as written (no Billing or Income tab for overseers)", () => {
    expect(mig).toMatch(/public\.overseer_lock_applies\(\) or not public\.can_write_billing_data\(\)/);
    const syncFn = mig.slice(mig.indexOf("function public.sync_resident_billing_flags"), mig.indexOf("function public.ensure_mc_lt_billing_on_wrap"));
    expect(syncFn).toMatch(/overseer_lock_applies\(\)/);
  });
  it("revokes PUBLIC and anon on all six, authenticated on exactly the two with no signed-in caller", () => {
    for (const f of ["sync_resident_billing_flags", "ensure_mc_lt_billing_on_wrap", "save_insurance_mailing_address", "list_internal_chat_users", "ensure_pay_periods", "record_email_delivery_event"]) {
      expect(mig).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon;`));
    }
    const fromAuth = [...mig.matchAll(/revoke all on function public\.(\w+)\([^)]*\) from authenticated;/g)].map((m) => m[1]).sort();
    expect(fromAuth).toEqual(["ensure_pay_periods", "record_email_delivery_event"]);
  });
  it("never grants anything to anon or PUBLIC", () => {
    expect(mig).not.toMatch(/grant [^;]*\bto\b[^;]*\b(anon|public)\b/i);
  });
  it("does not write a table, change a policy or touch cron / app_config", () => {
    const code = mig.replace(/--.*$/gm, "");
    // the function bodies write billing / flag / insurance rows by design; nothing outside create-or-replace function and grants
    expect(code).not.toMatch(/\b(create|alter|drop)\s+(table|policy|trigger|index|view|schema)\b/i);
    expect(code).not.toMatch(/cron\.|app_config|email_sandbox/i);
  });
  it("keeps live's parameter default on sync_resident_billing_flags (CREATE OR REPLACE cannot drop one: 42P13)", () => {
    const re = /create or replace function public\.sync_resident_billing_flags\(p_resident_id uuid default null\)/i;
    expect(mig).toMatch(re);
    expect(readFileSync(RB, "utf8")).toMatch(re);
  });
  it("the rollback restores the same six signatures", () => {
    const rb = readFileSync(RB, "utf8");
    for (const f of ["sync_resident_billing_flags", "ensure_mc_lt_billing_on_wrap", "save_insurance_mailing_address", "list_internal_chat_users"]) {
      expect(rb).toContain(`create or replace function public.${f}(`);
    }
    expect(rb).not.toContain("G access guard");
    expect(rb).toMatch(/grant execute on function public\.ensure_pay_periods\(integer\) to authenticated, service_role;/);
  });
});
