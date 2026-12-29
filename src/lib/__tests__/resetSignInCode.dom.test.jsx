// @vitest-environment jsdom
// Reset sign-in code (owner decision 2026-12-29): a person with a new phone gets their authenticator removed from
// User Management, so the CRM makes them set up a new one at next sign-in. Nothing happens until "Yes, reset it".
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
vi.mock("@/lib/supabaseClient", () => ({ supabase: { functions: { invoke: vi.fn() } } }));
import ResetSignInCode from "@/components/admin/ResetSignInCode";
import { resetSignInCode, RESET_MFA_FAILED_TEXT } from "@/lib/userLockClient";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root; let host;
afterEach(() => { act(() => root?.unmount()); host?.remove(); });

function mount(props) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<ResetSignInCode {...props} />));
}
const button = (text) => [...host.querySelectorAll("button")].find((b) => b.textContent.includes(text));
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe("ResetSignInCode", () => {
  it("asks first, and only resets on Yes", async () => {
    const reset = vi.fn(async () => ({ ok: true, message: "Sign-in code reset." }));
    mount({ userId: "u1", userName: "Pat Doe", reset });
    act(() => button("Reset sign-in code").click());
    expect(reset).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Pat Doe's authenticator");
    await act(async () => { button("Yes, reset it").click(); });
    await flush();
    expect(reset).toHaveBeenCalledWith("u1");
    expect(host.textContent).toContain("Sign-in code reset.");
  });

  it("Cancel does nothing", () => {
    const reset = vi.fn();
    mount({ userId: "u1", reset });
    act(() => button("Reset sign-in code").click());
    act(() => button("Cancel").click());
    expect(reset).not.toHaveBeenCalled();
    expect(button("Reset sign-in code")).toBeTruthy();
  });

  it("shows the server's refusal", async () => {
    mount({ userId: "u1", reset: async () => ({ ok: false, message: "Only the owner can reset the owner's sign-in code." }) });
    act(() => button("Reset sign-in code").click());
    await act(async () => { button("Yes, reset it").click(); });
    await flush();
    expect(host.textContent).toContain("Only the owner can reset");
  });

  it("has no button on your own login", () => {
    mount({ userId: "me", isSelf: true, reset: vi.fn() });
    expect(button("Reset sign-in code")).toBeUndefined();
    expect(host.textContent).toContain("Account Security");
  });
});

describe("resetSignInCode client", () => {
  it("is ok only when the function says ok", async () => {
    const ok = { functions: { invoke: async () => ({ data: { ok: true, message: "done" }, error: null }) } };
    expect(await resetSignInCode("u1", ok)).toEqual({ ok: true, message: "done" });
    const err = { functions: { invoke: async () => ({ data: null, error: new Error("x") }) } };
    expect(await resetSignInCode("u1", err)).toEqual({ ok: false, message: RESET_MFA_FAILED_TEXT });
    const sent = [];
    const spy = { functions: { invoke: async (name, o) => { sent.push([name, o.body]); return { data: { ok: false, message: "no" }, error: null }; } } };
    expect(await resetSignInCode("u1", spy)).toEqual({ ok: false, message: "no" });
    expect(sent).toEqual([["set-user-lock", { action: "reset_mfa", user_id: "u1" }]]);
  });

  it("User Management shows it only to account administrators", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../pages/UserManagement.jsx"), "utf8");
    expect(src).toMatch(/\{mayAdminAccounts && editingUser\?\.id && \(\s*<ResetSignInCode/);
  });
});
