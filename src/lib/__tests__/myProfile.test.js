import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { canAccess } from "@/lib/permissions";
import { OVERSEER_ALWAYS_OPEN_PATHS } from "@/lib/overseerAccess";
import { missingSentence, needsTaxInfo, shouldRemind, markReminded, saveArgs, describeProfileError, MISSING_LABELS } from "@/lib/myProfile";

const SQL = readFileSync("supabase/migrations/20261231131500_my_profile_contact_tax.sql", "utf8");

function mem() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

describe("My Profile rules", () => {
  it("words what is missing", () => {
    expect(missingSentence([])).toBe("");
    expect(missingSentence(["phone"])).toBe("your phone number");
    expect(missingSentence(["phone", "address", "w9"])).toBe("your phone number, your mailing address and your W-9 form");
    expect(missingSentence(["nonsense"])).toBe("");
  });

  it("every code the database can name has a label", () => {
    for (const k of SQL.matchAll(/array_append\(v_missing, '([a-z_0-9]+)'\)/g)) expect(MISSING_LABELS[k[1]], k[1]).toBeTruthy();
  });

  it("every error code the database returns has a plain sentence", () => {
    const generic = describeProfileError("zzz");
    for (const k of new Set([...SQL.matchAll(/'error', '([a-z_]+)'/g)].map((m) => m[1]))) {
      expect(describeProfileError(k), k).not.toBe(generic);
    }
  });

  it("knows when tax info is still needed", () => {
    expect(needsTaxInfo(["phone"])).toBe(false);
    expect(needsTaxInfo(["phone", "w9"])).toBe(true);
  });

  it("reminds once per Pacific day, only while something is missing, never unlinked", () => {
    const s = mem();
    const p = { linked: true, missing: ["phone"] };
    expect(shouldRemind(p, "u1", "2026-12-30", s)).toBe(true);
    markReminded("u1", "2026-12-30", s);
    expect(shouldRemind(p, "u1", "2026-12-30", s)).toBe(false);
    expect(shouldRemind(p, "u2", "2026-12-30", s)).toBe(true);
    expect(shouldRemind(p, "u1", "2026-12-31", s)).toBe(true);
    expect(shouldRemind({ linked: true, missing: [] }, "u3", "2026-12-30", s)).toBe(false);
    expect(shouldRemind({ linked: false }, "u3", "2026-12-30", s)).toBe(false);
    expect(shouldRemind(p, null, "2026-12-30", s)).toBe(false);
  });

  it("blank boxes are left as they are; a partly filled address is sent so the server refuses it", () => {
    expect(saveArgs({ phone: " ", email: "" })).toEqual({ p_phone: null, p_email: null, p_street: null, p_city: null, p_state: null, p_zip: null });
    expect(saveArgs({ phone: "916", street: "1 A St" })).toMatchObject({ p_phone: "916", p_street: "1 A St", p_city: "", p_state: "", p_zip: "" });
  });
});

describe("My Profile access", () => {
  it("the page is open to every signed-in role, including overseers", () => {
    for (const role of ["caregiver", "placement_agent", "home_overseer", "accounting_manager", "it_department", null]) {
      expect(canAccess(role, "user", "/my-profile"), String(role)).toBe(true);
    }
    expect(OVERSEER_ALWAYS_OPEN_PATHS).toContain("/my-profile");
  });

  it("the database part is locked: RLS on, no client grants, helpers private, real login only", () => {
    expect(SQL).toMatch(/alter table public\.my_profile_link\s+enable row level security/);
    expect(SQL).toMatch(/alter table public\.my_profile_event enable row level security/);
    expect(SQL).toMatch(/revoke all on public\.my_profile_link\s+from public, anon, authenticated/);
    expect(SQL).toMatch(/revoke all on function public\.my_profile__me\(\) from public, anon, authenticated/);
    expect(SQL).toMatch(/revoke all on function public\.my_profile__suggest\(uuid\) from public, anon, authenticated/);
    // Nobody is linked by matching emails: the only insert into the link table is the office function.
    expect((SQL.match(/insert into public\.my_profile_link /g) || []).length).toBe(1);
    expect(SQL).toMatch(/if p_user_id = auth\.uid\(\) then\s+return jsonb_build_object\('ok', false, 'error', 'own_login'\)/);
    // The only link insert is in the approve function, behind the second-administrator check.
    const approve = SQL.slice(SQL.indexOf("function public.my_profile_link_approve("));
    expect(approve.indexOf("needs_second_admin")).toBeGreaterThan(0);
    expect(approve.indexOf("insert into public.my_profile_link ")).toBeGreaterThan(approve.indexOf("needs_second_admin"));
    // The address alert carries no address.
    const alert = SQL.slice(SQL.indexOf("'my_profile_address_changed'"), SQL.indexOf("on conflict (context_key)"));
    expect(alert).not.toMatch(/address_street|address_zip|p_street|p_zip|tax_id/);
    for (const fn of ["my_profile_link_admin_list", "my_profile_link_set", "my_profile_link_clear", "my_profile_link_approve"]) {
      const body = SQL.slice(SQL.indexOf(`function public.${fn}(`));
      expect(body.slice(0, 900), fn).toMatch(/can_administer_user_accounts\(\)/);
    }
    expect(SQL).not.toMatch(/grant [a-z, ]+ on (table )?public\.my_profile_(link|event)/i);
    expect(SQL).not.toMatch(/effective_actor_uuid/);
    // Never returns a full tax ID.
    expect(SQL).not.toMatch(/tax_id_encrypted'|pgp_sym_decrypt/);
    // Every definer function ends its search_path with pg_temp.
    for (const m of SQL.matchAll(/security definer\s+set search_path = ([^\n]+)/g)) expect(m[1].trim().endsWith("pg_temp")).toBe(true);
  });
});
