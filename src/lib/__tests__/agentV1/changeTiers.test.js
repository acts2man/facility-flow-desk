// The two-tier stop line (owner decision, 2026-12-01).
//
// Before this, protection asked one question - may the agent touch this file? -
// and every answer but "yes" ended the work and sent a decision back to the
// owner. A ticket that needed a permission change died as a question instead of
// arriving as a reviewable pull request.
//
// Now there are three answers, and this file is the contract:
//
//   blocked - the agent must not write it at all
//   review  - the agent writes it; the release gate holds it for a human merge
//   open    - full autonomy, through to production
//
// Each case names WHY, because the line between blocked and review is not
// "how scary is this file" - it is whether a human reading the diff before the
// merge is actually a control. Where the change executes before anyone reads
// it (CI installs and builds, git plumbing that hides a diff), a later merge
// is no protection at all, so those are blocked rather than review.
import { describe, it, expect } from "vitest";
import { changeTier, protectedReason, reviewReason } from "../../../../infra/agent/lib/policy.mjs";
import { classifyChange } from "../../../../scripts/agent/lib/releasePolicy.mjs";

const BLOCKED = [
  ["src/lib/computeNextInvoiceDate.js", "decides when a resident's next invoice falls due"],
  ["src/components/billing/ChangePayerDialog.jsx", "changes which payer a resident is billed under"],
  ["src/components/billing/InvoiceList.jsx", "updates and deletes invoices"],
  ["supabase/functions/triggerCatchUpOnProfileCreate/index.ts", "fires catch-up invoicing"],
  ["scripts/agent/hooks/guard.mjs", "the agent's own guard: it could delete the billing stop mid-run"],
  [".github/workflows/care-hub-pr.yml", "the workflow that runs the checks"],
  ["CLAUDE.md", "the rules the agent is told to follow"],
  ["src/pages/AIDeveloper.jsx", "the agent's own switches"],
  [".env.production", "a secret is disclosed on push, merged or not"],
  ["deploy/key.pem", "same: disclosure is not undone by a revert"],
  ["package.json", "npm ci runs install scripts on the PR branch, before anyone reads the diff"],
  ["package-lock.json", "same"],
  ["vite.config.js", "executes at build time in CI, before review"],
  ["eslint.config.js", "same"],
  ["src/lib/.gitattributes", "can mark a path binary so its diff is never rendered"],
  ["a/b/.gitignore", "can keep a file out of the change set entirely"],
];

const REVIEW = [
  ["src/lib/permissions.js", "who may do what"],
  ["src/lib/authHelpers.js", "who the caller is"],
  ["src/lib/AuthContext.jsx", "impersonation state"],
  ["src/lib/financeAccess.js", "an access decision"],
  ["src/pages/Login.jsx", "sign-in"],
  ["src/AuthenticatedRoutes.jsx", "the route gate"],
  ["src/components/MfaEnrollment.jsx", "MFA"],
  ["src/components/ViewAsPicker.jsx", "view as"],
  ["src/lib/residentSsn.js", "resident SSNs"],
  ["src/lib/pinLockedDocsApi.js", "PIN-locked documents"],
  ["src/api/supabaseEntities.js", "how every query is made"],
  ["public/sw.js", "served to every browser"],
  ["netlify.toml", "deploy-time config: takes effect only once merged"],
];

const OPEN = [
  ["src/pages/Payments.jsx", "a screen"],
  ["src/pages/CheckRegister.jsx", "a screen"],
  ["src/components/finance/InsuranceReport.jsx", "a report"],
  ["src/lib/insuranceCarrierFilter.js", "a filter helper"],
  ["src/components/collections/Queue.jsx", "a queue screen"],
  ["src/components/payroll/Run.jsx", "payroll is not resident billing"],
  ["src/lib/invoiceFormatting.js", "formatting only"],
  ["src/lib/pricing.js", "a money-ish NAME with no billing effect"],
  // Writes an invoice ROW, but no billing COLUMN. TKT-01054 is why: the agent
  // implemented "add a billing email to an existing invoice", then reverted it
  // and asked for approval, because the file was on the list. Adding an email
  // to an invoice that already exists cannot start, stop or alter billing.
  ["src/components/invoice/InvoiceDeliveryActions.jsx", "writes delivery_status and delivered_at, never a total"],
  ["src/components/billing/InvoiceAttachmentsButton.jsx", "writes attachment_urls only"],
  // OWNER DECISION 2026-12-02: a migration is OPEN. Adding a feature usually
  // needs a column, a table or a function, and holding every one of those for
  // approval stopped most tickets being finished at all (TKT-01027, 01039,
  // 01056 and 01060 each stalled on exactly that). What a migration DOES is
  // still held, read from its own text at the release gate: a billing object
  // makes it FILE_PROTECTED, destructive DDL makes it
  // DESTRUCTIVE_SCHEMA_CHANGE -- both asserted below. And schema still only
  // reaches production when a person merges, which no tier can change.
  ["supabase/migrations/20260101000000_x.sql", "a migration: additive schema is ordinary feature work"],
  ["supabase/tests/foo/01_rollback_test.sql", "its proof travels with it"],
];

