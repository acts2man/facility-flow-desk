// A login that may not write billing_contact (PR #1209) must still be able to save a billing profile.
//
//   1. canWriteBillingContacts(): Team Lead and placement agent cannot, the finance seats can. Checked on the real live seat
//      shapes (roles, extra roles and tab grants as read from live 2026-11-26) and against the migration text, so the client
//      copy cannot drift from can_use_billing_money_tables().
//   2. resolveContactForProfile(): a refused (or failed) directory create returns "no link + a notice" instead of throwing.
//   3. The form is wired to both (source checks), because a correct helper that the form does not call protects nobody.
//   4. The directory page's error title says "Update" when editing.
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";
import {
  canWriteBillingContacts,
  MONEY_PRIMARY_ROLES,
  MONEY_ANY_ROLES,
  MONEY_TAB_EXACT,
  MONEY_TAB_PREFIX,
} from "@/lib/billingContactWriteAccess";
import {
  resolveContactForProfile,
  directoryNotSavedMessage,
  DIRECTORY_NOT_SAVED_TITLE,
} from "@/lib/billingContactSave";

const root = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

// --- real seat shapes (live 2026-11-26) -------------------------------------------------------------------------------
const TEAM_LEAD = {
  functionalRole: "compliance_manager", platformRole: "user", additionalRoles: [],
  tabAccess: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"],
};
const PLACEMENT_AGENT = { functionalRole: "placement_agent", platformRole: "user", additionalRoles: [], tabAccess: [] };
const ACCOUNTING_MANAGER = {
  functionalRole: "accounting_manager", platformRole: "user", additionalRoles: ["resident_services_coordinator", "placement_agent"],
  tabAccess: ["Facilities:care-homes", "Facilities:bed-lease", "Facilities:partner-facilities"],
};
const APP_MANAGER = { functionalRole: "app_manager", platformRole: "admin", additionalRoles: [], tabAccess: [] };
const EXEC_DIRECTOR = { functionalRole: "executive_director", platformRole: "admin", additionalRoles: ["operations", "resident_services_coordinator"], tabAccess: [] };
const OFFICE_MANAGER = {
  functionalRole: "office_manager", platformRole: "user", additionalRoles: ["resident_services_coordinator", "placement_agent", "accounting_manager"],
  tabAccess: ["Facilities:bed-lease", "Facilities:care-homes", "Facilities:partner-facilities", "Workforce"],
};

describe("canWriteBillingContacts: who sees the Save to Directory checkbox", () => {
  it("Team Lead and placement agent cannot", () => {
    expect(canWriteBillingContacts(TEAM_LEAD)).toBe(false);
    expect(canWriteBillingContacts(PLACEMENT_AGENT)).toBe(false);
  });

  it("the four finance seats can", () => {
    for (const seat of [ACCOUNTING_MANAGER, APP_MANAGER, EXEC_DIRECTOR, OFFICE_MANAGER]) {
      expect(canWriteBillingContacts(seat)).toBe(true);
    }
  });

  it("other seats without a finance route cannot", () => {
    for (const role of ["home_director", "home_admin", "caregiver", "it_department", "care_home_director", "operations"]) {
      expect(canWriteBillingContacts({ functionalRole: role, platformRole: "user" })).toBe(false);
    }
    expect(canWriteBillingContacts({})).toBe(false);
    expect(canWriteBillingContacts()).toBe(false);
  });

  it("a Team Lead or placement agent who ALSO holds a finance route can (same as the database)", () => {
    expect(canWriteBillingContacts({ ...TEAM_LEAD, tabAccess: [...TEAM_LEAD.tabAccess, "Finance"] })).toBe(true);
    expect(canWriteBillingContacts({ ...TEAM_LEAD, tabAccess: ["Bank Activity:Transactions"] })).toBe(true);
    expect(canWriteBillingContacts({ ...PLACEMENT_AGENT, additionalRoles: ["accounting_manager"] })).toBe(true);
    expect(canWriteBillingContacts({ ...PLACEMENT_AGENT, additionalRoles: ["resident_services_coordinator"] })).toBe(true);
    expect(canWriteBillingContacts({ ...TEAM_LEAD, departments: ["accounting"] })).toBe(true);
    expect(canWriteBillingContacts({ ...TEAM_LEAD, department: "accounting" })).toBe(true);
    expect(canWriteBillingContacts({ ...TEAM_LEAD, platformRole: "admin" })).toBe(true);
  });

  it("blanket roles only count as the PRIMARY role, never as an additional role", () => {
    for (const r of MONEY_PRIMARY_ROLES) {
      expect(canWriteBillingContacts({ functionalRole: "placement_agent", additionalRoles: [r] })).toBe(false);
    }
  });

  it("a tab that only looks similar does not count", () => {
    expect(canWriteBillingContacts({ functionalRole: "placement_agent", tabAccess: ["Finances", "Bank", "Reports", "Billing", "Setup"] })).toBe(false);
  });

  it("odd shapes never throw and never grant", () => {
    expect(canWriteBillingContacts({ functionalRole: "placement_agent", additionalRoles: null, tabAccess: undefined, departments: "accounting" })).toBe(false);
    expect(canWriteBillingContacts({ functionalRole: "placement_agent", tabAccess: [null, 3, {}] })).toBe(false);
  });
});

