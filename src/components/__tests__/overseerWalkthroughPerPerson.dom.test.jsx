// @vitest-environment jsdom
// Contract v1.5 addendum R1, through the real WalkthroughForm: a person item (per_resident) lists one row per person, each with its own
// name box and answer; a name that already exists on the item (ignoring case and spaces) reuses that row; a never-saved row is deleted;
// a saved row is "removed" by re-saving it as N/A and its name locks; with every row removed the item shows nobody and Submit is not blocked.
// Only the API, the access hook and the photo control are replaced. The arrival and departure blocks belong to another chat and are not exercised.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Added when #1387 was rebased onto main: main's WalkthroughForm reads the signed-in login (useAuth) and the phone width (useIsMobile -> matchMedia).
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-test-1" }, actualUser: { id: "user-test-1" } }) }));

const ITEMS = [
  { id: "i-plain", code: "P01", section: "physical_plant", section_label: "Physical plant", sort: 1, label: "Plain item", per_resident: false, photo_requirement: "optional" },
  { id: "i-res", code: "R01", section: "resident_check", section_label: "Resident check", sort: 2, label: "Person item", per_resident: true, photo_requirement: "optional" },
];
const api = vi.hoisted(() => ({ saveAnswers: null, fail: false }));
vi.mock("@/lib/overseerPortalApi", () => ({
  walkthroughItemsList: vi.fn(async () => ({ ok: true, items: ITEMS })),
  walkthroughStart: vi.fn(async () => ({ ok: true, walkthrough: { id: "wt-1", arrival_at: "2026-12-07T16:00:00Z" } })),
  stampArrival: vi.fn(async () => ({ ok: true })),
  stampDeparture: vi.fn(async () => ({ ok: true })),
  setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: vi.fn(async () => ({ ok: true })),
  newClientKey: () => "ck-1",
  saveAnswers: (...a) => api.saveAnswers(...a),
  // The departure step reads the visit (#1421's over-time check): not over time here. Same answer main gave its other form tests.
  visitGet: vi.fn(async () => ({ ok: true, practice: false, visit: { enforce: true, over: false, closed: false, no_checkout: false } })),
  visitSetOverReason: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/components/overseer/PhotoCapture", () => ({ default: () => null }));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";

let host; let root; let calls;

const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
const q = (sel, scope = document) => scope.querySelector(sel);
const qa = (sel, scope = document) => Array.from(scope.querySelectorAll(sel));
const button = (label, scope = document) => qa("button", scope).find((b) => text(b) === label || b.getAttribute("aria-label") === label);
const rows = () => qa("[data-row-key]");
const nameBox = (row) => q("input", row);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function type(el, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function blur(el) { await act(async () => { el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); }); }
async function autosave() { await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); }
/** Add a person: press "Add another person", type the name, leave the box. */
async function addPerson(name) {
  await click(button("Add another person"));
  const row = rows().at(-1);
  await type(nameBox(row), name);
  await blur(nameBox(row));
  return rows().at(-1);
}
const rowFor = (name) => rows().find((r) => nameBox(r).value.trim().toLowerCase() === name.trim().toLowerCase());
const lastSent = () => calls.at(-1)?.answers;
const allSent = () => calls.flatMap((c) => c.answers);

beforeEach(async () => {
  window.localStorage.clear(); // the mocked client key is always the same, so a draft would leak from one test into the next
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  calls = [];
  api.saveAnswers = vi.fn(async (id, answers) => { calls.push({ id, answers }); return api.fail ? { ok: false } : { ok: true, saved: answers.length }; });
  api.fail = false;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<WalkthroughForm sectionsStartOpen facilityId="f1" />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await click(button("Start"));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.useRealTimers();
});

describe("person item: one row per person", () => {
  it("lists nobody at first, with a button to add a person and the no-full-names warning", () => {
    expect(rows()).toHaveLength(0);
    expect(q('[data-testid="person-rows-empty"]')).not.toBeNull();
    expect(button("Add another person")).toBeTruthy();
    expect(text(document.body)).toContain("No full names. Use first name or room.");
  });

  it("the name box allows 60 characters", async () => {
    await click(button("Add another person"));
    expect(nameBox(rows()[0]).getAttribute("maxlength")).toBe("60");
  });

  it("two people on one item are saved as two answers on that item, each with its own name and answer", async () => {
    const mary = await addPerson("Mary");
    await click(button("Met", mary));
    const jose = await addPerson("Jose");
    await click(button("Needs attention", jose));
    await autosave();
    expect(allSent().map((a) => [a.item_id, a.resident_label, a.status]).sort()).toEqual([
      ["i-res", "Jose", "needs_attention"],
      ["i-res", "Mary", "met"],
    ]);
  });

  it("answering a row commits its name even when the name box never lost focus", async () => {
    await click(button("Add another person"));
    await type(nameBox(rows()[0]), "Ann"); // no blur
    await click(button("Met", rows()[0]));
    await autosave();
    expect(lastSent()).toEqual([expect.objectContaining({ resident_label: "Ann", status: "met" })]);
  });

  it("a half-typed name is never saved", async () => {
    await click(button("Add another person"));
    await click(button("Met", rows()[0])); // answered before it has a name
    expect(text(rows()[0])).toContain("Type a first name or room for this row.");
    expect(button("Continue to departure").disabled).toBe(true);
    await type(nameBox(rows()[0]), "Mar");
    await autosave();
    expect(calls).toHaveLength(0);
    await type(nameBox(rows()[0]), "Mary");
    await blur(nameBox(rows()[0]));
    await autosave();
    expect(allSent().map((a) => a.resident_label)).toEqual(["Mary"]);
  });

  it("Continue to departure settles a name that was still being typed, so the answered row is saved", async () => {
    await click(button("Add another person"));
    await click(button("Met", rows()[0]));
    await type(nameBox(rows()[0]), "Ann"); // never left the box
    await autosave();
    expect(calls).toHaveLength(0);
    await click(button("Continue to departure"));
    await autosave();
    expect(allSent().map((a) => [a.resident_label, a.status])).toEqual([["Ann", "met"]]);
  });
});

describe("the same name is the same row", () => {
  it("typing an existing name again (other case, extra spaces) reuses the row and never sends two", async () => {
    const mary = await addPerson("Mary");
    await click(button("Met", mary));
    await addPerson("  mARY ");
    expect(rows()).toHaveLength(1);
    expect(text(document.body)).toContain("already on this list, so that row was reused");
    await autosave();
    for (const c of calls) {
      const names = c.answers.map((a) => a.resident_label.trim().toLowerCase());
      expect(new Set(names).size).toBe(names.length);
    }
    expect(lastSent()).toEqual([expect.objectContaining({ resident_label: "Mary", status: "met" })]);
  });

  it("a name removed as N/A and then added again reuses that row, and only one Mary is ever sent", async () => {
    const mary = await addPerson("Mary");
    await click(button("Met", mary));
    await autosave();
    await click(button("Remove Mary"));
    await autosave();
    expect(lastSent()).toEqual([expect.objectContaining({ resident_label: "Mary", status: "na", urgent: false, photo_paths: [] })]);
    expect(rows()).toHaveLength(0);

    await addPerson("MARY ");
    expect(rows()).toHaveLength(1);
    expect(text(document.body)).toContain("already on this list");
    await click(button("Needs attention", rows()[0]));
    await autosave();
    expect(lastSent()).toEqual([expect.objectContaining({ resident_label: "Mary", status: "needs_attention" })]);
    for (const c of calls) {
      const names = c.answers.map((a) => a.resident_label.trim().toLowerCase());
      expect(new Set(names).size).toBe(names.length);
    }
  });
});

describe("removing a row", () => {
  it("a row that was never saved is deleted outright and nothing is sent", async () => {
    const tom = await addPerson("Tom");
    await click(button("Met", tom));
    await click(button("Remove Tom")); // before the autosave
    await autosave();
    expect(rows()).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("a saved row locks its name and is removed by re-saving it as N/A", async () => {
    const mary = await addPerson("Mary");
    await click(button("Met", mary));
    await autosave();
    const box = nameBox(rowFor("Mary"));
    expect(box.disabled || box.readOnly).toBe(true);
    expect(text(rowFor("Mary"))).toContain("This name is saved.");
    await click(button("Remove Mary"));
    expect(rows()).toHaveLength(0);
    await autosave();
    expect(lastSent()).toEqual([expect.objectContaining({ item_id: "i-res", resident_label: "Mary", status: "na" })]);
  });

  it("a row removed while its save is still in flight is sent as N/A right after, so it cannot become a task", async () => {
    let release;
    api.saveAnswers = vi.fn((id, answers) => new Promise((resolve) => { calls.push({ id, answers }); release = () => resolve({ ok: true }); }));
    const tom = await addPerson("Tom");
    await click(button("Needs attention", tom));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); // the save starts and waits
    expect(calls).toHaveLength(1);
    await click(button("Remove Tom")); // not saved yet, so the screen deletes it
    expect(rows()).toHaveLength(0);
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.at(-1).answers).toEqual([expect.objectContaining({ resident_label: "Tom", status: "na", urgent: false })]);
  });

  it("with every row removed the item says nobody is listed, and moving on is still allowed", async () => {
    const mary = await addPerson("Mary");
    await click(button("Met", mary));
    await autosave();
    await click(button("Remove Mary"));
    await autosave();
    expect(rows()).toHaveLength(0);
    expect(text(q('[data-testid="person-rows-empty"]'))).toBe("No one is listed. This item stays unanswered. You can still submit.");
    expect(button("Continue to departure").disabled).toBe(false);
    expect(q('[role="alert"]')).toBeNull();
  });
});

describe("an ordinary item is saved whole every time", () => {
  it("a note typed after the first save is sent with the status it belongs to", async () => {
    const plain = q('[data-item-id="i-plain"]');
    await click(button("Met", plain));
    await autosave();
    expect(calls).toHaveLength(1);
    await type(q("textarea", plain), "checked twice");
    await autosave();
    expect(calls).toHaveLength(2);
    expect(lastSent()).toEqual([expect.objectContaining({ item_id: "i-plain", status: "met", note: "checked twice" })]);
    expect(Object.keys(lastSent()[0])).not.toContain("resident_label");
  });
});
