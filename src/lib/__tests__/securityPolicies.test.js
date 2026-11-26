import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canAccess, canViewCashNotDepositedReport, canViewSecurityPolicies, ROLE_NAV_ACCESS, SECURITY_POLICIES_PATH,
} from "@/lib/permissions";
import { buildNavGroups } from "@/lib/navConfig";
import { SEARCHABLE_PAGES } from "@/lib/searchablePages";
import { AVAILABLE_TABS } from "@/lib/tabAccessConfig";
import {
  TITLE_MAX, BODY_MAX, NOTE_MAX, formatPolicyDate, validateEdit, isUnchanged, explainPolicyError,
  policyFileName, toPdfText, policyAccessView, auditLine, VISIBILITY_LEVELS, VISIBILITY_LABELS,
} from "@/lib/securityPolicies";

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const MIGRATION = fs.readdirSync(path.join(root, "supabase/migrations")).find((f) => f.endsWith("_security_policies.sql"));
const SQL = read(`supabase/migrations/${MIGRATION}`);

// ── who may open it (the client twin of the database gate) ──────────────────
const ROLES = [...Object.keys(ROLE_NAV_ACCESS), "made_up_role"];
const P = SECURITY_POLICIES_PATH;

describe("Security Policies is executive-only on the PRIMARY functional role", () => {
  it("is exactly the Cash Not Deposited rule, for every role the client knows", () => {
    for (const r of ROLES) expect([r, canViewSecurityPolicies(r)]).toEqual([r, canViewCashNotDepositedReport(r)]);
  });
  it("only executive_director and app_manager", () => {
    expect(ROLES.filter((r) => canViewSecurityPolicies(r)).sort()).toEqual(["app_manager", "executive_director"]);
  });
  it("canAccess agrees for every role, platform role and tab grant (nothing widens it)", () => {
    const tabs = [[], ...AVAILABLE_TABS.map((t) => [t]), ["Security"], ["Reports", "Workforce", "Billing"]];
    for (const r of ROLES) for (const platform of ["user", "admin"]) for (const t of tabs) for (const extra of [[], ["operations"], ["executive_director"]]) {
      expect([r, platform, t, extra, canAccess(r, platform, P, extra, t)])
        .toEqual([r, platform, t, extra, canViewSecurityPolicies(r)]);
    }
  });
  it("case and trailing slash do not slip past", () => {
    for (const variant of ["/Security-Policies", "/security-policies/", "/SECURITY-POLICIES//"]) {
      expect(canAccess("it_department", "user", variant, [], ["Security"])).toBe(false);
      expect(canAccess("home_director", "admin", variant, [], [])).toBe(false);
      expect(canAccess("executive_director", "user", variant, [], [])).toBe(true);
    }
  });
  it("logged-out / missing role is refused", () => {
    for (const r of [null, undefined, ""]) expect(canAccess(r, undefined, P, [], [])).toBe(false);
  });
});

describe("nav and search", () => {
  const securityItems = (groups) => (groups.find((g) => g.label === "Security")?.items || []).map((i) => i.path);
  it("executives see Policies right after Access Reviews", () => {
    for (const role of ["executive_director", "app_manager"]) {
      const items = securityItems(buildNavGroups(role, "admin", [], []));
      expect(items).toContain(P);
      expect(items.indexOf(P)).toBe(items.indexOf("/access-reviews") + 1);
      expect(items.indexOf("/hipaa")).toBeLessThan(items.indexOf(P));
    }
  });
  it("nobody else sees it anywhere in the sidebar, whatever they are granted", () => {
    for (const role of ROLES.filter((r) => !canViewSecurityPolicies(r))) {
      for (const tabs of [[], ["Security"], ["Reports"], AVAILABLE_TABS]) {
        const all = buildNavGroups(role, "user", [], tabs).flatMap((g) => g.items.map((i) => i.path));
        expect([role, all.includes(P)]).toEqual([role, false]);
      }
    }
  });
  it("it_department keeps the other Security items but not Policies", () => {
    const items = securityItems(buildNavGroups("it_department", "user", [], []));
    expect(items).toContain("/hipaa");
    expect(items).not.toContain(P);
  });
  it("global search lists it, and canAccess is what filters it", () => {
    expect(SEARCHABLE_PAGES.filter((p) => p.path === P)).toHaveLength(1);
  });
});