describe("the client gate is the database gate (read from the migration text)", () => {
  // The function body as merged by #1199 and read from live 2026-11-27 (it is byte-for-byte the live definition).
  const sql = read("supabase/migrations/20261126015100_rls_ops_safe_now.sql");
  const body = sql.slice(sql.indexOf("create or replace function public.can_use_billing_money_tables"));
  const fnBody = body.slice(0, body.indexOf("$fn$;", body.indexOf("$fn$") + 4));
  const list = (re) => {
    const m = re.exec(fnBody);
    expect(m, `pattern not found in the migration: ${re}`).toBeTruthy();
    return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
  };

  it("primary roles", () => {
    expect(list(/normalize_role\(fa\.assigned_role\) in \(([^)]*)\)\s*(?:--[^\n]*\n\s*)*or normalize_role\(fa\.assigned_role\) in \('accounting_manager'/i).sort())
      .toEqual([...MONEY_PRIMARY_ROLES].sort());
  });

  it("roles that count as primary OR additional", () => {
    expect(list(/or normalize_role\(fa\.assigned_role\) in \(([^)]*)\)\s*\n\s*or coalesce/i).sort()).toEqual([...MONEY_ANY_ROLES].sort());
    expect(list(/additional_roles, '\[\]'::jsonb\) \?\| array\[([^\]]*)\]/i).sort()).toEqual([...MONEY_ANY_ROLES].sort());
  });

  it("tab grants", () => {
    expect(fnBody).toContain(`tok = '${MONEY_TAB_EXACT}'`);
    expect(fnBody).toContain(`tok like '${MONEY_TAB_PREFIX}%'`);
  });

  it("the Team Lead role is not in any role list of the database rule", () => {
    const lists = fnBody.split("\n").filter((l) => /in \(|array\[/.test(l) && !l.trim().startsWith("--"));
    expect(lists.join("\n")).not.toMatch(/compliance_manager|placement_agent/);
  });
});

// --- the save step ----------------------------------------------------------------------------------------------------
const form = (over = {}) => ({
  billing_contact_id: "", billing_contact_name: "Dana Fiduciary", billing_contact_email: " Dana@Example.com ",
  billing_contact_type: "fiduciary", billing_contact_phone: " 555-0100 ", ...over,
});
const api = (over = {}) => ({
  list: vi.fn(async () => []),
  create: vi.fn(async (p) => ({ id: "new-contact-id", ...p })),
  ...over,
});
const RLS_REFUSAL = Object.assign(new Error('new row violates row-level security policy for table "billing_contact"'), { code: "42501" });

