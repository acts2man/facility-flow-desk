// @vitest-environment jsdom
// BUILD 2 + the note-draft part of BUILD 1 + the client side of BUILD 3:
//  - when Submit is blocked the screen lists EVERY wrong or missing item, each tappable, each with a plain reason (it used to show only the first);
//  - a note typed on a walkthrough item is saved on the phone on every keystroke and is back after a reload;
//  - an answer for an item the server no longer offers stays on the phone but is not sent;
//  - the bathroom item (P21B) says "bathroom", not "first name or room".
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import {
  allBlockers, firstBlocker, onlyKnownItems, rowWording, rowBlocker, PHOTO_BLOCKER_MESSAGE, ROW_WORDING_BY_CODE,
} from "@/lib/walkthroughAnswers";
import { findBlockerTarget, scrollToBlocker } from "@/lib/blockerJump";
import BlockerList, { blockerHeading } from "@/components/overseer/BlockerList";
import { useWalkthroughAnswers } from "@/hooks/useWalkthroughAnswers";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

const FA = "11111111-1111-4111-8111-111111111111";
const USER = "99999999-9999-4999-8999-999999999999";
const state = vi.hoisted(() => ({ saveCalls: [] }));
const ITEMS = vi.hoisted(() => ([
  { id: "i1", code: "P21", section: "s1", section_label: "Kitchen", label: "Hot water", sort: 1, photo_requirement: "required", category: "maintenance" },
  { id: "i2", code: "P22", section: "s1", section_label: "Kitchen", label: "Fridge temperature", sort: 2, photo_requirement: "required", category: "maintenance" },
  { id: "i3", code: "X03", section: "s2", section_label: "Exterior", label: "Walkways and steps", sort: 3, photo_requirement: "required_if_problem", category: "cleaning" },
  { id: "i4", code: "P21B", section: "s2", section_label: "Exterior", label: "Hot water at each bathroom", sort: 4, photo_requirement: "required", per_resident: true, category: "maintenance" },
]));
vi.mock("@/api/base44Client", () => ({ base44: { entities: { Room: { filter: async () => [] } } } }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: async () => ({ data: null, error: null }) } })); // no Home Setup saved: one row each
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: USER }, actualUser: { id: USER } }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => ({ loading: false, access: { portal_open: true } }) }));
vi.mock("@/lib/dateLA", async (orig) => ({ ...(await orig()), todayLA: () => "2026-12-03" }));
vi.mock("@/lib/overseerPortalApi", () => ({
  newClientKey: () => "key-1",
  walkthroughItemsList: async () => ({ ok: true, items: ITEMS }),
  walkthroughStart: async () => ({ ok: true, walkthrough: { id: "w1", status: "draft", facility_id: "11111111-1111-4111-8111-111111111111", arrival_at: "2026-12-03T17:00:00Z", departure_at: null } }),
  stampArrival: async () => ({ ok: true, arrival_at: "2026-12-03T17:00:00Z" }),
  stampDeparture: async () => ({ ok: true, departure_at: "2026-12-03T18:00:00Z" }),
  saveAnswers: async (id, patch) => { state.saveCalls.push({ id, patch }); return { ok: true }; },
  setWalkthroughFixPlan: async () => ({ ok: true, saved: 0, extras: 0 }), submitWalkthrough: async () => ({ ok: true, tasks_created: 0, urgent_alerts: 0 }),
  uploadWalkthroughPhoto: async () => ({ ok: true, path: "w1/p.jpg" }),
  photoUrl: async () => ({ ok: false }),
  visitGet: async () => ({ ok: true, practice: false, visit: { enforce: true, over: false, closed: false, no_checkout: false } }),
  visitSetOverReason: async () => ({ ok: true }),
}));

import WalkthroughForm from "@/components/overseer/WalkthroughForm";

const item = (over) => ({ id: "a", label: "A", photo_requirement: "required", ...over });
const ans = (status, over = {}) => ({ status, photo_paths: [], ...over });