// ── the database half: structure the migration must keep ────────────────────
describe("migration", () => {
  it("is stamped after the migrations that existed when it was written", () => {
    // Pinned on purpose. This used to compare against EVERY other file in the folder, which can never
    // hold once a later migration lands (e.g. 20261124033500). What matters (CLAUDE.md section 0A rule 3)
    // is that it sorts after what was already there: this is the newest migration on main that was
    // already present and sorts before it (live ledger max was 20261123193813 when it was written).
    const NEWEST_EARLIER = "20261124013238";
    expect(MIGRATION.slice(0, 14) > NEWEST_EARLIER).toBe(true);
  });
  it("row security is on for both tables, with one SELECT policy each and no write policy", () => {
    expect(SQL).toMatch(/alter table public\.security_policy\s+enable row level security/);
    expect(SQL).toMatch(/alter table public\.security_policy_version enable row level security/);
    expect((SQL.match(/create policy/g) || []).length).toBe(2);
    expect((SQL.match(/for select to authenticated/g) || []).length).toBe(2);
    // both policies start from the executive gate
    for (const name of ["security_policy_read", "security_policy_version_read"]) {
      const body = SQL.split(`create policy ${name}`)[1].split(";")[0];
      expect(body).toMatch(/using \(\s*public\.is_security_policy_exec\(\)/);
    }
    expect(SQL).not.toMatch(/create policy[^;]*\bfor (insert|update|delete|all)\b/i);
  });
  it("no grant to anon; authenticated gets SELECT only", () => {
    expect(SQL).not.toMatch(/grant [^;]*to[^;]*\banon\b/i);
    const grants = SQL.match(/^grant [^;]*;/gim) || [];
    for (const g of grants.filter((x) => /to authenticated/i.test(x) && /^grant (?!execute)/i.test(x))) {
      expect(g).toMatch(/^grant select on /i);
    }
    expect(SQL).toMatch(/revoke all on public\.security_policy\s+from public, anon, authenticated/);
  });
  it("both definer functions revoke public and anon", () => {
    for (const fn of [
      "is_security_policy_exec\\(\\)", "is_security_policy_technical\\(\\)", "security_policy_is_exec_visible\\(uuid\\)",
      "security_policy_my_access\\(\\)", "security_policy_save\\(uuid, text, text, date, text, integer, text, uuid\\)",
    ]) {
      expect(SQL).toMatch(new RegExp(`revoke all on function public\\.${fn} from public, anon`));
    }
  });
  it("the gate is the executive seat rule (same body as is_legal_exec)", () => {
    expect(SQL).toMatch(/fa\.assigned_role in \('executive_director', 'app_manager'\)/);
    expect(SQL).toMatch(/up\.id = auth\.uid\(\)\s+and up\.is_active/);
  });
  it("attribution goes through effective_actor_uuid, and no raw auth.uid() is stamped", () => {
    expect(SQL).toMatch(/new\.updated_by := public\.effective_actor_uuid\(auth\.uid\(\)\)/);
    expect(SQL).not.toMatch(/updated_by\s*=\s*auth\.uid\(\)/);
    expect(SQL.replace(/^\s*--.*$/gm, "")).not.toMatch(/\bsaved_by\b[^,)]*auth\.uid\(\)/);
  });
  it("history is append-only, deletion of an edited policy is restricted, and no policy text is inserted", () => {
    expect(SQL).toMatch(/before update or delete on public\.security_policy_version/);
    expect(SQL).toMatch(/on delete restrict/);
    expect(SQL).not.toMatch(/insert into public\.security_policy\s*\(/i);
  });
  it("uses no bare current_date / now()::date", () => {
    expect(SQL).not.toMatch(/current_date|now\(\)::date/i);
  });
  it("limits match the client", () => {
    expect(SQL).toContain(`char_length(title) <= ${TITLE_MAX}`);
    expect(SQL).toContain(`char_length(body) <= ${BODY_MAX}`);
    expect(SQL).toContain(`char_length(p_change_note) > ${NOTE_MAX}`);
  });
});

// ── the client API: reads two tables, writes only through the function ──────
describe("securityPoliciesApi", () => {
  const api = read("src/lib/securityPoliciesApi.js");
  it("never writes a table directly", () => {
    expect(api).not.toMatch(/\.(insert|update|upsert|delete)\(/);
  });
  it("names only the two tables and the one function", () => {
    expect([...api.matchAll(/\.from\("([a-z_]+)"\)/g)].map((m) => m[1]).sort())
      .toEqual(["security_policy", "security_policy", "security_policy_version", "user_profile"].sort());
    expect([...api.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1]).sort()).toEqual(["security_policy_my_access", "security_policy_save"]);
  });
  it("is the only code outside the page that touches the tables", () => {
    const hits = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== "__tests__" && e.name !== "node_modules") walk(f); }
      else if (/\.(js|jsx)$/.test(e.name) && /security_policy/.test(fs.readFileSync(f, "utf8"))) hits.push(path.relative(root, f));
    });
    walk(path.join(root, "src"));
    expect(hits.sort()).toEqual(["src/lib/permissions.js", "src/lib/securityPolicies.js", "src/lib/securityPoliciesApi.js", "src/lib/securityPolicyPdf.js"].filter((f) => hits.includes(f)));
    expect(hits).toContain("src/lib/securityPoliciesApi.js");
    expect(hits).not.toContain("src/pages/SecurityPolicies.jsx");
  });
});