describe("the two-tier stop line", () => {
  it.each(BLOCKED)("blocks %s (%s)", (path) => {
    expect(changeTier(path), path).toBe("blocked");
    expect(protectedReason(path), path).not.toBeNull();
  });

  it.each(REVIEW)("lets the agent implement %s, held for a person (%s)", (path) => {
    expect(changeTier(path), path).toBe("review");
    expect(protectedReason(path), path).toBeNull();
    // One review rule remains: the oversight controls. Schema left this tier on
    // 2026-12-02 and is governed by content at the release gate instead.
    expect(reviewReason(path)?.rule, path).toBe("oversight-control");
  });

  it("names the review rule it used, so a refusal says which bucket", () => {
    expect(reviewReason("src/lib/permissions.js")?.rule).toBe("oversight-control");
    // A migration is no longer review tier at all.
    expect(reviewReason("supabase/migrations/20260101000000_x.sql")).toBeNull();
  });

  it.each(OPEN)("gives %s full autonomy (%s)", (path) => {
    expect(changeTier(path), path).toBe("open");
    expect(protectedReason(path), path).toBeNull();
    expect(reviewReason(path), path).toBeNull();
  });

  it("a path is never both blocked and review, and the tier always agrees with the reasons", () => {
    for (const [path] of [...BLOCKED, ...REVIEW, ...OPEN]) {
      const blocked = !!protectedReason(path);
      const review = !!reviewReason(path);
      expect(blocked && review, `${path} is in both lists`).toBe(false);
      expect(changeTier(path)).toBe(blocked ? "blocked" : review ? "review" : "open");
    }
  });
});

