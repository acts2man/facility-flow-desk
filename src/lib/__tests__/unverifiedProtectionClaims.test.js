import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { changeTier } from "../../../infra/agent/lib/policy.mjs";

const MIG = path.join(
  process.cwd(),
  "supabase/migrations/20261202060000_unverified_protection_claims.sql",
);
const SQL = fs.readFileSync(MIG, "utf8");

describe("unverified plan-time protection claims", () => {
  it("still refuses a COMPUTED finding (the GitHub Actions policy check)", () => {
    // policy_state = 'protected' is written only by the Actions check branch
    // of the webhook (20261113210000), i.e. computed from the real diff.
    expect(SQL).toMatch(/x\.policy_state = 'protected'/);
    expect(SQL).toMatch(/COMPUTED protected-code finding/);
  });

  it("still refuses a finding attached to a real pull-request diff", () => {
    expect(SQL).toMatch(/x\.protected_review_required and x\.pr_number is not null/);
  });

  it("treats the plan-time triple as unverified, matching migration 20261130162657", () => {
    // Same triple that the resume path already uses to mean "unverified claim".
    expect(SQL).toMatch(
      /protected_review_required\s*\n?\s*and\s+(x\.)?policy_state = 'none'\s*\n?\s*and\s+(x\.)?pr_number is null/,
    );
    const resume = fs.readFileSync(
      path.join(
        process.cwd(),
        "supabase/migrations/20261130162657_ai_developer_resume_reviewed_report_work.sql",
      ),
      "utf8",
    );
    expect(resume).toMatch(
      /protected_review_required and l\.policy_state = 'none' and l\.pr_number is null/,
    );
  });

  it("keeps the assessment's own protected_area as a hard refusal", () => {
    expect(SQL).toMatch(/a\.protected_area then/);
    expect(SQL).toMatch(/reassess instead/);
  });

  it("keeps the administrator / server-side gate and the reason requirement", () => {
    expect(SQL).toMatch(/ai_developer_is_admin\(\) is not true/);
    expect(SQL).toMatch(/auth\.role\(\), ''\) <> 'service_role'/);
    expect(SQL).toMatch(/session_user not in \('postgres', 'supabase_admin'\)/);
    expect(SQL).toMatch(/not between 20 and 500/);
  });

  it("lowers the sticky-thread guard for exactly one statement", () => {
    const on = SQL.indexOf("'app.ai_dev_protection_recheck', 'on'");
    const off = SQL.indexOf("'app.ai_dev_protection_recheck', ''");
    expect(on).toBeGreaterThan(-1);
    expect(off).toBeGreaterThan(on);
    // Exactly one UPDATE of the thread between raising and lowering the flag.
    const between = SQL.slice(on, off);
    expect(between.match(/update public\.ai_developer_thread/g)).toHaveLength(1);
  });

  it("revokes PUBLIC and anon on the replaced definer function", () => {
    expect(SQL).toMatch(/revoke all on function public\.ai_dev_clear_stale_protection\(uuid, text\) from public, anon/);
  });

  it("the file TKT-01060 was blocked over is genuinely open tier", () => {
    // The claim that stopped the work was that this file is protected.
    expect(changeTier("supabase/functions/crm-send-messages/index.ts")).toBe("open");
  });

  it("does not weaken the policy itself: billing and CI paths stay blocked", () => {
    expect(changeTier("supabase/functions-snapshot/run_recurring_billing.sql")).toBe("blocked");
    expect(changeTier(".github/workflows/care-hub-pr.yml")).toBe("blocked");
    expect(changeTier("infra/agent/lib/policy.mjs")).toBe("blocked");
    expect(changeTier("src/lib/permissions.js")).not.toBe("open");
  });
});
