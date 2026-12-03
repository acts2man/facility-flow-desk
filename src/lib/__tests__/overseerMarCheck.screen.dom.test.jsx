// @vitest-environment jsdom
// The real MarCheckPage rendered in a DOM against the contract-shaped stub: five questions, three answers, resident-and-medication
// rows under every Needs attention / No answer, the days-of-supply rows, submit, and the server's refusals shown as plain sentences.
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
const rows = () => [...host.querySelectorAll("li[data-item-code]")];
const btn = (row, label) => [...row.querySelectorAll("button")].find((b) => b.textContent === label);
const bottom = (label) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await flush(); }
async function typeNote(row, text) {
  const ta = row.querySelector("textarea");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
  await act(async () => { setter.call(ta, text); ta.dispatchEvent(new Event("input", { bubbles: true })); });
}
async function setInput(el, text) {
  const proto = el.tagName === "SELECT" ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
  await act(async () => { setter.call(el, text); el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); });
}
const rowEls = (li) => [...li.querySelectorAll('[data-testid="mar-row"]')];
const field = (rowEl, label) => rowEl.querySelector(`[aria-label^="${label}"]`);
/** Fill row n (0-based) of a question: resident id, medication, optional days and note. */
async function fillRow(li, n, { resident = "res-a", med = "Med A", days, note } = {}) {
  const r = rowEls(li)[n];
  await setInput(field(r, "Resident"), resident);
  await setInput(field(r, "Medication"), med);
  if (days !== undefined) await setInput(field(r, "Days of supply left"), days);
  if (note !== undefined) await setInput(field(r, "Note"), note);
}
const addRowBtn = (li) => [...li.querySelectorAll("button")].find((b) => /Add a resident and medication/.test(b.textContent));
async function yesAll(from = 0, to = 4) { for (const r of rows().slice(from, to)) await click(btn(r, "Yes")); }
beforeEach(() => { root = host = null; });
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); setMarCheckTransport(null); });