// ── pure rules ──────────────────────────────────────────────────────────────
describe("rules", () => {
  it("formats dates without a timezone shift", () => {
    expect(formatPolicyDate("2026-11-01")).toBe("Nov 1, 2026");
    expect(formatPolicyDate("2026-12-31")).toBe("Dec 31, 2026");
    expect(formatPolicyDate(null)).toBe("Not set");
  });
  it("requires title, text and a note", () => {
    const ok = { title: "t", body: "b", changeNote: "n", visibility: "executives" };
    expect(validateEdit({ ...ok, title: "" })).toMatch(/title/);
    expect(validateEdit({ ...ok, body: "  " })).toMatch(/policy text/);
    expect(validateEdit({ ...ok, changeNote: " " })).toMatch(/what changed and why/);
    expect(validateEdit({ ...ok, visibility: "" })).toMatch(/who can see/);
    expect(validateEdit({ ...ok, visibility: "everyone" })).toMatch(/who can see/);
    expect(validateEdit(ok)).toBeNull();
    expect(validateEdit({ ...ok, visibility: "technical" })).toBeNull();
  });
  it("detects an unchanged edit", () => {
    const p = { title: "T", body: "B\n1.", effective_date: "2026-11-01", visibility: "technical" };
    const same = { title: "T", body: "B\n1.", effectiveDate: "2026-11-01", visibility: "technical" };
    expect(isUnchanged(p, same)).toBe(true);
    expect(isUnchanged(p, { ...same, body: "B\n1. x" })).toBe(false);
    // changing only who can see it is a change
    expect(isUnchanged(p, { ...same, visibility: "executives" })).toBe(false);
  });
  it("explains errors in plain words", () => {
    expect(explainPolicyError({ code: "40001" })).toMatch(/Someone else/);
    expect(explainPolicyError({ code: "42501" })).toMatch(/permission/);
    expect(explainPolicyError({ code: "XX" })).toMatch(/try again/);
  });
  it("builds a safe file name", () => {
    expect(policyFileName("Acceptable Use / Policy?", 3)).toBe("Acceptable-Use-Policy_v3.pdf");
  });
  it("keeps line breaks and numbering for the PDF, spells out symbols, never throws", () => {
    expect(toPdfText("1. a\r\n2. b\tc")).toBe("1. a\n2. b    c");
    expect(toPdfText("a → b ✓")).toBe("a -> b [x]");
  });
});

