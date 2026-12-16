// @vitest-environment jsdom
// The second sign-in step is enforced in the database (migration 20261216061000) and the sign-in gate
// (PreAuthBoot) fails closed. Two halves:
//   1. the migration text keeps its safety properties (gate registered, no exception for signed-in users,
//      restrictive policies on Storage and the realtime tables, invoker functions only);
//   2. the screen: an assurance-check error shows a retry screen, never the app; a login with no factor is
//      always sent to enrollment, whatever user_profile.mfa_required says (the gate no longer reads it).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const root = resolve(__dirname, "../../..");
const migration = readFileSync(
  resolve(root, "supabase/migrations/20261216061000_mfa_enforced_in_database.sql"), "utf8");
const bootSource = readFileSync(resolve(root, "src/PreAuthBoot.jsx"), "utf8");
const sqlOnly = migration.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("migration 20261216061000: aal2 required in the database", () => {
  it("registers the pre-request gate and reloads PostgREST", () => {
    expect(sqlOnly).toMatch(/alter role authenticator set pgrst\.db_pre_request = 'public\.mfa_request_gate';/);
    expect(sqlOnly).toMatch(/notify pgrst, 'reload config';/);
    // the function is created before it is registered
    expect(sqlOnly.indexOf("create or replace function public.mfa_request_gate()"))
      .toBeLessThan(sqlOnly.indexOf("alter role authenticator"));
  });

  it("gates only the authenticated role and allows nothing but aal2 (no path exceptions)", () => {
    const body = sqlOnly.slice(sqlOnly.indexOf("public.mfa_request_gate()"), sqlOnly.indexOf("comment on function public.mfa_request_gate"));
    expect(body).toMatch(/if current_user <> 'authenticated' then\s+return;/);
    expect(body).toMatch(/if coalesce\(v_claims ->> 'aal', ''\) = 'aal2' then\s+return;/);
    expect(body).toMatch(/errcode = '42501'/);
    expect(body).not.toMatch(/request\.path/);
    expect(body).not.toMatch(/request\.method/);
    expect(body.match(/\breturn;/g)).toHaveLength(2);
  });

  it("uses invoker functions only (no definer, nothing to revoke from anon)", () => {
    expect(sqlOnly).not.toMatch(/security definer/i);
    expect((sqlOnly.match(/security invoker/g) || []).length).toBe(2);
  });

  it("closes Storage and the two realtime tables with restrictive aal2 policies", () => {
    for (const t of ["storage.objects", "public.communication_message", "public.ticket_message"]) {
      const re = new RegExp(`create policy mfa_aal2_required on ${t.replace(".", "\\.")}\\s+as restrictive for all to authenticated\\s+using \\(\\(select public\\.session_is_aal2\\(\\)\\)\\)\\s+with check \\(\\(select public\\.session_is_aal2\\(\\)\\)\\)`);
      expect(sqlOnly).toMatch(re);
    }
  });

  it("drops nothing and alters no existing policy", () => {
    expect(sqlOnly).not.toMatch(/\bdrop\b/i);
    expect(sqlOnly).not.toMatch(/alter policy/i);
  });
});

describe("PreAuthBoot source", () => {
  it("no longer reads user_profile before the app loads", () => {
    expect(bootSource).not.toMatch(/from\('user_profile'\)/);
    expect(bootSource).not.toMatch(/select\('mfa_required'\)/);
  });
});

const m = vi.hoisted(() => ({ aal: vi.fn(), getSession: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: m.getSession,
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: m.signOut,
      mfa: { getAuthenticatorAssuranceLevel: m.aal },
    },
  },
}));
vi.mock("@/pages/Login", () => ({ default: () => <div data-screen="login" /> }));
vi.mock("@/pages/ResetPassword", () => ({ default: () => <div data-screen="reset" /> }));
vi.mock("@/pages/MfaVerify", () => ({ default: () => <div data-screen="verify" /> }));
vi.mock("@/pages/ForceMfaEnroll", () => ({ default: () => <div data-screen="enroll" /> }));
vi.mock("@/AuthenticatedApp", () => ({ default: () => <div data-screen="app" /> }));

import PreAuthBoot from "@/PreAuthBoot";

let container, rootEl;
async function settle() {
  for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve(); });
}
async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  rootEl = createRoot(container);
  await act(async () => { rootEl.render(<PreAuthBoot />); });
  await settle();
}
const screen = () => container.querySelector("[data-screen]")?.getAttribute("data-screen") ?? container.textContent;

beforeEach(() => {
  window.location.hash = "";
  m.aal.mockReset();
  m.signOut.mockReset();
  m.getSession.mockResolvedValue({ data: { session: { user: { id: "u1" } } } });
});
afterEach(async () => {
  if (rootEl) await act(async () => { rootEl.unmount(); });
  container?.remove();
  rootEl = undefined;
  container = undefined;
});

describe("PreAuthBoot gate", () => {
  it("assurance check returns an error: retry screen, not the app", async () => {
    m.aal.mockResolvedValue({ data: null, error: new Error("network") });
    await mount();
    expect(container.textContent).toContain("We could not confirm your sign-in");
    expect(container.querySelector('[data-screen="app"]')).toBeNull();
  });

  it("assurance check throws: retry screen, not the app", async () => {
    m.aal.mockRejectedValue(new Error("boom"));
    await mount();
    expect(container.textContent).toContain("Try again");
    expect(container.querySelector('[data-screen="app"]')).toBeNull();
  });

  it("Try again re-runs the check and lets an aal2 session in", async () => {
    m.aal.mockResolvedValueOnce({ data: null, error: new Error("network") });
    m.aal.mockResolvedValue({ data: { currentLevel: "aal2", nextLevel: "aal2" }, error: null });
    await mount();
    const btn = [...container.querySelectorAll("button")].find((b) => b.textContent === "Try again");
    await act(async () => { btn.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await settle();
    expect(screen()).toBe("app");
  });

  it("aal1 with a verified factor: code screen", async () => {
    m.aal.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal2" }, error: null });
    await mount();
    expect(screen()).toBe("verify");
  });

  it("aal1 with no factor: forced enrollment for everyone", async () => {
    m.aal.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null });
    await mount();
    expect(screen()).toBe("enroll");
  });

  it("aal2: the app", async () => {
    m.aal.mockResolvedValue({ data: { currentLevel: "aal2", nextLevel: "aal2" }, error: null });
    await mount();
    expect(screen()).toBe("app");
  });
});
