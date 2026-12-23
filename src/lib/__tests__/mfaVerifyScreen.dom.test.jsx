// @vitest-environment jsdom
// The sign-in code screen: plain wording, and "Back to login" signs out THIS device only (scope local).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import fs from "node:fs";
import path from "node:path";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const m = vi.hoisted(() => ({ listFactors: vi.fn(), challengeAndVerify: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { auth: { signOut: m.signOut, mfa: { listFactors: m.listFactors, challengeAndVerify: m.challengeAndVerify } } },
}));

import MfaVerify from "@/pages/MfaVerify";
import { MFA_CODE_INTRO, WRONG_CODE_MESSAGE } from "@/lib/mfaText";

let container, root, onVerified, onCancel;
async function settle() { for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); }); }
async function mount() {
  onVerified = vi.fn(); onCancel = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<MfaVerify onVerified={onVerified} onCancel={onCancel} />); });
  await settle();
}
const btn = (text) => [...container.querySelectorAll("button")].find((b) => b.textContent.trim().includes(text));
async function type(el, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }

beforeEach(() => { m.signOut.mockReset().mockResolvedValue({ error: null }); m.listFactors.mockReset().mockResolvedValue({ data: { totp: [{ id: "f1" }] }, error: null }); m.challengeAndVerify.mockReset(); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

describe("MfaVerify", () => {
  it("says what to do in plain words, with the exact text", async () => {
    await mount();
    expect(MFA_CODE_INTRO).toBe("Open your authenticator app and type the 6-digit code shown for Sacramento Senior Care. No text or notification will be sent. The code changes every 30 seconds.");
    expect(container.textContent).toContain(MFA_CODE_INTRO);
  });

  it("a wrong code shows the exact new sentence and does not sign anyone out", async () => {
    m.challengeAndVerify.mockResolvedValue({ error: { message: "Invalid TOTP code entered" } });
    await mount();
    await type(container.querySelector("#mfa-code"), "123456");
    await click(btn("Verify"));
    await settle();
    expect(WRONG_CODE_MESSAGE).toBe("That code didn't match. Wait for a new code and type it again.");
    expect(container.querySelector("[role=alert]").textContent).toBe(WRONG_CODE_MESSAGE);
    expect(m.signOut).not.toHaveBeenCalled();
    expect(onVerified).not.toHaveBeenCalled();
  });

  it("Back to login signs out this device only (local scope), then tells the parent", async () => {
    await mount();
    await click(btn("Back to login"));
    await settle();
    expect(m.signOut).toHaveBeenCalledTimes(1);
    expect(m.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("the other sign-out call sites are what the PR says they are", () => {
    const read = (f) => fs.readFileSync(path.resolve(__dirname, "../../", f), "utf8");
    expect(read("pages/ForceMfaEnroll.jsx")).toContain('signOut({ scope: "local" })');
    // A finished password reset ends every session on purpose; an explicit Log out (base44Client.logout) is a full sign-out.
    expect(read("pages/ResetPassword.jsx")).toMatch(/await supabase\.auth\.signOut\(\);/);
    expect(read("api/base44Client.js")).toMatch(/await supabase\.auth\.signOut\(\);/);
  });
});