// ── two visibility levels ───────────────────────────────────────────────────
describe("visibility levels (technical = Troy and Nina only)", () => {
  it("has exactly the two levels the database allows", () => {
    expect(VISIBILITY_LEVELS).toEqual(["executives", "technical"]);
    expect(Object.keys(VISIBILITY_LABELS)).toEqual(VISIBILITY_LEVELS);
    expect(SQL).toContain("check (visibility in ('executives', 'technical'))");
    expect(SQL).toContain("p_visibility not in ('executives', 'technical')");
  });
  it("a new row defaults to technical (fails closed), on both tables", () => {
    expect((SQL.match(/visibility\s+text not null default 'technical'/g) || []).length).toBe(2);
  });
  it("the allow-list is exactly Troy and Nina, in a table no client role can read or write", () => {
    const ids = [...SQL.split("insert into public.security_policy_technical_viewer")[1].split(";")[0].matchAll(/'([0-9a-f-]{36})'/g)].map((m) => m[1]);
    expect(ids.sort()).toEqual(["41e48971-5109-4b7f-b81c-02177f6cf06a", "7c46209b-2489-4f63-a2eb-8dacb8e0f1a0"]);
    expect(SQL).toMatch(/alter table public\.security_policy_technical_viewer enable row level security/);
    expect(SQL).toMatch(/revoke all on public\.security_policy_technical_viewer from public, anon, authenticated/);
    expect(SQL).not.toMatch(/grant [^;]*on public\.security_policy_technical_viewer to (anon|authenticated)/);
  });
  it("the technical gate is the executive gate AND the allow-list, on the real auth.uid()", () => {
    const body = SQL.split("function public.is_security_policy_technical()")[1].split("$$;")[0];
    expect(body).toMatch(/public\.is_security_policy_exec\(\)/);
    expect(body).toMatch(/v\.user_id = auth\.uid\(\)/);
    expect(body).not.toMatch(/effective_actor_uuid/);
  });
  it("only editors (the allow-list) can save, and a technical document is only ever returned to them", () => {
    expect(SQL).toMatch(/if auth\.uid\(\) is null or not public\.is_security_policy_technical\(\) then\s+raise exception 'Not allowed'/);
    const policy = SQL.split("create policy security_policy_read")[1].split(";")[0];
    expect(policy).toMatch(/visibility = 'executives' or public\.is_security_policy_technical\(\)/);
  });
  it("an old version keeps the level it was saved at, and is hidden once its policy is no longer at the executives level", () => {
    expect(SQL).toMatch(/v_old\.updated_view_as, v_old\.visibility\)/);
    const policy = SQL.split("create policy security_policy_version_read")[1].split(";")[0];
    expect(policy).toMatch(/visibility = 'executives' and public\.security_policy_is_exec_visible\(policy_id\)/);
  });
  it("visibility changes only through the save function", () => {
    expect(SQL).toMatch(/new\.change_note, new\.visibility\)\s+is distinct from \(old\.title/);
  });
});