// The whole point: "the agent may write it" must not become "the agent may ship it".
describe("the release gate enforces the tiers", () => {
  const cfg = { frontend: { allowlist: ["src/**/*.jsx", "src/**/*.js"] } };
  const file = (filename) => ({ filename, status: "modified", additions: 1, deletions: 0, patch: "+const x = 1;" });
  const codes = (f) => classifyChange([file(f)], cfg).blockers.map((b) => b.code);

  it("holds every review-tier file for a human merge, and says so", () => {
    for (const [path] of REVIEW.filter(([p]) => /\.(js|jsx)$/.test(p))) {
      expect(codes(path), path).toContain("HUMAN_MERGE_REQUIRED");
      expect(codes(path), path).not.toContain("FILE_PROTECTED");
    }
  });

  // The one migration that is NOT review tier, decided from its text because a
  // path cannot tell. This is what keeps "only billing stops it" true now that
  // the agent may write schema.
  it("holds a migration that touches billing, and releases one that does not", () => {
    const mig = (patch) => classifyChange([{ filename: "supabase/migrations/20261202060000_x.sql",
      status: "added", additions: 3, deletions: 0, patch }], cfg).blockers.map((b) => b.code);
    expect(mig("+alter table public.resident add column nickname text;")).toContain("HUMAN_MERGE_REQUIRED");
    for (const obj of ["accounting_invoice", "accounting_payment", "billing_profile", "payer_alias",
      "next_invoice_date", "claim_invoice_number"]) {
      expect(mig(`+alter table public.${obj} add column x text;`), obj).toContain("FILE_PROTECTED");
    }
    // the word alone is not the object
    expect(mig("+-- nothing to do with billing here\n+create table public.note (id int);")).toContain("HUMAN_MERGE_REQUIRED");
  });

  // Adding a feature needs schema. DESTROYING schema or rows is a different
  // act, and nothing checked for it until migrations became open tier -- so
  // this guard is the thing that has to exist in place of the old blanket hold.
  it("holds a destructive migration even though migrations are open tier", () => {
    const mig = (patch) => classifyChange([{ filename: "supabase/migrations/20261202060000_x.sql",
      status: "added", additions: 2, deletions: 0, patch }], cfg).blockers.map((b) => b.code);
    for (const sql of [
      "+drop table public.note_tag;",
      "+drop schema reporting cascade;",
      "+alter table public.note_tag drop column label;",
      "+drop type public.note_kind;",
      "+truncate public.note_tag;",
      "+delete from public.note_tag where id is not null;",
      "+alter table public.note_tag alter column amount type numeric;",
    ]) {
      expect(mig(sql), sql).toContain("DESTRUCTIVE_SCHEMA_CHANGE");
    }
    // Additive work is not destructive.
    expect(mig("+create table public.note_tag (id uuid primary key);")).not.toContain("DESTRUCTIVE_SCHEMA_CHANGE");
    // REMOVING a line that happens to contain a drop is not adding one.
    expect(mig("-drop table public.note_tag;\n+select 1;")).not.toContain("DESTRUCTIVE_SCHEMA_CHANGE");
    // Billing is checked first: a destructive billing migration reads as protected.
    expect(mig("+drop table public.accounting_invoice;")).toContain("FILE_PROTECTED");
  });

  // REGRESSION GUARD. The billing check used to hang off
  // `reviewReason(name).rule === "schema-change"`. Once migrations stopped
  // being review tier that condition could never be true again, which would
  // have silently un-held every billing migration -- the exact opposite of the
  // intent. It must key on the PATH.
  it("holds a billing migration even though reviewReason no longer fires for it", () => {
    const name = "supabase/migrations/20261202060000_x.sql";
    expect(reviewReason(name)).toBeNull();
    expect(changeTier(name)).toBe("open");
    const codesFor = classifyChange([{ filename: name, status: "added", additions: 1, deletions: 0,
      patch: "+alter table public.accounting_invoice add column x text;" }], cfg).blockers.map((b) => b.code);
    expect(codesFor).toContain("FILE_PROTECTED");
  });

  it("still refuses blocked files outright", () => {
    expect(codes("src/lib/computeNextInvoiceDate.js")).toContain("FILE_PROTECTED");
    expect(codes("src/lib/computeNextInvoiceDate.js")).not.toContain("HUMAN_MERGE_REQUIRED");
  });

  // The carve-out is only safe because the gate checks what the diff WRITES.
  it("holds a delivery-only file the moment it starts writing a billing field", () => {
    const D = "src/components/invoice/InvoiceDeliveryActions.jsx";
    const patched = (patch) => classifyChange([{ filename: D, status: "modified", additions: 1, deletions: 0, patch }], cfg)
      .blockers.map((b) => b.code);
    // the TKT-01054 change itself: delivery fields only
    expect(patched("+        delivery_email: email,\n+        last_edited_at: now,")).toEqual([]);
    // and the thing that would make it billing code
    for (const field of ["total", "balance", "amount_due", "period_start", "rate_amount", "invoice_number"]) {
      expect(patched(`+        ${field}: value,`), field).toContain("AUTOMATIC_BILLING_REVIEW");
    }

    // ...but an id passed BY NAME into an audit or query call is a read, not a
    // write. The first real change through this guard was refused because
    // logBillingAudit takes `resident_id: invoice.resident_id`; a guard that
    // fires on reading an id teaches people to ignore it.
    expect(patched("+        resident_id: invoice.resident_id,")).toEqual([]);
    expect(patched("+        entity_id: invoice.id, facility_id: invoice.facility_id,")).toEqual([]);
    // delivery_status is not status
    expect(patched("+        delivery_status: 'not_sent',")).toEqual([]);
    expect(patched("+        status: 'paid',")).toContain("AUTOMATIC_BILLING_REVIEW");
  });

  it("releases open work with no blocker at all", () => {
    for (const [path] of OPEN.filter(([p]) => /\.(js|jsx)$/.test(p))) {
      expect(codes(path), path).toEqual([]);
    }
  });
});