describe("resolveContactForProfile: the directory step can never lose the profile", () => {
  it("a REFUSED create returns no link and a notice; it does not throw", async () => {
    const contactApi = api({ create: vi.fn(async () => { throw RLS_REFUSAL; }) });
    const r = await resolveContactForProfile({ data: form(), saveToDirectory: true, contactApi });
    expect(r.contactId).toBeNull();
    expect(r.created).toBe(false);
    expect(r.notice.title).toBe(DIRECTORY_NOT_SAVED_TITLE);
    expect(r.error).toBe(RLS_REFUSAL);
    expect(contactApi.create).toHaveBeenCalledTimes(1);
  });

  it("the notice is plain words: names the contact, says the profile saved, no codes or database text", async () => {
    const contactApi = api({ create: vi.fn(async () => { throw RLS_REFUSAL; }) });
    const { notice } = await resolveContactForProfile({ data: form(), saveToDirectory: true, contactApi });
    expect(notice.description).toContain('"Dana Fiduciary"');
    expect(notice.description).toMatch(/billing profile was saved/i);
    expect(notice.description).toMatch(/not added to the Billing Contact Directory/i);
    expect(notice.description).toMatch(/name and email you typed are saved on this profile/i);
    expect(notice.description).not.toMatch(/42501|row-level|violates|policy|rls|exception/i);
    expect(directoryNotSavedMessage("")).toContain("the contact");
  });

  it("ANY failure counts: a failed list, a network error, a thrown non-Error", async () => {
    for (const bad of [new TypeError("Failed to fetch"), "boom", { code: "PGRST116" }, undefined]) {
      const listFails = await resolveContactForProfile({ data: form(), saveToDirectory: true, contactApi: api({ list: vi.fn(async () => { throw bad; }) }) });
      expect(listFails.contactId).toBeNull();
      expect(listFails.notice).toBeTruthy();
      const createFails = await resolveContactForProfile({ data: form(), saveToDirectory: true, contactApi: api({ create: vi.fn(async () => { throw bad; }) }) });
      expect(createFails.contactId).toBeNull();
      expect(createFails.notice).toBeTruthy();
    }
    // a create that "succeeds" with nothing back is also a failure of the step, not of the profile
    const empty = await resolveContactForProfile({ data: form(), saveToDirectory: true, contactApi: api({ create: vi.fn(async () => undefined) }) });
    expect(empty.contactId).toBeNull();
    expect(empty.notice).toBeTruthy();
  });

  it("success: creates once with the typed values, normalised, and links the new contact", async () => {
    const contactApi = api();
    const r = await resolveContactForProfile({ data: form(), saveToDirectory: true, contactApi });
    expect(r).toMatchObject({ contactId: "new-contact-id", created: true, notice: null, attempted: true });
    expect(contactApi.create).toHaveBeenCalledWith({
      name: "Dana Fiduciary", type: "fiduciary", email: "dana@example.com", phone: "555-0100", status: "active",
    });
  });

  it("an existing contact is REUSED with no write: same email, or same name + type", async () => {
    const byEmail = api({ list: vi.fn(async () => [{ id: "e1", name: "Someone Else", type: "family", email: "DANA@example.com" }]) });
    const a = await resolveContactForProfile({ data: form(), saveToDirectory: true, contactApi: byEmail });
    expect(a).toMatchObject({ contactId: "e1", created: false, notice: null });
    expect(byEmail.create).not.toHaveBeenCalled();

    const byName = api({ list: vi.fn(async () => [{ id: "n1", name: "  dana FIDUCIARY ", type: "fiduciary", email: "other@x.com" }]) });
    const b = await resolveContactForProfile({ data: form({ billing_contact_email: "" }), saveToDirectory: true, contactApi: byName });
    expect(b).toMatchObject({ contactId: "n1", created: false });
    expect(b.reusedExisting.id).toBe("n1");
    expect(byName.create).not.toHaveBeenCalled();

    // same name but a different type is a different contact
    const diffType = api({ list: vi.fn(async () => [{ id: "n2", name: "Dana Fiduciary", type: "family" }]) });
    const c = await resolveContactForProfile({ data: form({ billing_contact_email: "" }), saveToDirectory: true, contactApi: diffType });
    expect(c.created).toBe(true);
  });

  it("checkbox off, no name, or an already-linked contact: the directory is not touched", async () => {
    for (const [data, flag] of [[form(), false], [form({ billing_contact_name: "" }), true], [form({ billing_contact_id: "linked-1" }), true]]) {
      const contactApi = api();
      const r = await resolveContactForProfile({ data, saveToDirectory: flag, contactApi });
      expect(contactApi.list).not.toHaveBeenCalled();
      expect(contactApi.create).not.toHaveBeenCalled();
      expect(r.attempted).toBe(false);
      expect(r.notice).toBeNull();
      expect(r.contactId).toBe(data.billing_contact_id || null);
    }
  });
});