describe("allBlockers", () => {
  const items = [item({ id: "a", label: "A" }), item({ id: "b", label: "B" }), item({ id: "c", label: "C", photo_requirement: "optional" }), item({ id: "d", label: "D", photo_requirement: "required_if_problem" })];
  it("lists every blocked item in order, not only the first, with a plain reason each", () => {
    const map = { a: ans("met"), b: ans("needs_attention"), c: ans("met"), d: ans("not_met") };
    const all = allBlockers(items, map);
    expect(all.map((b) => b.item.id)).toEqual(["a", "b", "d"]);
    expect(all.every((b) => b.message === PHOTO_BLOCKER_MESSAGE)).toBe(true);
    expect(firstBlocker(items, map).item.id).toBe("a"); // the old function still answers with the first of them
  });
  it("is empty exactly when firstBlocker is null", () => {
    for (const map of [{}, { a: ans("na"), b: ans("na"), d: ans("met") }, { a: ans("met", { photo_paths: ["p"] }), b: ans("met", { photo_paths: ["p"] }) }]) {
      expect(allBlockers(items, map).length === 0).toBe(firstBlocker(items, map) === null);
      expect(allBlockers(items, map)).toEqual([]);
    }
  });
  it("a person row is listed with its own key and name, and a missing name and a duplicate name each give their own reason", () => {
    const p = item({ id: "p", per_resident: true, label: "Bathrooms", photo_requirement: "optional" });
    const map = {
      "p#1": { key: "p#1", item_id: "p", row_id: "1", status: "met", resident_label: "", named: false, photo_paths: [] },
      "p#2": { key: "p#2", item_id: "p", row_id: "2", status: "met", resident_label: "Hall", named: true, photo_paths: [] },
      "p#3": { key: "p#3", item_id: "p", row_id: "3", status: "met", resident_label: "hall", named: true, photo_paths: [] },
    };
    const all = allBlockers([p], map);
    expect(all.map((b) => b.rowKey)).toEqual(["p#1", "p#2", "p#3"].filter((k) => all.some((b) => b.rowKey === k)));
    expect(all.find((b) => b.rowKey === "p#1").message).toBe("Type a first name or room for this row.");
    expect(all.some((b) => b.message === "Another row on this item already has this name.")).toBe(true);
  });
  it("N/A with no photo never blocks, on a required item, whatever the item is (P21, P22 and P39 are 'required')", () => {
    const required = ["P21", "P22", "P39"].map((code) => item({ id: code, code, label: code, photo_requirement: "required" }));
    const map = Object.fromEntries(required.map((r) => [r.id, ans("na")]));
    expect(allBlockers(required, map)).toEqual([]);
    expect(allBlockers(required, Object.fromEntries(required.map((r) => [r.id, ans("met")]))).length).toBe(3); // Met still needs the photo
  });
});

