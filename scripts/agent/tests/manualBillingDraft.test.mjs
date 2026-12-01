import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePatch, protectedReason } from "../../../infra/agent/lib/policy.mjs";
import { classifyChange } from "../lib/releasePolicy.mjs";

const manualPaths = [
  "src/components/billing/PostPaymentSplitDialog.jsx",
  "src/lib/pniCashPosting.js",
  "src/lib/__tests__/pniCashPosting.test.js",
];

test("manual posting may be proposed and cannot be automatically released", () => {
  const files = manualPaths.map((filename) => ({ filename, status: "modified" }));
  const testPath = manualPaths[2];
  const old = 'test("first case", () => assert.equal(1, 1));';
  const next = old + '\ntest("second case", () => assert.equal(2, 2));';
  const patch = evaluatePatch({
    files, task: { allowed_paths: manualPaths, modifiable_tests: [testPath] },
    testContents: { [testPath]: { old, next } },
  });
  assert.equal(patch.ok, true);
  const release = classifyChange(files, { frontend: { allowlist: manualPaths } });
  assert.equal(release.category, null);
  assert.deepEqual(release.blockers.map(({ code }) => code), manualPaths.map(() => "MANUAL_BILLING_REVIEW"));
});

test("automatic billing, shared financial logic, permissions and agent controls remain protected", () => {
  for (const path of [
    "supabase/functions-snapshot/run_recurring_billing.sql",
    "supabase/functions/triggerCatchUpOnProfileCreate/index.ts",
    "src/components/billing/ManualRecurringBillingTrigger.jsx",
    "src/lib/applyDepositAcrossInvoices.js",
    "src/lib/pniDepositState.js",
    "src/lib/PNICASHPOSTING.js",
    // src/lib/permissions.js was here. Owner decision 2026-12-01: only resident
    // billing, the agent's own rules and secrets stop an assignment, so the
    // permission map is ordinary work again. Its stand-in below keeps a
    // billing-core case in this list.
    "src/components/billing/ChangePayerDialog.jsx",
    "infra/agent/lib/policy.mjs",
    ".github/workflows/care-hub-pr.yml",
  ]) assert.ok(protectedReason(path), path);
});
