// @vitest-environment jsdom
// The camera button's label on a real render of AnswerFields: "(required)" only while a photo is actually needed for the
// answer on screen, otherwise "(optional)". The rule itself is pinned in src/lib/__tests__/walkthroughPhotoRule.test.js.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

vi.mock("@/lib/overseerPortalApi", () => ({
  uploadWalkthroughPhoto: async () => ({ ok: false, error: "not used" }),
  photoUrl: async () => ({ ok: false }),
}));

import { AnswerFields } from "@/components/overseer/WalkthroughItemRow";

let host, root;
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const cameraLabel = () => {
  const b = Array.from(host.querySelectorAll("button")).find((x) => x.textContent.includes("Take photo"));
  return b ? b.textContent.trim() : null;
};
const show = async (photo_requirement, answer) => {
  await act(async () => {
    root.render(<AnswerFields item={{ id: "i1", photo_requirement }} answer={answer} onChange={() => {}} />);
  });
};

describe("the camera button label", () => {
  const CASES = [
    ["optional", {}, "Take photo (optional)"],
    ["optional", { status: "not_met" }, "Take photo (optional)"],
    ["required", {}, "Take photo (required)"],
    ["required", { status: "met" }, "Take photo (required)"],
    ["required", { status: "na" }, "Take photo (optional)"], // CHANGED 2026-12-11: was "(required)"; N/A with no photo is allowed, as on the server
    ["required_if_problem", {}, "Take photo (optional)"],
    ["required_if_problem", { status: "met" }, "Take photo (optional)"],
    ["required_if_problem", { status: "na" }, "Take photo (optional)"],
    ["required_if_problem", { status: "needs_attention" }, "Take photo (required)"],
    ["required_if_problem", { status: "not_met" }, "Take photo (required)"],
  ];
  for (const [req, answer, expected] of CASES) {
    it(`${req} + ${answer.status || "no answer"} -> "${expected}"`, async () => {
      await show(req, answer);
      expect(cameraLabel()).toBe(expected);
    });
  }
  it("the requirement lifts when a problem answer becomes Met, and the photo taken stays on screen", async () => {
    await show("required_if_problem", { status: "not_met", photo_paths: ["w/a.jpg"] });
    expect(cameraLabel()).toBe("Take photo (required)");
    expect(host.querySelectorAll("[aria-label='Remove photo']").length).toBe(1);
    await show("required_if_problem", { status: "met", photo_paths: ["w/a.jpg"] });
    expect(cameraLabel()).toBe("Take photo (optional)");
    expect(host.querySelectorAll("[aria-label='Remove photo']").length).toBe(1);
    expect(host.querySelector("[role=alert]")).toBeNull();
  });
});