describe("BlockerList and the jump", () => {
  let host, root;
  afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); root = host = null; });
  it("heading counts them; each line is a 44px tap target that calls onJump with its blocker", async () => {
    expect(blockerHeading(1)).toBe("1 thing to fix before you can send this:");
    expect(blockerHeading(3)).toBe("3 things to fix before you can send this:");
    const blockers = [{ item: { id: "a", label: "A" }, rowKey: null, rowLabel: "", message: "Needs a photo" }, { item: { id: "p", label: "Baths" }, rowKey: "p#1", rowLabel: "Hall", message: "Type a name" }];
    const onJump = vi.fn();
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root.render(<BlockerList blockers={blockers} onJump={onJump} />); });
    const lines = [...host.querySelectorAll('[data-testid="blocker-jump"]')];
    expect(lines.length).toBe(2);
    expect(lines.every((l) => l.className.includes("min-h-[44px]"))).toBe(true);
    expect(lines[1].textContent).toContain("Baths (Hall)");
    expect(lines[1].textContent).toContain("Type a name");
    await act(async () => { lines[1].dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(onJump).toHaveBeenCalledWith(blockers[1]);
  });
  it("renders nothing when there is nothing to fix", async () => {
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root.render(<BlockerList blockers={[]} onJump={() => {}} />); });
    expect(host.innerHTML).toBe("");
  });
  it("findBlockerTarget prefers the person row, falls back to the item, and scrollToBlocker scrolls and focuses", () => {
    document.body.innerHTML = '<div data-item-id="i1"><textarea id="t"></textarea></div><div data-item-id="p"><div data-row-key="p#1"><input id="n"/></div></div>';
    Element.prototype.scrollIntoView = vi.fn();
    expect(findBlockerTarget(document, { item: { id: "p" }, rowKey: "p#1" }).getAttribute("data-row-key")).toBe("p#1");
    expect(findBlockerTarget(document, { item: { id: "i1" }, rowKey: null }).getAttribute("data-item-id")).toBe("i1");
    expect(findBlockerTarget(document, { item: { id: "gone" }, rowKey: null })).toBeNull();
    expect(scrollToBlocker(document, { item: { id: "p" }, rowKey: "p#1" })).toBe(true);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(document.activeElement.id).toBe("n");
    expect(scrollToBlocker(document, { item: { id: "gone" }, rowKey: null })).toBe(false);
    document.body.innerHTML = "";
  });
});

describe("WalkthroughForm: the whole list on screen and the jump", () => {
  let container, root;
  const wait = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const byText = (t, scope = container) => [...scope.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
  const click = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await wait(); };
  beforeEach(() => {
    window.localStorage.clear(); state.saveCalls = []; Element.prototype.scrollIntoView = vi.fn();
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 375 });
    window.matchMedia = (q) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} });
  });
  afterEach(async () => { if (root) await act(async () => root.unmount()); container?.remove(); root = container = null; document.body.innerHTML = ""; });
  async function toItems() {
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
    await act(async () => { root.render(<WalkthroughForm sectionsStartOpen facilityId={FA} />); });
    await wait();
    if (!byText("Start")) throw new Error("no Start button: " + container.textContent);
    await click(byText("Start"));
    if (byText("Continue")) await click(byText("Continue")); // the arrival step, when the start did not already go past it
  }
  const rowFor = (id) => [...container.querySelectorAll("[data-item-id]")].find((e) => e.getAttribute("data-item-id") === id);

  it("three blocked items show three lines (not one); tapping a line opens a collapsed section and scrolls to that item; N/A clears one", async () => {
    await toItems();
    await click(byText("Met", rowFor("i1")));
    await click(byText("Met", rowFor("i2")));
    await click(byText("Needs attention", rowFor("i3")));
    const list = container.querySelector('[data-testid="blocker-list"]');
    expect(list).not.toBeNull();
    expect(list.querySelectorAll('[data-testid="blocker-jump"]').length).toBe(3);
    expect(list.textContent).toContain("Hot water");
    expect(list.textContent).toContain("Fridge temperature");
    expect(list.textContent).toContain("Walkways and steps");
    expect(list.textContent).toContain("3 things to fix");
    expect(byText("Continue to departure").disabled).toBe(true);

    // collapse the Exterior section, then jump to its item from the list
    await click(byText("Exterior", container) || [...container.querySelectorAll("button")].find((b) => b.textContent.includes("Exterior")));
    expect(rowFor("i3")).toBeUndefined();
    const line = [...list.querySelectorAll('[data-testid="blocker-jump"]')].find((b) => b.textContent.includes("Walkways"));
    await click(line);
    expect(rowFor("i3")).toBeDefined(); // the section is open again
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(Element.prototype.scrollIntoView.mock.instances.some((el) => el.getAttribute("data-item-id") === "i3")).toBe(true);

    // N/A with no photo on a required item clears that line
    await click(byText("N/A", rowFor("i1")));
    expect(container.querySelectorAll('[data-testid="blocker-jump"]').length).toBe(2);
  });

  it("the bathroom item says bathroom, and a nameless bathroom row is its own line with the bathroom wording", async () => {
    await toItems();
    const bath = rowFor("i4");
    expect(bath.textContent).toContain("Add another bathroom");
    expect(bath.textContent).not.toContain("Add another person");
    expect(bath.textContent).toContain("One row for each bathroom");
    await click(byText("Add another bathroom", bath));
    expect(rowFor("i4").querySelector('input[placeholder="Bathroom (for example Hall bath)"]')).not.toBeNull();
    // Since 2026-12-18 the item starts with one row from Home Setup ("Bathroom 1"); the added row is the nameless one.
    expect(rowFor("i4").querySelector('input[value="Bathroom 1"]')).not.toBeNull();
    const mets = [...rowFor("i4").querySelectorAll("button")].filter((b) => b.textContent.trim() === "Met");
    await click(mets[mets.length - 1]);
    expect(container.querySelector('[data-testid="blocker-list"]').textContent).toContain(ROW_WORDING_BY_CODE.P21B.needName);
  });
});

