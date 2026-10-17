// Pay link "save email" → the resident's private-pay billing profile
// (Troy, 2026-10-17). Pins both sides:
//   * the client reads has_private_pay_profile / email_save_blocked, and
//   * the SQL saves ONLY to billing_contact_email on the chosen private-pay
//     profile, never to resident.responsible_party_email, never creates a
//     profile, and treats an invalid address on file as blank.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { fetchPniPayLink } from "@/lib/pniPayLink";

const fakeClient = (data) => ({ functions: { invoke: async () => ({ data }) } });
const OK = { eligible: true, token: "t", url: "https://sacseniorcarecrm.com/pay-pni/t", resident_name: "A B", owed: 10 };

describe("fetchPniPayLink — private-pay profile fields", () => {
  it("has_private_pay_profile:false → hasPrivatePayProfile false", async () => {
    const r = await fetchPniPayLink(fakeClient({ ...OK, has_private_pay_profile: false, needs_email: false }), "r1");
    expect(r.ok).toBe(true);
    expect(r.hasPrivatePayProfile).toBe(false);
    expect(r.needsEmail).toBe(false);
  });
  it("an older RPC without the field is not called 'no profile'", async () => {
    const r = await fetchPniPayLink(fakeClient({ ...OK }), "r1");
    expect(r.hasPrivatePayProfile).toBe(true);
    expect(r.emailSaveBlocked).toBe(null);
  });
  it("passes email_save_blocked through", async () => {
    const r = await fetchPniPayLink(fakeClient({ ...OK, has_private_pay_profile: false, email_save_blocked: "no_private_pay_profile" }), "r1", "x@y.co");
    expect(r.emailSaveBlocked).toBe("no_private_pay_profile");
    expect(r.emailSaved).toBe(false);
  });
});

const migDir = join(__dirname, "..", "..", "..", "supabase", "migrations");
const files = readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort();
const defining = files.filter((f) =>
  /create\s+or\s+replace\s+function\s+public\.get_pni_pay_link\s*\(/i.test(readFileSync(join(migDir, f), "utf8")),
);
const latest = defining.length ? readFileSync(join(migDir, defining[defining.length - 1]), "utf8") : "";
const sql = latest.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").toLowerCase();

describe("get_pni_pay_link (latest migration) — save target", () => {
  it("the latest definition is the private-pay-profile one", () => {
    expect(defining[defining.length - 1]).toMatch(/pni_pay_link_saves_email_to_private_pay_profile\.sql$/);
  });
  it("picks the profile with pni_recipient_profile_id (same rule as the PNI recipient)", () => {
    expect(sql).toContain("v_profile_id := public.pni_recipient_profile_id(p_resident_id)");
  });
  it("writes billing_contact_email on that one profile only", () => {
    expect(sql).toContain("update billing_profile set billing_contact_email = v_new_email where id = v_profile_id");
    expect((sql.match(/update /g) || []).length).toBe(1);
  });
  it("never writes resident.responsible_party_email", () => {
    expect(sql).not.toMatch(/update\s+resident/);
    expect(sql).not.toContain("responsible_party_email");
  });
  it("never creates a billing profile", () => {
    expect(sql).not.toMatch(/insert\s+into\s+billing_profile/);
  });
  it("no profile → nothing saved, the response says so", () => {
    expect(sql).toContain("if v_profile_id is null then v_save_blocked := 'no_private_pay_profile'");
    expect(sql).toContain("'has_private_pay_profile', (v_profile_id is not null)");
  });
  it("an invalid address on file counts as blank, so the popover asks", () => {
    expect(sql).toContain("v_email := case when public.pni_is_valid_email(v_row.recipient_email) then btrim(v_row.recipient_email) end");
    expect(sql).toContain("'needs_email', (v_email is null and v_profile_id is not null)");
  });
  it("a typed address must pass pni_is_valid_email", () => {
    expect(sql).toContain("if not public.pni_is_valid_email(v_new_email) then");
  });
  it("grants: PUBLIC and anon revoked, authenticated + service_role only", () => {
    expect(sql).toContain("revoke all on function public.get_pni_pay_link(uuid, text) from public, anon");
    expect(sql).toContain("grant execute on function public.get_pni_pay_link(uuid, text) to authenticated, service_role");
  });
});
