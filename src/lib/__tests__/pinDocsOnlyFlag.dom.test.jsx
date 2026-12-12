// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import SensitiveDocLink from "@/components/security/SensitiveDocLink";
import PinLockedDocActions from "@/components/security/PinLockedDocActions";

const h = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn() }));
vi.mock("@/api/base44Client", () => {
  const base44 = { functions: { invoke: (...a) => h.invoke(...a) }, entities: {}, auth: { me: async () => null } };
  return { base44, default: base44 };
});
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { storage: { from: () => ({ createSignedUrl: vi.fn() }) } } }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

const TEAM_LEAD = { can_access: true, can_access_docs: false, has_pin: true, locked: false };
const RSC = { can_access: true, can_access_docs: true, has_pin: true, locked: false };

let host, root;
async function mount(el) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(el));
  return host;
}
const click = (el) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const pinInput = () => document.body.querySelector('input[type="password"]');

beforeEach(() => { h.invoke.mockReset(); h.toast.mockReset(); });
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); document.body.innerHTML = ""; });

describe("SensitiveDocLink", () => {
  const el = (
    <SensitiveDocLink documentType="cheema_packet" documentId="d1" residentId="r1" fileUrl="https://x/y.pdf">Open it</SensitiveDocLink>
  );
  it("Team Lead: Cheema packet opens the PIN prompt (it carries an SSN)", async () => {
    h.invoke.mockResolvedValue({ data: TEAM_LEAD });
    const m = await mount(el);
    await click([...m.querySelectorAll("button")].find((b) => b.textContent.includes("Open it")));
    expect(h.toast).not.toHaveBeenCalled();
    expect(pinInput()).not.toBeNull();
  });
  it("Team Lead: Social Security Card opens the PIN prompt", async () => {
    h.invoke.mockResolvedValue({ data: TEAM_LEAD });
    const m = await mount(
      <SensitiveDocLink documentType="social_security_card" documentId="d1" residentId="r1" fileUrl="https://x/y.pdf">Open it</SensitiveDocLink>
    );
    await click([...m.querySelectorAll("button")].find((b) => b.textContent.includes("Open it")));
    expect(pinInput()).not.toBeNull();
  });
  it("RSC: PIN prompt opens", async () => {
    h.invoke.mockResolvedValue({ data: RSC });
    const m = await mount(el);
    await click([...m.querySelectorAll("button")].find((b) => b.textContent.includes("Open it")));
    expect(pinInput()).not.toBeNull();
  });
});

describe("PinLockedDocActions (staff, by type)", () => {
  const w9 = <PinLockedDocActions kind="staff" docType="w9" documentId="d1" showDelete viewClassName="v" deleteClassName="d" />;
  const ach = <PinLockedDocActions kind="staff" docType="ach" documentId="d1" showDelete viewClassName="v" deleteClassName="d" />;
  for (const [which, cls] of [["view", ".v"], ["delete", ".d"]]) {
    it(`Team Lead: staff W-9 ${which} opens the PIN dialog`, async () => {
      h.invoke.mockResolvedValue({ data: TEAM_LEAD });
      const m = await mount(w9);
      await click(m.querySelector(cls));
      expect(h.toast).not.toHaveBeenCalled();
      expect(pinInput()).not.toBeNull();
    });
    it(`Team Lead: staff ACH ${which} toasts and never opens a PIN dialog`, async () => {
      h.invoke.mockResolvedValue({ data: TEAM_LEAD });
      const m = await mount(ach);
      await click(m.querySelector(cls));
      expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "You don't have permission to view this document." }));
      expect(pinInput()).toBeNull();
    });
    it(`RSC: staff ACH ${which} opens the PIN dialog`, async () => {
      h.invoke.mockResolvedValue({ data: RSC });
      const m = await mount(ach);
      await click(m.querySelector(cls));
      expect(pinInput()).not.toBeNull();
    });
  }
});

describe("PinLockedDocActions (resident ACH / Credit Card form)", () => {
  const el = <PinLockedDocActions documentId="d1" showDelete viewClassName="v" deleteClassName="d" />;
  for (const [which, cls] of [["view", ".v"], ["delete", ".d"]]) {
    it(`Team Lead: ${which} button toasts and never opens a PIN dialog`, async () => {
      h.invoke.mockResolvedValue({ data: TEAM_LEAD });
      const m = await mount(el);
      await click(m.querySelector(cls));
      expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "You don't have permission to view this document." }));
      expect(pinInput()).toBeNull();
    });
    it(`RSC: ${which} button opens the PIN dialog`, async () => {
      h.invoke.mockResolvedValue({ data: RSC });
      const m = await mount(el);
      await click(m.querySelector(cls));
      expect(pinInput()).not.toBeNull();
    });
  }
});