describe("MarCheckPage", () => {
  it("shows five questions in the owner's wording; four have Yes / Needs attention / No, question 5 has rows and no buttons", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    expect(rows()).toHaveLength(5);
    expect(rows()[0].textContent).toContain("1. What is on-site matches the med list");
    expect(rows()[4].textContent).toContain("5. Days of supply left");
    expect(rows()[4].querySelectorAll("button")).toHaveLength(1); // only "Add a resident and medication"
    expect(addRowBtn(rows()[4])).toBeDefined();
    for (const r of rows().slice(0, 4)) expect([...r.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Yes", "Needs attention", "No"]);
    expect(bottom("Submit").disabled).toBe(true);
    expect(host.textContent).toContain("1 of 5 answered"); // question 5 with no rows is already Yes; the four Yes / No questions are not
    expect(rows()[4].querySelector('[data-testid="days-result"]').textContent).toBe("Yes. No medication is low.");
  });

  it("picking Needs attention or No opens a row; Yes shows none; the picker lists this home's residents", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    expect(state.calls.find((c) => c.name === "mar_check_home_residents").args.p_facility_id).toBe("home-1");
    expect(rowEls(rows()[1])).toHaveLength(0);
    await click(btn(rows()[1], "Needs attention"));
    expect(rowEls(rows()[1])).toHaveLength(1);
    expect([...field(rowEls(rows()[1])[0], "Resident").options].map((o) => o.textContent)).toEqual(["Choose a resident", "Alder Test", "Birch Test"]);
    await click(btn(rows()[1], "Yes"));
    expect(rowEls(rows()[1])).toHaveLength(0);
  });

  it("a flagged answer cannot be submitted with a blank row; the blank row says what is missing", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await yesAll(0, 2); await click(btn(rows()[2], "No")); await click(btn(rows()[3], "Yes"));
    expect(bottom("Submit").disabled).toBe(true);
    expect(rows()[2].querySelector('[data-testid="row-incomplete"]').textContent).toBe("Choose a resident and type a medication.");
    expect(host.querySelector('[data-testid="rows-incomplete-note"]')).not.toBeNull();
    await fillRow(rows()[2], 0, { resident: "res-a", med: "   " });
    expect(bottom("Submit").disabled).toBe(true); // spaces only is still blank
    await fillRow(rows()[2], 0, { resident: "", med: "Med A" });
    expect(bottom("Submit").disabled).toBe(true); // no resident
    await fillRow(rows()[2], 0, { resident: "res-a", med: "Med A" });
    expect(bottom("Submit").disabled).toBe(false);
  });

  it("rows can be added and removed; removing the last row blocks Submit again", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await yesAll(0, 2); await click(btn(rows()[2], "No")); await click(btn(rows()[3], "Yes"));
    await fillRow(rows()[2], 0);
    await click(addRowBtn(rows()[2]));
    expect(rowEls(rows()[2])).toHaveLength(2);
    await fillRow(rows()[2], 1, { resident: "res-b", med: "Med B" });
    expect(bottom("Submit").disabled).toBe(false);
    for (let i = 0; i < 2; i++) await click([...rowEls(rows()[2])[0].querySelectorAll("button")].find((b) => /Remove/.test(b.getAttribute("aria-label"))));
    expect(rowEls(rows()[2])).toHaveLength(0);
    expect(rows()[2].querySelector('[data-testid="rows-needed"]').textContent).toBe("Add at least one resident and medication.");
    expect(bottom("Submit").disabled).toBe(true);
  });

  it("full run: answers, rows with notes, a days row, save and submit; the sentence says how many tasks and that they are due today", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(btn(rows()[0], "Yes"));
    await click(btn(rows()[1], "Needs attention"));
    await fillRow(rows()[1], 0, { resident: "res-a", med: "Med A", note: "short by two" });
    await typeNote(rows()[1], "Count is two short");
    await click(btn(rows()[2], "No"));
    await fillRow(rows()[2], 0, { resident: "res-b", med: "Med B" });
    await click(addRowBtn(rows()[2]));
    await fillRow(rows()[2], 1, { resident: "res-a", med: "Med C" });
    await click(btn(rows()[3], "Yes"));
    await click(addRowBtn(rows()[4]));
    await fillRow(rows()[4], 0, { resident: "res-a", med: "Med D", days: "10" });
    expect(host.textContent).toContain("5 of 5 answered. 4 tasks will be added to your list for today.");
    await click(bottom("Submit"));
    expect(state.submitCount).toBe(1);
    const saveCall = state.calls.filter((c) => c.name === "mar_check_save").pop();
    expect(saveCall.args.p_answers).toEqual([
      { item_code: "MAR1", status: "met", note: null },
      { item_code: "MAR2", status: "needs_attention", note: "Count is two short", rows: [{ resident_id: "res-a", medication_name: "Med A", note: "short by two" }] },
      { item_code: "MAR3", status: "not_met", note: null, rows: [{ resident_id: "res-b", medication_name: "Med B" }, { resident_id: "res-a", medication_name: "Med C" }] },
      { item_code: "MAR4", status: "met", note: null },
      { item_code: "MAR5", note: null, rows: [{ resident_id: "res-a", medication_name: "Med D", days: 10 }] },
    ]);
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("Submitted. 4 tasks were added to your list. Due Mon, Dec 7.");
    expect(bottom("Submit")).toBeUndefined();
    expect(btn(rows()[0], "Yes").disabled).toBe(true);
    expect(field(rowEls(rows()[1])[0], "Medication").disabled).toBe(true);
  });

  it("Save draft sends only complete rows and only answered questions", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(btn(rows()[2], "No"));
    await click(addRowBtn(rows()[2]));
    await fillRow(rows()[2], 0, { resident: "res-b", med: "Med B" });
    await fillRow(rows()[2], 1, { resident: "res-a", med: "" });
    await click(bottom("Save draft"));
    const save = state.calls.filter((c) => c.name === "mar_check_save");
    expect(save).toHaveLength(1);
    expect(save[0].args.p_answers).toEqual([
      { item_code: "MAR3", status: "not_met", note: null, rows: [{ resident_id: "res-b", medication_name: "Med B" }] },
    ]); // question 5 was never touched, so it is not sent (the database treats it as Yes at submit)
    expect(host.textContent).toContain("Saved");
  });

  it("starts the Monday of this week and sends the home; Practice sends none and lists sample residents", async () => {
    const a = createMarCheckStub(); setMarCheckTransport(a.transport);
    await mount();
    const start = a.state.calls.find((c) => c.name === "mar_check_start").args;
    expect(start.p_facility_id).toBe("home-1");
    expect(new Date(`${start.p_week_start}T00:00:00Z`).getUTCDay()).toBe(1);
    act(() => root.unmount()); host.remove();
    const b = createMarCheckStub(); setMarCheckTransport(b.transport);
    await mount({ facilityId: null, isPractice: true });
    expect(b.state.calls.find((c) => c.name === "mar_check_start").args.p_facility_id).toBeNull();
    expect(b.state.calls.find((c) => c.name === "mar_check_home_residents").args.p_facility_id).toBeNull();
    expect(host.textContent).toContain("PRACTICE HOME");
    expect(host.textContent).toContain("Practice makes no tasks.");
    await click(btn(rows()[2], "No"));
    expect([...field(rowEls(rows()[2])[0], "Resident").options].map((o) => o.textContent)).toEqual(["Choose a resident", "Sample Resident One", "Sample Resident Two"]);
  });

  it("Practice submit says nothing was created", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount({ facilityId: null, isPractice: true });
    await yesAll(0, 3);
    await click(btn(rows()[3], "No"));
    await fillRow(rows()[3], 0, { resident: "pra-1", med: "Med X" });
    await click(addRowBtn(rows()[4]));
    await fillRow(rows()[4], 0, { resident: "pra-2", med: "Med Y", days: "3" });
    await click(bottom("Submit"));
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("Practice only. 2 tasks would have been made. Nothing was created.");
  });

  it("the server's refusals show as plain sentences, with the answers kept", async () => {
    for (const [where, refusal] of [
      ["submit", { code: "answer_missing", error: "Add at least one resident and medication for each Needs attention or No answer." }],
      ["save", { code: "window_closed", error: "The window for this week's MAR check has closed." }],
      ["save", { code: "already_submitted", error: "This MAR check is already submitted." }],
    ]) {
      const { transport } = createMarCheckStub({ refuse: { [where]: refusal } }); setMarCheckTransport(transport);
      await mount();
      await yesAll();
      await click(bottom("Submit"));
      expect(host.querySelector('[data-testid="mar-check-error"]').textContent).toBe(refusal.error);
      expect(btn(rows()[0], "Yes").getAttribute("aria-pressed")).toBe("true");
      act(() => root.unmount()); host.remove(); root = host = null;
    }
  });

  it("wrong_week and window_closed on start replace the page with the sentence", async () => {
    const { transport } = createMarCheckStub({ refuse: { start: { code: "window_closed", error: "This week's MAR check opens on Tuesday, Dec 1." } } });
    setMarCheckTransport(transport);
    await mount();
    expect(host.querySelector('[role="alert"]').textContent).toBe("This week's MAR check opens on Tuesday, Dec 1.");
    expect(rows()).toHaveLength(0);
  });

  it("no access: 'You do not have access to this.'", async () => {
    const { transport } = createMarCheckStub({ allowed: false }); setMarCheckTransport(transport);
    await mount();
    expect(host.querySelector('[role="alert"]').textContent).toBe("You do not have access to this.");
  });

  it("if the resident list cannot load, the page says so and does not pretend", async () => {
    const { transport } = createMarCheckStub({ refuse: { residents: { code: "x", error: "Not available yet." } } }); setMarCheckTransport(transport);
    await mount();
    expect(host.querySelector('[data-testid="mar-residents-error"]').textContent).toBe("The list of residents could not be loaded: Not available yet.");
  });

  it("a check already submitted opens read-only with its answers and rows", async () => {
    const { transport } = createMarCheckStub({ startStatus: "submitted", existing: [
      { item_code: "MAR1", status: "met", note: null },
      { item_code: "MAR2", status: "not_met", note: "short", rows: [{ resident_id: "res-a", resident_name: "Alder Test", medication_name: "Med A", days: null, note: "none left" }] } ] });
    setMarCheckTransport(transport);
    await mount();
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("This MAR check was already submitted.");
    expect(btn(rows()[1], "No").getAttribute("aria-pressed")).toBe("true");
    expect(rows()[1].querySelector("textarea").value).toBe("short");
    expect(btn(rows()[1], "No").disabled).toBe(true);
    expect(field(rowEls(rows()[1])[0], "Medication").value).toBe("Med A");
    expect(field(rowEls(rows()[1])[0], "Medication").disabled).toBe(true);
    expect(addRowBtn(rows()[1])).toBeUndefined();
    expect(bottom("Submit")).toBeUndefined();
  });

  it("days rows: each needs a number; the lowest sets the sentence; 15 is Yes, 14 and 8 Needs attention, 7 and 6 urgent", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(addRowBtn(rows()[4]));
    const sentence = () => rows()[4].querySelector('[data-testid="days-result"]').textContent;
    const cases = [["15", "Yes."], ["14", "Needs attention. The lowest is 14 days. Tasks are added for today."],
      ["8", "Needs attention. The lowest is 8 days. Tasks are added for today."],
      ["7", "No. Urgent: the lowest is 7 days. Tasks are added for today and leadership is alerted."],
      ["6", "No. Urgent: the lowest is 6 days. Tasks are added for today and leadership is alerted."]];
    for (const [typed, shown] of cases) {
      await fillRow(rows()[4], 0, { resident: "res-a", med: "Med A", days: typed });
      expect(sentence()).toBe(shown);
    }
    await click(addRowBtn(rows()[4]));
    await fillRow(rows()[4], 1, { resident: "res-b", med: "Med B", days: "30" });
    expect(sentence()).toContain("the lowest is 6 days"); // the lowest number wins
    for (const bad of ["abc", "12.5", "-1", "3651", "1e3", "12 days"]) {
      await fillRow(rows()[4], 1, { resident: "res-b", med: "Med B", days: bad });
      expect(rowEls(rows()[4])[1].querySelector('[role="alert"]').textContent).toBe("Enter a whole number of days, 0 or more.");
      expect(bottom("Submit").disabled).toBe(true);
    }
    await fillRow(rows()[4], 1, { resident: "res-b", med: "Med B", days: "" });
    expect(bottom("Submit").disabled).toBe(true); // a blank number is never guessed
  });

  it("a days row of 6 is sent as a number, makes a task, and the sentence says leadership was alerted", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await yesAll();
    await click(addRowBtn(rows()[4]));
    await fillRow(rows()[4], 0, { resident: "res-a", med: "Med A", days: "6" });
    await click(bottom("Submit"));
    const sent = state.calls.filter((c) => c.name === "mar_check_save").pop().args.p_answers.find((a) => a.item_code === "MAR5");
    expect(sent).toEqual({ item_code: "MAR5", note: null, rows: [{ resident_id: "res-a", medication_name: "Med A", days: 6 }] }); // the number goes, never a status
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("Submitted. 1 task was added to your list. Due Mon, Dec 7. Leadership was alerted about the low supply.");
  });

  it("the screen shows names the overseer chose, but never money or doses it was not given", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(btn(rows()[0], "Needs attention"));
    await fillRow(rows()[0], 0, { resident: "res-a", med: "Med A" });
    const text = host.textContent;
    expect(text).not.toMatch(/\d+\s?(mg|mcg|ml)\b/i);
    expect(text).not.toMatch(/\$\s?\d/);
  });
});
