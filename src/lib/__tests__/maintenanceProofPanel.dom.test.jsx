// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

const st = vi.hoisted(() => ({ status: null, calls: [] }));
vi.mock("@/lib/maintenanceProofApi", () => ({
  proofStatus: async () => ({ ok: true, ...st.status }),
  proofPhotoUrls: async () => ({ ok: true, urls: {} }),
  uploadProofPhoto: async (...a) => { st.calls.push(["upload", ...a]); return { ok: true }; },
  proofSubmit: async (...a) => { st.calls.push(["submit", ...a]); return { ok: true }; },
  proofReview: async (...a) => { st.calls.push(["review", ...a]); return { ok: true }; },
}));
import MaintenanceProofPanel from "@/components/overseer/MaintenanceProofPanel";

async function mount() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(<MaintenanceProofPanel taskId="t1" />); });
  await act(async () => {});
  return { el, root };
}
const buttons = (el) => Array.from(el.querySelectorAll("button")).map((b) => b.textContent.trim());

beforeEach(() => { st.calls = []; document.body.innerHTML = ""; });

describe("MaintenanceProofPanel", () => {
  it("draws nothing while the switch is off", async () => {
    st.status = { enabled: false };
    const { el } = await mount();
    expect(el.innerHTML).toBe("");
  });
  it("draws nothing for a task that is not a repair", async () => {
    st.status = { enabled: true, applies: false };
    const { el } = await mount();
    expect(el.innerHTML).toBe("");
  });
  it("the doer sees a photo picker (camera or library, images only) and Submit once a photo exists", async () => {
    st.status = { enabled: true, applies: true, status: "pending", can_upload: true, can_submit: true, can_review: false, photos: [] };
    const { el } = await mount();
    const input = el.querySelector('input[type="file"]');
    expect(input).toBeTruthy();
    expect(input.getAttribute("accept")).toBe("image/*");
    expect(input.hasAttribute("capture")).toBe(false);
    expect(buttons(el)).toContain("Submit for approval");
    expect(buttons(el)).not.toContain("Approve");
  });
  it("a doer with no photo yet has no Submit button", async () => {
    st.status = { enabled: true, applies: true, status: "pending", can_upload: true, can_submit: false, photos: [] };
    const { el } = await mount();
    expect(buttons(el)).not.toContain("Submit for approval");
  });
  it("a submitted repair has no picker for the doer", async () => {
    st.status = { enabled: true, applies: true, status: "submitted", can_upload: false, can_submit: false, can_review: false, photos: [{ id: "p", path: "t1/a.jpg" }] };
    const { el } = await mount();
    expect(el.querySelector('input[type="file"]')).toBeNull();
    expect(el.textContent).toMatch(/waiting for a team lead/i);
  });
  it("a reviewer sees Approve and Send back, and Send back needs a note", async () => {
    st.status = { enabled: true, applies: true, status: "submitted", can_upload: false, can_submit: false, can_review: true, photos: [] };
    const { el } = await mount();
    expect(buttons(el)).toEqual(expect.arrayContaining(["Approve", "Send back"]));
    await act(async () => { Array.from(el.querySelectorAll("button")).find((b) => b.textContent.trim() === "Send back").click(); });
    const go = Array.from(el.querySelectorAll("button")).find((b) => b.textContent.trim() === "Send it back");
    expect(go.disabled).toBe(true);
    expect(el.textContent).toMatch(/Tell them what to fix/);
  });
  it("Approve calls the review function", async () => {
    st.status = { enabled: true, applies: true, status: "submitted", can_review: true, photos: [] };
    const { el } = await mount();
    await act(async () => { Array.from(el.querySelectorAll("button")).find((b) => b.textContent.trim() === "Approve").click(); });
    expect(st.calls).toEqual([["review", "t1", "approve"]]);
  });
  it("shows why it was sent back", async () => {
    st.status = { enabled: true, applies: true, status: "rework", can_upload: true, review_note: "Too dark", photos: [] };
    const { el } = await mount();
    expect(el.textContent).toMatch(/Too dark/);
  });
});
