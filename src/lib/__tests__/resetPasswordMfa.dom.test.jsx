// @vitest-environment jsdom
// "Set a new password" (recovery link) for an account that has a verified authenticator:
// a recovery session is AAL1, and Supabase refuses updateUser({ password }) from AAL1 when
// MFA is on ("AAL2 session is required to update email or password when MFA is enabled").
// So the page asks for the 6-digit code first (mfa.challengeAndVerify), then shows the password boxes.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const m = vi.hoisted(() => ({
  aal: vi.fn(),
  listFactors: vi.fn(),
  challengeAndVerify: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: {
      mfa: {
        getAuthenticatorAssuranceLevel: m.aal,
        listFactors: m.listFactors,
        challengeAndVerify: m.challengeAndVerify,
      },
      updateUser: m.updateUser,
      signOut: m.signOut,
    },
  },
}));

import ResetPassword from "@/pages/ResetPassword";

let container, root, onDone;

async function settle() {
  for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); });
}
async function mount() {
  onDone = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<ResetPassword onDone={onDone} />); });
  await settle();
}
const $ = (sel) => container.querySelector(sel);
const btn = (text) => [...container.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
async function type(el, value) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function click(el) {
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await settle();
}
const heading = () => $("h1")?.textContent;

beforeEach(() => {
  window.location.hash = "";
  m.aal.mockReset();
  m.listFactors.mockReset();
  m.challengeAndVerify.mockReset();
  m.updateUser.mockReset();
  m.signOut.mockReset();
  m.signOut.mockResolvedValue({ error: null });
  m.listFactors.mockResolvedValue({ data: { totp: [{ id: "factor-1" }], all: [{ id: "factor-1" }] }, error: null });
  m.challengeAndVerify.mockResolvedValue({ data: {}, error: null });
  m.updateUser.mockResolvedValue({ data: {}, error: null });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

describe("ResetPassword: no MFA on the account", () => {
  it("shows the password form straight away (aal1 -> aal1) and never asks for a code", async () => {
    m.aal.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null });
    await mount();
    expect(heading()).toBe("Set a new password");
    expect($("#new-password")).toBeTruthy();
    expect($("#confirm-password")).toBeTruthy();
    expect($("#reset-mfa-code")).toBeNull();
    expect(m.listFactors).not.toHaveBeenCalled();
    expect(m.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("a normal reset still calls updateUser once, signs out and tells the parent", async () => {
    m.aal.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null });
    await mount();
    await type($("#new-password"), "correct horse 9");
    await type($("#confirm-password"), "correct horse 9");
    await click(btn("Update password"));
    expect(m.updateUser).toHaveBeenCalledTimes(1);
    expect(m.updateUser).toHaveBeenCalledWith({ password: "correct horse 9" });
    expect(m.signOut).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe("ResetPassword: account has a verified authenticator (aal1 -> aal2)", () => {
  beforeEach(() => {
    m.aal.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal2" }, error: null });
  });

  it("asks for the 6-digit code first and hides the password boxes", async () => {
    await mount();
    expect(heading()).toBe("Two-factor verification");
    expect($("#reset-mfa-code")).toBeTruthy();
    expect($("#new-password")).toBeNull();
    expect($("#confirm-password")).toBeNull();
    expect(btn("Verify").disabled).toBe(true); // no code typed yet
  });

  it("keeps only digits, at most 6, and enables Verify at 6", async () => {
    await mount();
    await type($("#reset-mfa-code"), "12a3-45678");
    expect($("#reset-mfa-code").value).toBe("123456");
    expect(btn("Verify").disabled).toBe(false);
    await type($("#reset-mfa-code"), "123");
    expect(btn("Verify").disabled).toBe(true);
  });

  it("a wrong code shows the error, stays on the code step and never calls updateUser", async () => {
    m.challengeAndVerify.mockResolvedValue({ data: null, error: { message: "Invalid TOTP code entered" } });
    await mount();
    await type($("#reset-mfa-code"), "000000");
    await click(btn("Verify"));
    expect(m.challengeAndVerify).toHaveBeenCalledTimes(1);
    expect($("[role=alert]").textContent).toBe("That code didn't match — check your app and try again.");
    expect($("#reset-mfa-code")).toBeTruthy();
    expect($("#new-password")).toBeNull();
    expect(m.updateUser).not.toHaveBeenCalled();
  });

  it("a right code (challengeAndVerify on the verified TOTP factor) then the password boxes, then updateUser once", async () => {
    await mount();
    await type($("#reset-mfa-code"), "123456");
    await click(btn("Verify"));
    expect(m.listFactors).toHaveBeenCalledTimes(1);
    expect(m.challengeAndVerify).toHaveBeenCalledTimes(1);
    expect(m.challengeAndVerify).toHaveBeenCalledWith({ factorId: "factor-1", code: "123456" });
    expect(m.updateUser).not.toHaveBeenCalled(); // not before the user sets a password
    expect(heading()).toBe("Set a new password");
    expect($("#reset-mfa-code")).toBeNull();

    await type($("#new-password"), "correct horse 9");
    await type($("#confirm-password"), "correct horse 9");
    await click(btn("Update password"));
    expect(m.updateUser).toHaveBeenCalledTimes(1);
    expect(m.updateUser).toHaveBeenCalledWith({ password: "correct horse 9" });
    expect(m.signOut).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("no verified factor on the list shows a message and does not try to verify", async () => {
    m.listFactors.mockResolvedValue({ data: { totp: [], all: [{ id: "f", status: "unverified" }] }, error: null });
    await mount();
    await type($("#reset-mfa-code"), "123456");
    await click(btn("Verify"));
    expect($("[role=alert]").textContent).toBe("No authenticator factor is set up on this account.");
    expect(m.challengeAndVerify).not.toHaveBeenCalled();
    expect(m.updateUser).not.toHaveBeenCalled();
  });

  it("if the server still answers AAL2-required, goes back to the code step with a plain message", async () => {
    await mount();
    await type($("#reset-mfa-code"), "123456");
    await click(btn("Verify"));
    m.updateUser.mockResolvedValue({
      data: null,
      error: { code: "insufficient_aal", message: "AAL2 session is required to update email or password when MFA is enabled." },
    });
    await type($("#new-password"), "correct horse 9");
    await type($("#confirm-password"), "correct horse 9");
    await click(btn("Update password"));
    expect(heading()).toBe("Two-factor verification");
    expect($("#reset-mfa-code")).toBeTruthy();
    expect($("[role=alert]").textContent).toBe("Please enter your authenticator code first, then set your new password.");
    expect(m.signOut).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe("ResetPassword: the AAL probe fails", () => {
  it("falls back to today's password form when the probe returns an error", async () => {
    m.aal.mockResolvedValue({ data: null, error: { message: "boom" } });
    await mount();
    expect(heading()).toBe("Set a new password");
    expect($("#new-password")).toBeTruthy();
    expect($("#reset-mfa-code")).toBeNull();
    expect(m.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("falls back to the password form when the probe throws", async () => {
    m.aal.mockRejectedValue(new Error("network down"));
    await mount();
    expect(heading()).toBe("Set a new password");
    expect($("#new-password")).toBeTruthy();
  });

  it("an expired-link error from the URL hash shows the expired screen, not a password form that can never save", async () => {
    window.location.hash = "#error=access_denied&error_description=Email+link+is+invalid+or+has+expired";
    m.aal.mockResolvedValue({ data: { currentLevel: null, nextLevel: null }, error: null });
    await mount();
    expect(heading()).toBe("This reset link no longer works");
    expect($("#new-password")).toBeNull();
  });
});

describe("ResetPassword: the link was rejected (expired, used, or replaced by a newer email)", () => {
  it("an error hash shows the expired screen, hides the password boxes and never probes MFA", async () => {
    window.location.hash = "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired";
    m.aal.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null });
    await mount();
    expect(heading()).toBe("This reset link no longer works");
    expect($("[data-testid=reset-expired]")).toBeTruthy();
    expect($("#new-password")).toBeNull();
    expect(btn("Send a new reset link")).toBeTruthy();
    expect(m.aal).not.toHaveBeenCalled();
    expect(m.updateUser).not.toHaveBeenCalled();
  });

  it("'Auth session missing' on save switches to the expired screen instead of a raw error", async () => {
    m.aal.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null });
    m.updateUser.mockResolvedValue({ data: null, error: { name: "AuthSessionMissingError", message: "Auth session missing!" } });
    await mount();
    await type($("#new-password"), "correct horse 9");
    await type($("#confirm-password"), "correct horse 9");
    await click(btn("Update password"));
    expect(heading()).toBe("This reset link no longer works");
    expect($("#new-password")).toBeNull();
    expect(m.signOut).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });
});
