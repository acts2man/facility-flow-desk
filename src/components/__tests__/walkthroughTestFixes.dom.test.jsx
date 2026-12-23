// @vitest-environment jsdom
// Fixes from the owner's walkthrough test, 2026-12-18:
//  - the pull-to-refresh box on the phone's Home tab has no transform at rest (a transform made every "fixed" bottom bar inside it scroll
//    away with the page, so Continue / Finish only showed near the top);
//  - the pause / stop panel says why its button is grey (the reason needs 20 characters; a photo skip alone does not unlock it);
//  - "Staff shortage" reads "Caregiver shortage" (the stored code is unchanged);
//  - every active maintenance item needs a photo only when it is Needs attention / Not met (the migration).
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React; // PullToRefresh.jsx relies on the app's automatic JSX runtime
vi.mock("@/components/overseer/PhotoCapture", () => ({ default: ({ label }) => <button type="button">{label}</button> }));

import PullToRefresh from "@/components/mobile/PullToRefresh";
import { StartInterruptionPanel } from "@/components/overseer/visit/InterruptionPanels";
import { OVER_REASON_LABELS, OVER_REASON_CODES } from "@/lib/overseerOverReason";

let host; let root;
async function mount(el) {
  host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(el); });
}
afterEach(() => { act(() => root.unmount()); host.remove(); });
function setValue(el, value) {
  Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(el, value);
}

describe("pull-to-refresh at rest", () => {
  it("draws no transform and no will-change, so a fixed bar inside it stays on screen", async () => {
    await mount(<PullToRefresh onRefresh={() => {}}><div data-testid="inside" style={{ position: "fixed", bottom: 0 }} /></PullToRefresh>);
    const box = host.firstElementChild;
    expect(box.style.transform).toBe("");
    expect(box.style.willChange).toBe("");
  });
});

describe("pause / stop panel", () => {
  it("names why Pause is grey: first the reason, then the length; never repeats the photo line", async () => {
    await mount(<StartInterruptionPanel walkthroughId="w1" onSubmit={() => {}} onCancel={() => {}} />);
    const why = () => host.querySelector('[data-testid="interrupt-blocked-reason"]')?.textContent || "";
    expect(why()).toBe("Choose a reason.");
    const radio = [...host.querySelectorAll('input[type="radio"]')].find((r) => r.closest("label")?.textContent.includes("Caregiver shortage"));
    expect(radio).toBeTruthy();
    await act(async () => { radio.click(); });
    const ta = host.querySelector("textarea");
    await act(async () => { setValue(ta, "Two called out"); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(why()).toMatch(/at least 20 characters \(you have 14\)/);
    await act(async () => { setValue(ta, "Two caregivers called out and I covered."); ta.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(why()).toBe("");
  });
});

describe("wording and the maintenance photo rule", () => {
  it("shows Caregiver shortage for the unchanged staff_shortage code", () => {
    expect(OVER_REASON_CODES).toContain("staff_shortage");
    expect(OVER_REASON_LABELS.staff_shortage).toBe("Caregiver shortage");
  });
  it("the migration moves every active maintenance item to required_if_problem and relabels both reports", () => {
    const sql = fs.readFileSync("supabase/migrations/20261218180500_maintenance_photo_if_problem_caregiver_shortage.sql", "utf8");
    expect(sql).toMatch(/set photo_requirement = 'required_if_problem'[\s\S]*category = 'maintenance'/);
    expect(sql).toMatch(/'overseer_accountability_report', 'overseer_my_reports'/);
    expect(sql).toMatch(/replace\(def, 'Staff shortage', 'Caregiver shortage'\)/);
  });
});