describe("rowWording", () => {
  it("only P21B has bathroom wording; person items keep the person wording", () => {
    expect(rowWording({ code: "P21B" }).addLabel).toBe("Add another bathroom");
    expect(rowWording({ code: "P05" })).toBeNull();
    expect(rowBlocker({ code: "P05", per_resident: true, photo_requirement: "optional" }, { key: "k", status: "met", resident_label: "" })).toBe("Type a first name or room for this row.");
  });
});

describe("answers for an item the server no longer offers", () => {
  it("onlyKnownItems keeps what the server offers, drops nothing else, and does nothing without a list", () => {
    const map = { a: { item_id: "i1", status: "met" }, b: { item_id: "gone", status: "met" } };
    expect(Object.keys(onlyKnownItems(map, ["i1"]))).toEqual(["a"]);
    expect(onlyKnownItems(map, new Set(["i1", "gone"]))).toEqual(map);
    expect(onlyKnownItems(map, undefined)).toBe(map);
    expect(onlyKnownItems(map, [])).toBe(map);
  });
});

describe("the on-phone draft (walkthrough notes autosave on every keystroke)", () => {
  let host, root, api;
  function Probe({ clientKey, known }) {
    api = useWalkthroughAnswers({ walkthroughId: "w1", clientKey, saveFn: async (id, patch) => { state.saveCalls.push({ id, patch }); return { ok: true }; }, delayMs: 5, knownItemIds: known });
    return <div data-testid="note">{api.answers.i1?.note || ""}</div>;
  }
  async function mount(props) {
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root.render(<Probe {...props} />); });
  }
  beforeEach(() => { window.localStorage.clear(); state.saveCalls = []; });
  afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); root = host = null; });

  it("a typed note is on the phone at once and is back after a reload, before any server save", async () => {
    await mount({ clientKey: "ck-1" });
    await act(async () => { api.change("i1", { item_id: "i1", status: "met", note: "Dishwasher leaks a lit" }); });
    const raw = Object.entries({ ...window.localStorage }).map(([k, v]) => k + v).join("|");
    expect(raw).toContain("Dishwasher leaks a lit"); // written on the keystroke, not after the 800 ms server delay
    await act(async () => root.unmount()); host.remove();
    await mount({ clientKey: "ck-1" });
    expect(host.querySelector('[data-testid="note"]').textContent).toBe("Dishwasher leaks a lit");
  });

  it("an answer for an item that is not on the server's list stays on the phone but is not sent", async () => {
    await mount({ clientKey: "ck-2", known: ["i1"] });
    await act(async () => { api.change("i1", { item_id: "i1", status: "met", note: "" }); api.change("old", { item_id: "old", status: "met", note: "" }); });
    await act(async () => { await api.flush("w1"); });
    const sent = state.saveCalls.flatMap((c) => c.patch.map((p) => p.item_id));
    expect(sent).toContain("i1");
    expect(sent).not.toContain("old");
    expect(api.answers.old.status).toBe("met"); // still there for the person
  });
});
