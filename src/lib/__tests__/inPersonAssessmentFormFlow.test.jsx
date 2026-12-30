// @vitest-environment jsdom
// Behaviour of the revamped Full Assessment form: steps, Save & Next order,
// device-only autosave (never the database), draft restore, completion.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";

const m = vi.hoisted(() => ({
  create: vi.fn(async (d) => ({ id: "ipa-new", ...d })),
  update: vi.fn(async (id, d) => ({ id, ...d })),
  leadUpdate: vi.fn(async () => ({})),
  eventCreate: vi.fn(async () => ({})),
}));
vi.mock("@/api/base44Client", () => ({
  base44: {
    auth: { me: async () => ({ id: "u1", email: "a@b.c" }) },
    entities: {
      FunctionalAssignment: { filter: async () => [] },
      PreAssessment: { filter: async () => [] },
      PayerAlias: { list: async () => [] },
      InPersonAssessment: { create: m.create, update: m.update },
      Lead: { update: m.leadUpdate },
      LeadEvent: { create: m.eventCreate },
    },
  },
}));

import InPersonAssessmentForm from "@/components/assessment/InPersonAssessmentForm";
import { draftKey, saveDraft } from "@/lib/assessmentDraft";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const LEAD = { id: "lead-1", first_name: "Ada", last_name: "Lovelace", date_of_birth: "1940-01-01" };
let host, root, onOpenChange, onSaved;

const render = async (props = {}) => {
  onOpenChange = vi.fn(); onSaved = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}><MemoryRouter>
        <InPersonAssessmentForm open onOpenChange={onOpenChange} leadId="lead-1" lead={LEAD} existing={null} onSaved={onSaved} {...props} />
      </MemoryRouter></QueryClientProvider>
    );
  });
};
const q = (sel) => document.body.querySelector(sel);
const btn = (text) => [...document.body.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
const click = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); };
const stepText = () => document.body.textContent.match(/Step \d+ of \d+ - [^S]*?(?=\d+% answered)/)?.[0] ?? "";
const type = async (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};