// --- the form is wired to both -----------------------------------------------------------------------------------------
describe("BillingProfileSection and the selector are wired to the gate and the fallback", () => {
  const section = read("src/components/billing/BillingProfileSection.jsx");
  const selector = read("src/components/billing/BillingContactSelector.jsx");

  it("the form saves the directory contact only through resolveContactForProfile (no inline create that can abort the save)", () => {
    expect(section).toContain('from "@/lib/billingContactSave"');
    expect(section).toMatch(/await resolveContactForProfile\(\{/);
    expect(section).not.toMatch(/BillingContact\.create\([^)]*\)\s*;?\s*\n\s*console\.log\("\[BillingProfileSection\] ✓/);
    // the only BillingContact.create left is the adapter handed to the helper
    expect(section.match(/BillingContact\.create/g)).toHaveLength(1);
    expect(section).toMatch(/create: \(payload\) => base44\.entities\.BillingContact\.create\(payload\)/);
  });

  it("the profile is saved even when the notice is set: the notice is stored, not thrown, and shown only after the save", () => {
    const mutation = section.slice(section.indexOf("const contactResult = await resolveContactForProfile"));
    expect(mutation).toMatch(/directoryNoticeRef\.current = contactResult\.notice/);
    expect(mutation.slice(0, mutation.indexOf("billing_contact_id: contactId || null"))).not.toMatch(/throw /);
    expect(section).toMatch(/billing_contact_id: contactId \|\| null/);
    const onSuccess = section.slice(section.indexOf('toast({ title: editing ? "Profile updated" : "Profile added" });'));
    expect(onSuccess.slice(0, 400)).toMatch(/directoryNoticeRef\.current\.title/);
  });

  it("the checkbox gate is built from the REAL login, not the 'view as' identity", () => {
    expect(section).toContain("canWriteBillingContacts({");
    expect(section).toMatch(/functionalRole: actualFunctionalRole/);
    expect(section).toMatch(/additionalRoles: actualAdditionalRoles/);
    expect(section).toMatch(/platformRole: actualUser\?\.role/);
    expect(section).toMatch(/tabAccess: actualUser\?\.tab_access/);
    expect(section).toMatch(/<BillingContactSelector\s+canSaveToDirectory=\{canSaveToDirectory\}/);
  });

  it("the selector hides the checkbox unless told otherwise, and defaults to hidden", () => {
    expect(selector).toMatch(/canSaveToDirectory = false/);
    const gated = selector.slice(selector.indexOf("{canSaveToDirectory && ("));
    expect(gated.indexOf('id="save_to_dir"')).toBeGreaterThan(-1);
    expect(gated.indexOf('id="save_to_dir"')).toBeLessThan(gated.indexOf("</>"));
  });
});

describe("BillingContactDirectory error title", () => {
  const page = read("src/pages/BillingContactDirectory.jsx");
  it("says Update when editing and Add when adding", () => {
    expect(page).toContain('title: editing ? "Cannot Update Contact" : "Cannot Add Contact"');
    expect(page).not.toMatch(/toast\(\{ title: "Cannot Add Contact"/);
  });
});
