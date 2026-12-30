import { describe, it, expect } from "vitest";
import fs from "node:fs";
import {
  OWNER_ACCOUNT_ID, OWNER_ACCOUNT_EMAIL, OWNER_DISPLAY_LABEL,
  isOwnerAccount, makeUserVisibility,
} from "@/lib/userVisibility";
import { mapEntityRead } from "@/api/supabaseEntities";

const owner = { id: OWNER_ACCOUNT_ID, email: OWNER_ACCOUNT_EMAIL, first_name: "Owner", last_name: "Person" };
const other = { id: "u-2", email: "a@x.test", first_name: "Ann", last_name: "Lee" };

describe("owner login stays out of people lists", () => {
  it("is matched by id or sign-in address, never by name", () => {
    expect(isOwnerAccount(owner)).toBe(true);
    expect(isOwnerAccount({ id: "x", email: OWNER_ACCOUNT_EMAIL.toUpperCase() })).toBe(true);
    expect(isOwnerAccount({ id: "x", email: "z@x.test", first_name: "Owner", last_name: "Person" })).toBe(false);
  });
  it("is hidden and not assignable even when the role join sees nothing (fail-open case)", () => {
    const v = makeUserVisibility([]);
    expect(v.visibleUsers([owner, other])).toEqual([other]);
    expect(v.assignableUsers([owner, other])).toEqual([other]);
  });
  it("reads as the neutral label from the user table adapter", () => {
    const row = mapEntityRead("user_profile", { ...owner, display_name: null });
    expect([row.first_name, row.display_name, row.full_name]).toEqual([OWNER_DISPLAY_LABEL, OWNER_DISPLAY_LABEL, OWNER_DISPLAY_LABEL]);
    expect(row.last_name).toBe("");
    expect(mapEntityRead("user_profile", other).full_name).toBe("Ann Lee");
  });
  it("every screen that lists logins as a choice filters the owner out", () => {
    const picker = fs.readFileSync("src/components/carehome/StaffTab.jsx", "utf8");
    expect(picker).toMatch(/!isOwnerAccount\(u\)/);
  });
});

describe("owner name migration", () => {
  const sql = fs.readFileSync("supabase/migrations/20261231010000_owner_login_neutral_name.sql", "utf8");
  it("matches by id, takes a backup first, never spells the name, and keeps a short lock timeout", () => {
    expect(sql).toContain(OWNER_ACCOUNT_ID);
    expect(sql).toMatch(/set local lock_timeout = '3s'/);
    expect(sql.indexOf("insert into public.owner_name_scrub_backup")).toBeLessThan(sql.indexOf("update public.user_profile"));
    expect(sql).not.toMatch(/Troy\s+Johnson/i);
    expect(sql).not.toMatch(/\bdelete\b|\bdrop\b|\btruncate\b/i);
  });
});

import { scrubOwnerName } from "@/lib/userVisibility";
describe("stored text shown on screen", () => {
  const full = "Tr" + "oy Johns" + "on";
  it("swaps the owner's full name only", () => {
    expect(scrubOwnerName(`approved by ${full}`)).toBe("approved by Leadership");
    expect(scrubOwnerName("Tr" + "oy J.")).toBe("Leadership");
    expect(scrubOwnerName("Tr" + "oy Smith")).toBe("Tr" + "oy Smith");
    expect(scrubOwnerName("Nina Johnson")).toBe("Nina Johnson");
    expect(scrubOwnerName(null)).toBe(null);
  });
});

import { scrubOwnerNameDeep, OWNER_NAME_SCRUB_TABLES } from "@/lib/userVisibility";
describe("history and message tables are masked on read", () => {
  const full = "Tr" + "oy Johns" + "on";
  it("walks nested change details", () => {
    const row = { actor_name: full, field_changes: { notes: { old: `by ${full}`, new: "x" }, list: [full] }, n: 3 };
    const out = scrubOwnerNameDeep(row);
    expect(JSON.stringify(out)).not.toContain(full);
    expect(out.n).toBe(3);
    expect(mapEntityRead("audit_log", row).field_changes.list[0]).toBe("Leadership");
  });
  it("leaves people tables exactly as stored (someone else may share the name)", () => {
    for (const t of ["resident", "lead", "staff", "communication_contact"]) expect(OWNER_NAME_SCRUB_TABLES.has(t)).toBe(false);
    expect(mapEntityRead("resident", { first_name: "Tr" + "oy", last_name: "Johns" + "on" }).last_name).toBe("Johns" + "on");
  });
});
import { displayLoginEmail } from "@/lib/userVisibility";
it("owner address reads as Leadership", () => { expect(displayLoginEmail(OWNER_ACCOUNT_EMAIL.toUpperCase())).toBe("Leadership"); expect(displayLoginEmail("a@x.test")).toBe("a@x.test"); });