beforeEach(() => {
  localStorage.clear();
  Object.values(m).forEach((f) => f.mockClear());
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

describe("steps", () => {
  it("shows 'Step N of 13 - Name', Save & Next moves forward, Back moves back, last data step says Review", async () => {
    await render();
    expect(document.body.textContent).toContain("Step 1 of 13 - Demographics");
    await click(btn("Save & Next"));
    expect(document.body.textContent).toContain("Step 2 of 13 - Background");
    await click(btn("Back"));
    expect(document.body.textContent).toContain("Step 1 of 13 - Demographics");
    for (let i = 0; i < 10; i++) await click(btn("Save & Next"));
    expect(document.body.textContent).toContain("Step 11 of 13");
    expect(btn("Review")).toBeUndefined();
    await click(btn("Save & Next"));
    expect(document.body.textContent).toContain("Step 12 of 13 - Sign-off");
    expect(btn("Save & Next")).toBeUndefined();
    await click(btn("Review"));
    expect(document.body.textContent).toContain("Step 13 of 13 - Review & Sign-off");
  });

  it("the step list jumps to a step and flags missing-required with a red dot", async () => {
    await render();
    const rail = q("aside");
    expect(rail.querySelectorAll('[aria-label="required field missing"]').length).toBe(4);
    await click([...rail.querySelectorAll("button")].find((b) => b.textContent.includes("Cognition")));
    expect(document.body.textContent).toContain("Step 4 of 13 - Cognition");
  });

  it("moves focus to the top of the step on change", async () => {
    await render();
    await click(btn("Save & Next"));
    expect(document.activeElement?.tagName).toBe("H2");
    expect(document.activeElement.textContent).toBe("Background");
  });

  it("Save & Next never blocks on required fields and says what is required on the step", async () => {
    await render();
    expect(document.body.textContent).toContain("Weight is required to finish");
    await click(btn("Save & Next"));
    expect(document.body.textContent).toContain("Step 2 of 13");
  });
});

describe("Save & Next order, autosave and drafts (device only)", () => {
  it("saves the draft, then moves; the stored step is the one you landed on", async () => {
    await render();
    await type(q('input[type="number"]'), "150");
    const order = [];
    const orig = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (k, v) { order.push(["save", document.body.textContent.match(/Step (\d+) of/)[1]]); orig.call(this, k, v); });
    await click(btn("Save & Next"));
    spy.mockRestore();
    expect(order[0]).toEqual(["save", "1"]);      // written while still on step 1 (then again with step 2 stored)
    expect(JSON.parse(localStorage.getItem(draftKey("lead-1"))).step).toBe(1);
    expect(document.body.textContent).toContain("Step 2 of 13");
  });

  it("autosaves a few seconds after typing stops, and only to the device", async () => {
    vi.useFakeTimers();
    await render();
    await type(q('input[type="number"]'), "150");
    expect(localStorage.getItem(draftKey("lead-1"))).toBeNull();
    await act(async () => { vi.advanceTimersByTime(2600); });
    const d = JSON.parse(localStorage.getItem(draftKey("lead-1")));
    expect(d.form.weight_lbs).toBe("150");
    expect(document.body.textContent).toContain("Saved just now");
    expect(m.create).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    expect(m.leadUpdate).not.toHaveBeenCalled();
    expect(m.eventCreate).not.toHaveBeenCalled();
  });

  it("Save draft & close keeps the typed text and closes; nothing reaches the database", async () => {
    await render();
    await type(q('input[type="number"]'), "133");
    await click(btn("Save draft & close"));
    expect(JSON.parse(localStorage.getItem(draftKey("lead-1"))).form.weight_lbs).toBe("133");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    for (const f of Object.values(m)) expect(f).not.toHaveBeenCalled();
  });

  it("reopening restores the draft and the step", async () => {
    saveDraft("lead-1", { form: { weight_lbs: "141", likes: "tea" }, step: 3 });
    await render();
    expect(document.body.textContent).toContain("Step 4 of 13 - Cognition");
    expect(document.body.textContent).toContain("Restored your draft");
    await click([...q("aside").querySelectorAll("button")].find((b) => b.textContent.includes("Demographics")));
    expect(q('input[type="number"]').value).toBe("141");
  });

  it("Discard draft returns to the saved state and removes the draft", async () => {
    saveDraft("lead-1", { form: { weight_lbs: "141" }, step: 2 });
    await render();
    await click(btn("Discard draft"));
    expect(localStorage.getItem(draftKey("lead-1"))).toBeNull();
    expect(document.body.textContent).toContain("Step 1 of 13");
    expect(q('input[type="number"]').value).toBe("");
  });
});

describe("Review & Sign-off completes through the existing mutation", () => {
  it("Complete is off until the 5 required items are filled; each missing item jumps to its step", async () => {
    await render();
    await click([...q("aside").querySelectorAll("button")].find((b) => b.textContent.includes("Review")));
    expect(btn("Complete assessment").disabled).toBe(true);
    await click(btn("Go to Mobility & ADLs"));
    expect(document.body.textContent).toContain("Step 3 of 13 - Mobility & ADLs");
    expect(m.create).not.toHaveBeenCalled();
  });

  it("with all three filled, Complete runs create(status complete) -> Lead to decision -> stage event -> onSaved, and clears the draft", async () => {
    saveDraft("lead-1", { form: { weight_lbs: "150", fall_history: "No", elopement_risk: "Low", ambulatory_status: "Independent", oxygen_flow_rate: "N/A" }, step: 12 });
    await render();
    const complete = btn("Complete assessment");
    expect(complete.disabled).toBe(false);
    await click(complete);
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.create.mock.calls[0][0]).toMatchObject({ resident_id: "lead-1", status: "complete", weight_lbs: "150", fall_history: false, elopement_risk: "Low" });
    expect(m.leadUpdate).toHaveBeenCalledWith("lead-1", expect.objectContaining({ status: "decision" }));
    expect(m.eventCreate).toHaveBeenCalledWith(expect.objectContaining({ event_type: "stage_change", from_stage: "full_assessment", to_stage: "decision" }));
    expect(onSaved).toHaveBeenCalled();
    expect(localStorage.getItem(draftKey("lead-1"))).toBeNull();
  });
});

describe("source guards", () => {
  const src = readFileSync("src/components/assessment/InPersonAssessmentForm.jsx", "utf8");
  it("the only call sites of the completion writes are inside the one mutation, and draft code never touches them", () => {
    expect((src.match(/InPersonAssessment\.(create|update)\(/g) || []).length).toBe(2);
    expect((src.match(/entities\.Lead\.update\(/g) || []).length).toBe(1);
    expect((src.match(/mutation\.mutate\(/g) || []).length).toBe(1);
    const flush = src.slice(src.indexOf("const flushDraft"), src.indexOf("// A few seconds after typing stops"));
    expect(flush).not.toMatch(/mutate|entities\./);
  });
});