describe("audit trail: who really made the change", () => {
  it("records the real login, the attributed user and the view-as user, on the row and on the archived version", () => {
    for (const col of ["updated_by_login uuid", "updated_view_as  uuid", "saved_by_login uuid", "saved_view_as  uuid"]) expect(SQL).toContain(col);
    expect(SQL).toMatch(/new\.updated_by_login := auth\.uid\(\)/);                       // raw, never mapped
    expect(SQL).toMatch(/new\.updated_by := public\.effective_actor_uuid\(auth\.uid\(\)\)/); // standing attribution rule kept
    expect(SQL).toMatch(/v_old\.updated_by, v_old\.updated_by_login, v_old\.updated_view_as, v_old\.visibility/);
  });
  it("the view-as id is only ever taken from the save function's argument, checked to be a real user", () => {
    expect(SQL).toMatch(/set_config\('app\.security_policy_view_as', coalesce\(p_view_as_user_id::text, ''\), true\)/);
    expect(SQL).toMatch(/p_view_as_user_id is not null\s+and not exists \(select 1 from public\.user_profile/);
    expect(SQL).toMatch(/set_config\('app\.security_policy_view_as', '', true\)/);   // cleared after the save
    expect(SQL).toMatch(/p_view_as_user_id  uuid default null/);
  });
  it("the client passes the view-as user and the page cannot edit while View as is on", () => {
    expect(read("src/lib/securityPoliciesApi.js")).toContain("p_view_as_user_id: viewAsUserId || null");
    const page = read("src/pages/SecurityPolicies.jsx");
    expect(page).toContain("viewAsUserId: isImpersonating ? viewAsUser?.id : null");
    expect(page).toMatch(/isEditor && !isReadOnly && <Button onClick=\{\(\) => setEditing\(true\)\}/);
  });
  it("audit names are fetched and shown to editors only", () => {
    const page = read("src/pages/SecurityPolicies.jsx");
    expect(page).toMatch(/enabled: isEditor && auditIds\.some\(Boolean\)/);
    expect(page).toMatch(/isEditor && <TableHead>Saved by<\/TableHead>/);
  });
  it("writes a plain sentence: real login first, then who it is recorded as, then view-as", () => {
    const T = "41e48971-5109-4b7f-b81c-02177f6cf06a", N = "7c46209b-2489-4f63-a2eb-8dacb8e0f1a0", M = "d3010beb-6d93-410c-a540-d596848d8e50";
    const names = { [T]: "Troy Johnson", [N]: "Nina Johnson", [M]: "Mark Labella" };
    expect(auditLine({ real: T, effective: N }, names)).toBe("Saved by Troy Johnson, recorded as Nina Johnson");
    expect(auditLine({ real: N, effective: N }, names)).toBe("Saved by Nina Johnson");
    expect(auditLine({ real: T, effective: N, viewAs: M }, names)).toBe("Saved by Troy Johnson, recorded as Nina Johnson, while viewing as Mark Labella");
    expect(auditLine({ real: null, effective: null }, names)).toBe("Loaded directly in the database");
    expect(auditLine({ real: "x", effective: "x" }, {})).toBe("Saved by unknown user");
  });
});

describe("the owner's load statement", () => {
  const tpl = read("supabase/tests/security_policies/02_load_policy_template.sql");
  it("creates the document with an explicit visibility and no history row", () => {
    expect(tpl).toMatch(/insert into public\.security_policy\s+\(slug, title, body, effective_date, owner_name, visibility\)/);
    expect(tpl).not.toMatch(/insert into public\.security_policy_version/i);
    expect(tpl).toMatch(/NO separate/);
  });
  it("is wrapped in a transaction the owner finishes by hand", () => {
    expect(tpl).toMatch(/^begin;$/m);
    expect(tpl).not.toMatch(/^commit;$/m);
  });
  it("is the same statement the rolled-back proof runs", () => {
    const proof = read("supabase/tests/security_policies/01_rollback_test.sql");
    expect(proof).toContain("L01 load statement");
    expect(proof).toContain("(slug, title, body, effective_date, owner_name, visibility)");
  });
});

describe("what the menu and screen show", () => {
  it("shows nothing until the database has answered, or for someone who sees no document", () => {
    expect(policyAccessView(null)).toMatchObject({ showMenu: false, showScreen: false });
    expect(policyAccessView({ executive: false, editor: false, visible: 0 })).toMatchObject({ showMenu: false, showScreen: false });
    expect(policyAccessView({ executive: true, editor: false, visible: 0 })).toMatchObject({ showMenu: false, showScreen: false });
  });
  it("shows the menu to anyone who can see at least one document", () => {
    expect(policyAccessView({ executive: true, editor: false, visible: 1 })).toMatchObject({ showMenu: true, showScreen: true, editor: false });
    expect(policyAccessView({ executive: true, editor: true, visible: 3 })).toMatchObject({ showMenu: true, showScreen: true, editor: true });
  });
  it("an editor with nothing loaded yet still gets the screen (its empty state) but no menu item", () => {
    expect(policyAccessView({ executive: true, editor: true, visible: 0 })).toMatchObject({ showMenu: false, showScreen: true });
  });
  it("both sidebars hide the item unless the database says there is something to see", () => {
    for (const f of ["src/components/Layout.jsx", "src/components/mobile/MobileDrawer.jsx"]) {
      const src = read(f);
      expect(src).toMatch(/useSecurityPolicyAccess\(\)/);
      expect(src).toMatch(/hideNavPath\([^)]*SECURITY_POLICIES_PATH\)/);
    }
  });
  it("every cached answer is scoped to the login, so a second person in the same tab never sees the first one's", () => {
    expect(read("src/hooks/useSecurityPolicyAccess.js")).toMatch(/queryKey: \[\.\.\.SECURITY_POLICY_ACCESS_KEY, user\?\.id/);
    const page = read("src/pages/SecurityPolicies.jsx");
    for (const k of ['"list", user?.id', '"one", id, uid', '"versions", id, uid']) expect(page).toContain(k);
  });
  it("the page only shows the visibility to editors and only offers Edit to editors", () => {
    const page = read("src/pages/SecurityPolicies.jsx");
    expect(page).toMatch(/isEditor && !isReadOnly && <Button onClick=\{\(\) => setEditing\(true\)\}/);
    expect(page).toMatch(/access\.editor && <TableHead>Seen by/);
    expect(page).toMatch(/isEditor && policy\.visibility/);
  });
});

// ── PDF ─────────────────────────────────────────────────────────────────────
const saved = vi.hoisted(() => []);
vi.mock("jspdf", async (importOriginal) => {
  const actual = await importOriginal();
  function stub(...a) { const d = new actual.jsPDF(...a); d.save = (f) => { saved.push({ f, d }); return d; }; return d; }
  return { ...actual, jsPDF: stub, default: stub };
});

describe("security policy PDF", async () => {
  const { renderSecurityPolicyPdf, downloadSecurityPolicyPdf } = await import("@/lib/securityPolicyPdf");
  const base = { title: "Acceptable Use Policy", body: "1. Purpose\n2. Scope\n\n   a) indented line", effectiveDate: "2026-11-01", version: 2, ownerName: "Troy Johnson" };
  const text = (doc) => doc.output();
  it("prints title, company, effective date, version and owner", () => {
    const out = text(renderSecurityPolicyPdf(base));
    for (const s of ["Acceptable Use Policy", "Sacramento Senior Care", "Nov 1, 2026", "Version:", "Troy Johnson", "1. Purpose", "2. Scope"]) {
      expect(out).toContain(s);
    }
  });
  it("paginates a long policy and numbers the pages", () => {
    const body = Array.from({ length: 220 }, (_, i) => `${i + 1}. Line number ${i + 1} of the policy text`).join("\n");
    const doc = renderSecurityPolicyPdf({ ...base, body });
    expect(doc.getNumberOfPages()).toBeGreaterThan(3);
    expect(text(doc)).toContain(`Page 1 of ${doc.getNumberOfPages()}`);
  });
  it("wraps a very long line and still builds with blank owner and date", () => {
    const doc = renderSecurityPolicyPdf({ title: "T", body: "x ".repeat(2000), version: 1 });
    expect(text(doc)).toContain("Not set");
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });
  it("an old version carries its note and downloads under its own version number", () => {
    const out = text(renderSecurityPolicyPdf({ ...base, version: 1, note: "Older version. Replaced by a newer version of this policy." }));
    expect(out).toContain("Older version");
    downloadSecurityPolicyPdf({ ...base, version: 1 });
    expect(saved.at(-1).f).toBe("Acceptable-Use-Policy_v1.pdf");
  });
});
