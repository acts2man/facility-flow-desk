// Holds the client and migration 20261123034500 to one contract.
//
// The failure this exists to catch: someone adds a column to the view (or to
// the client's field list) without the other side, or points Dashboard /
// SystemHealth back at the base table, quietly restoring the leak where every
// signed-in seat read all seventy billing_profile columns.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  BILLING_PROFILE_OPERATIONAL_KEY,
  BILLING_PROFILE_OPERATIONAL_FIELDS,
  isMissingRelationError,
} from "@/lib/billingProfileOperational";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIGRATION = "supabase/migrations/20261123034500_billing_profile_limited_read.sql";
const sql = read(MIGRATION);

describe("billing-profile limited read interface", () => {
  it("the view projects exactly the fields the client declares", () => {
    const body = sql.slice(
      sql.indexOf("create or replace view public.billing_profile_operational"),
      sql.indexOf("comment on view public.billing_profile_operational"),
    );
    const projected = [...body.matchAll(/^\s*bp\.([a-z_]+),?$/gm)].map((m) => m[1]);
    expect(projected.sort()).toEqual([...BILLING_PROFILE_OPERATIONAL_FIELDS].sort());
  });

  it("the view carries no rate, contact, exception, LOA or note column", () => {
    for (const field of BILLING_PROFILE_OPERATIONAL_FIELDS) {
      expect(field).not.toMatch(
        /rate|amount|email|phone|contact|loa|exception|note|purchase_order|payer_name/,
      );
    }
  });

  it("every field the two pages' alerts read is in the view", () => {
    // Measured from the call sites, not assumed: Dashboard's recuperative alert
    // and missing-profile alert, calcRecuperativeStatus / calcRecuperativeDays,
    // and getPendingActivationResidents.
    for (const needed of [
      "id",
      "resident_id",
      "status",
      "billing_active",
      "billing_type",
      "start_date",
      "recoup_start_date",
      "recoup_override",
    ]) {
      expect(BILLING_PROFILE_OPERATIONAL_FIELDS).toContain(needed);
    }
  });

  it("the query key is NESTED under the shared key, so billing saves still invalidate it", () => {
    expect(BILLING_PROFILE_OPERATIONAL_KEY[0]).toBe("all-billing-profiles");
    expect(BILLING_PROFILE_OPERATIONAL_KEY.length).toBe(2);
  });

  it("the key is not the bare shared key, which other pages fill with full rows", () => {
    expect(BILLING_PROFILE_OPERATIONAL_KEY).not.toEqual(["all-billing-profiles"]);
  });

  it.each(["src/pages/Dashboard.jsx", "src/pages/SystemHealth.jsx"])(
    "%s reads the view and no longer lists the base table",
    (file) => {
      const src = read(file);
      expect(src).toContain("fetchOperationalBillingProfiles");
      expect(src).not.toMatch(/entities\.BillingProfile\s*[?.]*\.\s*(list|filter)/);
    },
  );

  it("the only call site is the dedicated api module", () => {
    expect(read("src/lib/billingProfileOperationalApi.js")).toContain(
      "entities.BillingProfileOperational.list()",
    );
  });

  it("the adapter registers the view as readable", () => {
    expect(read("src/api/supabaseEntities.js")).toContain('"billing_profile_operational"');
  });

  it("the migration gates reads on a SEPARATE function from the write gate", () => {
    expect(sql).toMatch(/create or replace function public\.can_read_billing_data/);
    expect(sql).toMatch(/can_read_billing_data\(\)/);
    // and revokes the default PUBLIC grant, as the definer guard requires
    expect(sql).toMatch(/revoke all on function public\.can_read_billing_data\(\) from public, anon/);
  });

  it("the migration narrows billing_profile and payer_alias, and leaves accounting_invoice open", () => {
    const loop = sql.slice(sql.indexOf("do $policies$"));
    expect(loop).toContain("'billing_profile', 'payer_alias'");
    expect(loop).not.toContain("accounting_invoice");
  });

  it("the migration does not touch the write policies from 20261123033000", () => {
    expect(sql).not.toMatch(/drop policy[^\n]*_(insert|update|delete)_billing_writer/);
  });

  it("the view is not security_invoker, so a gated seat can still read it", () => {
    expect(sql).toMatch(/security_invoker\s*=\s*false/);
  });

  it("the view is a pure projection with no row filter, so alert counts do not move", () => {
    const body = sql.slice(
      sql.indexOf("create or replace view public.billing_profile_operational"),
      sql.indexOf("comment on view public.billing_profile_operational"),
    );
    expect(body).not.toMatch(/\bwhere\b/i);
  });
});

// The deploy-ordering hazard CLAUDE.md section 11 names: Netlify publishes the
// frontend and Supabase applies the migration on the same merge, in no
// guaranteed order. Dashboard's read is unconditional, so a throw here is every
// seat's landing page.
describe("the view read tolerates the migration not having landed yet", () => {
  it.each([
    ["PostgREST schema-cache miss", { code: "PGRST205" }],
    ["Postgres undefined_table", { code: "42P01" }],
    ["a bare 404", { status: 404 }],
    ["a message naming the relation", { message: 'relation "x" does not exist' }],
    ["a schema-cache message", { message: "Could not find the table in the schema cache" }],
  ])("treats %s as a missing relation", (_label, error) => {
    expect(isMissingRelationError(error)).toBe(true);
  });

  it.each([
    ["a permission error", { code: "42501", message: "permission denied" }],
    ["a network error", { message: "Failed to fetch" }],
    ["no error", null],
  ])("does NOT swallow %s", (_label, error) => {
    expect(isMissingRelationError(error)).toBe(false);
  });

  it("the fallback reads the base table, which is what these pages read today", () => {
    const src = read("src/lib/billingProfileOperationalApi.js");
    expect(src).toContain("entities.BillingProfile.list()");
    // and only as a fallback -- the view is still the first choice
    expect(src.indexOf("BillingProfileOperational.list()")).toBeLessThan(
      src.indexOf("entities.BillingProfile.list()"),
    );
  });
});
