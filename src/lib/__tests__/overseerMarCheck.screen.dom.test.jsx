// @vitest-environment jsdom
// The real MarCheckPage rendered in a DOM against the contract-shaped stub: one card per resident, Yes / Needs attention / No, ticked
// problems and typed medication rows, submit, and the server's refusals shown as plain sentences.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import MarCheckPage from "@/components/overseer/marcheck/MarCheckPage";
import { setMarCheckTransport } from "@/lib/overseerMarCheckApi";
import { createMarCheckStub } from "@/lib/__fixtures__/marcheckStubTransport";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, host;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function mount(props = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<MarCheckPage facilityId="home-1" isPractice={false} {...props} />); });
  await flush(); await flush();
}
const cards = () => [...host.querySelectorAll("li[data-resident-id]")];
const card = (id) => host.querySelector(`li[data-resident-id="${id}"]`);
const btn = (el, label) => [...el.querySelectorAll("button")].find((b) => b.textContent === label);
const bottom = (label) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await flush(); }
async function setInput(el, text) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  await act(async () => { setter.call(el, text); el.dispatchEvent(new Event("input", { bubbles: true })); });
}
const tick = (id, code) => card(id).querySelector(`input[data-check-code="${code}"]`);
const meds = (id) => [...card(id).querySelectorAll('[data-testid="mar-med"]')];
const field = (m, label) => m.querySelector(`[aria-label^="${label}"]`);
async function fillMed(id, n, { med = "Med A", days = "10" } = {}) {
  const m = meds(id)[n];
  await setInput(field(m, "Medication"), med);
  await setInput(field(m, "Days of supply left"), days);
}
const addMedBtn = (id) => [...card(id).querySelectorAll("button")].find((b) => /Add a medication/.test(b.textContent));
beforeEach(() => { root = host = null; });
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); setMarCheckTransport(null); });

describe("MarCheckPage", () => {
  it("lists the home's residents from the roster, none answered, Submit waiting", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    expect(cards().map((c) => c.querySelector("p").textContent)).toEqual(["Alder Test", "Birch Test"]);
    for (const c of cards()) expect([...c.querySelectorAll("button")].map((b) => b.textContent).slice(0, 3)).toEqual(["Yes", "Needs attention", "No"]);
    expect(bottom("Submit").disabled).toBe(true);
    expect(host.textContent).toContain("0 of 2 residents answered");
    expect(host.querySelector('[data-testid="still-to-answer"]').textContent).toBe("Still to answer: Alder Test, Birch Test.");
  });
  it("Needs attention or No opens the eleven-check tick list (check 5 typed); Yes shows none", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    expect(card("res-a").querySelector('[data-testid="problems"]')).toBeNull();
    await click(btn(card("res-a"), "Needs attention"));
    expect(card("res-a").querySelectorAll('input[type="checkbox"]')).toHaveLength(10);
    expect(card("res-a").textContent).toContain("Days of supply left");
    expect(card("res-a").textContent).toContain("The quantity left matches the dosage that should remain");
    expect(card("res-a").textContent).toContain("Tick at least one problem");
    await click(btn(card("res-a"), "Yes"));
    expect(card("res-a").querySelector('[data-testid="problems"]')).toBeNull();
  });
  it("a flagged resident with no problem cannot be submitted; one tick lets it through", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(btn(card("res-a"), "Yes"));
    await click(btn(card("res-b"), "No"));
    expect(bottom("Submit").disabled).toBe(true);
    expect(host.querySelector('[data-testid="issues-needed-note"]')).not.toBeNull();
    await click(tick("res-b", "MAR6"));
    expect(bottom("Submit").disabled).toBe(false);
    await click(tick("res-b", "MAR6"));
    expect(bottom("Submit").disabled).toBe(true);
  });
  it("full run: one task per ticked problem and per medication; the sentence says how many, due today", async () => {
    const { transport, state } = createMarCheckStub({ dueDate: "2026-12-08" }); setMarCheckTransport(transport);
    await mount();
    await click(btn(card("res-a"), "Needs attention"));
    await click(tick("res-a", "MAR3")); await click(tick("res-a", "MAR11"));
    await click(addMedBtn("res-a")); await fillMed("res-a", 0, { med: "Med One", days: "10" });
    await click(btn(card("res-b"), "Yes"));
    expect(host.textContent).toContain("3 tasks will be added to your list for today");
    await click(bottom("Submit"));
    expect(state.submitCount).toBe(1);
    expect(state.tasksCreated).toBe(3);
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("Submitted. 3 tasks were added to your list. Due Tue, Dec 8.");
    expect(bottom("Submit")).toBeUndefined();
  });
  it("medication rows: 15 or more, blank or text is refused on screen and blocks Submit; 14 passes", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(btn(card("res-b"), "Yes"));
    await click(btn(card("res-a"), "Needs attention"));
    await click(addMedBtn("res-a"));
    for (const [days, bad] of [["", false], ["abc", true], ["15", true], ["20", true], ["14", false], ["8", false], ["7", false]]) {
      await fillMed("res-a", 0, { med: "Med", days });
      const shown = meds("res-a")[0].querySelector('[data-testid="med-error"]');
      expect([days, !!shown]).toEqual([days, bad]);
      expect([days, bottom("Submit").disabled]).toEqual([days, !["14", "8", "7"].includes(days)]);
    }
  });
  it("7 or fewer days: a task is made and the sentence says leadership was alerted", async () => {
    const { transport, state } = createMarCheckStub({ dueDate: "2026-12-08" }); setMarCheckTransport(transport);
    await mount();
    await click(btn(card("res-b"), "Yes"));
    await click(btn(card("res-a"), "Needs attention"));
    await click(addMedBtn("res-a")); await fillMed("res-a", 0, { med: "Med Z", days: "6" });
    await click(bottom("Submit"));
    expect(state.saved["res-a"].status).toBe("not_met");
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toContain("Leadership was alerted about the low supply.");
  });
  it("Save draft sends only answered residents and complete medication rows", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(btn(card("res-a"), "Needs attention"));
    await click(tick("res-a", "MAR1"));
    await click(addMedBtn("res-a")); // left blank on purpose
    await click(bottom("Save draft"));
    const save = state.calls.find((c) => c.name === "mar_check_save");
    expect(save.args.p_answers).toEqual([{ resident_id: "res-a", status: "needs_attention", note: null, issues: [{ item_code: "MAR1" }], notices: [] }]);
    expect(host.textContent).toContain("Saved");
  });
  it("starts the Monday of this week and sends the home; Practice sends none and lists the three samples", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    const s = state.calls.find((c) => c.name === "mar_check_start");
    expect(s.args.p_facility_id).toBe("home-1");
    expect(new Date(`${s.args.p_week_start}T00:00:00Z`).getUTCDay()).toBe(1);
    act(() => root.unmount()); host.remove();
    const p = createMarCheckStub(); setMarCheckTransport(p.transport);
    await mount({ facilityId: null, isPractice: true });
    expect(p.state.calls.find((c) => c.name === "mar_check_start").args.p_facility_id).toBeNull();
    expect(cards()).toHaveLength(3);
    expect(host.textContent).toContain("Sample Resident One");
    expect(host.textContent).toContain("Practice");
  });
  it("Practice submit says nothing was created", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount({ facilityId: null, isPractice: true });
    for (const c of cards()) await click(btn(c, "Yes"));
    await click(bottom("Submit"));
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("Practice only. Nothing was created.");
    expect(state.tasksCreated).toBe(0);
  });
  it("the server's refusals show as plain sentences, with the answers kept", async () => {
    const { transport } = createMarCheckStub({ refuse: { submit: { code: "answer_missing", error: "Answer every resident before you submit." } } }); setMarCheckTransport(transport);
    await mount();
    for (const c of cards()) await click(btn(c, "Yes"));
    await click(bottom("Submit"));
    expect(host.querySelector('[data-testid="mar-check-error"]').textContent).toBe("Answer every resident before you submit.");
    expect(btn(card("res-a"), "Yes").getAttribute("aria-pressed")).toBe("true");
    expect(bottom("Submit")).toBeDefined();
  });
  it("wrong_week and window_closed on start replace the page with the sentence", async () => {
    setMarCheckTransport(createMarCheckStub({ refuse: { start: { code: "window_closed", error: "The MAR check starts the week of Dec 7." } } }).transport);
    await mount();
    expect(host.textContent).toContain("The MAR check starts the week of Dec 7.");
    expect(cards()).toHaveLength(0);
  });
  it("no access: 'You do not have access to this.'", async () => {
    setMarCheckTransport(createMarCheckStub({ allowed: false }).transport);
    await mount();
    expect(host.textContent).toContain("You do not have access to this.");
  });
  it("a resident who left is greyed, cannot be answered and does not block Submit", async () => {
    const { transport } = createMarCheckStub({ left: ["res-b"] }); setMarCheckTransport(transport);
    await mount();
    expect(card("res-b").textContent).toContain("left this home");
    expect(btn(card("res-b"), "Yes").disabled).toBe(true);
    await click(btn(card("res-a"), "Yes"));
    expect(bottom("Submit").disabled).toBe(false);
  });
  it("a resident on hospital hold is listed, greyed, defaults to Yes, shows checks 6 and 7 as Not applicable and never blocks Submit", async () => {
    const { transport, state } = createMarCheckStub({ hold: ["res-b"] }); setMarCheckTransport(transport);
    await mount();
    expect(card("res-b").getAttribute("data-on-hold")).toBe("true");
    expect(card("res-b").textContent).toContain("(on hospital hold)");
    expect(card("res-b").querySelector('[data-testid="hold-default"]')).not.toBeNull();
    expect(host.textContent).toContain("1 of 2 residents answered");
    await click(btn(card("res-a"), "Yes"));
    expect(bottom("Submit").disabled).toBe(false);
    await click(btn(card("res-b"), "Needs attention"));
    expect(card("res-b").querySelector('[data-na-code="MAR6"]').textContent).toContain("Not applicable on hospital hold");
    expect(card("res-b").querySelector('[data-na-code="MAR7"]')).not.toBeNull();
    expect(tick("res-b", "MAR6")).toBeNull();
    expect(tick("res-b", "MAR8")).not.toBeNull();
    expect(tick("res-b", "MAR1")).not.toBeNull();
    await click(btn(card("res-b"), "Yes"));
    await click(bottom("Submit"));
    expect(state.tasksCreated).toBe(0);
  });
  it("a held resident who was never tapped is not sent; the database defaults her to Yes", async () => {
    const { transport, state } = createMarCheckStub({ hold: ["res-b"] }); setMarCheckTransport(transport);
    await mount();
    await click(btn(card("res-a"), "Yes"));
    await click(bottom("Submit"));
    const save = state.calls.find((c) => c.name === "mar_check_save");
    expect(save.args.p_answers.map((a) => a.resident_id)).toEqual(["res-a"]);
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toContain("Nothing needs fixing");
  });
  it("a 15 to 21 day notice shows its sentence, is not a problem, and Order it now makes a task due Thursday", async () => {
    const { transport, state } = createMarCheckStub({ thursday: "2026-12-10" }); setMarCheckTransport(transport);
    await mount();
    await click(btn(card("res-a"), "Yes")); await click(btn(card("res-b"), "Yes"));
    const addN = [...card("res-a").querySelectorAll("button")].find((b) => /running low soon/.test(b.textContent));
    await click(addN);
    expect(card("res-a").querySelector('[data-testid="notice-text"]').textContent).toBe("Will run low before next week's check.");
    expect(bottom("Submit").disabled).toBe(true); // a half-typed notice waits
    const n = card("res-a").querySelector('[data-testid="mar-notice"]');
    await setInput(n.querySelector('[aria-label^="Notice medication"]'), "Med Soon");
    await setInput(n.querySelector('[aria-label^="Notice days"]'), "22");
    expect(n.querySelector('[data-testid="notice-error"]').textContent).toContain("22 or more days needs nothing");
    expect(bottom("Submit").disabled).toBe(true);
    await setInput(n.querySelector('[aria-label^="Notice days"]'), "9");
    expect(n.querySelector('[data-testid="notice-error"]').textContent).toContain("is a problem, not a notice");
    await setInput(n.querySelector('[aria-label^="Notice days"]'), "19");
    expect(n.querySelector('[data-testid="notice-error"]')).toBeNull();
    expect(bottom("Submit").disabled).toBe(false);
    expect(host.textContent).toContain("0 tasks".replace("0 tasks", "") ); // no problem tasks announced
    expect(host.textContent).not.toContain("will be added to your list for today");
    await click(n.querySelector('input[aria-label^="Order it now"]'));
    expect(host.textContent).toContain("1 order task will be due Thursday.");
    await click(bottom("Submit"));
    expect(state.tasksCreated).toBe(0);
    expect(state.orderTasksCreated).toBe(1);
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("Submitted. Nothing needs fixing, so no problem tasks were added. 1 order task is due Thu, Dec 10.");
  });
  it("an empty home shows a plain sentence and can be submitted (nothing to check)", async () => {
    const { transport } = createMarCheckStub({ residents: [] }); setMarCheckTransport(transport);
    await mount();
    expect(host.querySelector('[data-testid="no-residents"]')).not.toBeNull();
    expect(bottom("Submit").disabled).toBe(false);
    await click(bottom("Submit"));
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toContain("Nothing needs fixing");
  });
  it("a check already submitted opens read-only", async () => {
    setMarCheckTransport(createMarCheckStub({ startStatus: "submitted" }).transport);
    await mount();
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("This MAR check was already submitted.");
    expect(bottom("Submit")).toBeUndefined();
    expect(btn(card("res-a"), "Yes").disabled).toBe(true);
  });
  it("names appear on screen only: the page shows the resident and medication the overseer typed, and no money or doses", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(btn(card("res-a"), "No"));
    await click(addMedBtn("res-a")); await fillMed("res-a", 0, { med: "Med Q", days: "3" });
    expect(field(meds("res-a")[0], "Medication").value).toBe("Med Q");
    expect(host.textContent).not.toMatch(/\$|\bmg\b|\bdose of\b/);
  });
});
