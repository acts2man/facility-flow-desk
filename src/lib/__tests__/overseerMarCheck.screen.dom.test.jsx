// @vitest-environment jsdom
// The real MarCheckPage rendered in a DOM against the contract-shaped stub: five rows, three answers, a note, submit,
// and the server's refusals shown as plain sentences. No medication or resident names are rendered anywhere.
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
async function typeDays(row, text) {
  const inp = row.querySelector("input");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  await act(async () => { setter.call(inp, text); inp.dispatchEvent(new Event("input", { bubbles: true })); });
}
beforeEach(() => { root = host = null; });
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); setMarCheckTransport(null); });

describe("MarCheckPage", () => {
  it("shows five rows, in the owner's wording, with Yes / Needs attention / No on each", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    expect(rows()).toHaveLength(5);
    expect(rows()[0].textContent).toContain("1. What is on-site matches the med list");
    expect(rows()[4].textContent).toContain("5. Fewest days of supply left on any medication in this home");
    // question 5 is a number box, not three buttons
    expect(rows()[4].querySelector("input")).not.toBeNull();
    expect(rows()[4].querySelectorAll("button")).toHaveLength(0);
    for (const r of rows().slice(0, 4)) expect([...r.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Yes", "Needs attention", "No"]);
    expect(bottom("Submit").disabled).toBe(true);
    expect(host.textContent).toContain("0 of 5 answered");
  });

  it("answers, a note, save and submit: three answers are not enough, five are, and the sentence says how many tasks", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(btn(rows()[0], "Yes"));
    await click(btn(rows()[1], "Needs attention"));
    await typeNote(rows()[1], "Count is two short");
    await click(btn(rows()[2], "No"));
    expect(host.textContent).toContain("3 of 5 answered. 2 will become a task on your list.");
    expect(bottom("Submit").disabled).toBe(true);
    await click(btn(rows()[3], "Yes"));
    expect(bottom("Submit").disabled).toBe(true);
    await typeDays(rows()[4], "20");
    expect(bottom("Submit").disabled).toBe(false);
    await click(bottom("Submit"));
    expect(state.submitCount).toBe(1);
    const saveCall = state.calls.find((c) => c.name === "mar_check_save");
    expect(saveCall.args.p_answers).toEqual([
      { item_code: "MAR1", status: "met", note: null },
      { item_code: "MAR2", status: "needs_attention", note: "Count is two short" },
      { item_code: "MAR3", status: "not_met", note: null },
      { item_code: "MAR4", status: "met", note: null },
      { item_code: "MAR5", days: 20, note: null },
    ]);
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("Submitted. 2 tasks were added to your list. Due Mon, Dec 7.");
    expect(bottom("Submit")).toBeUndefined();
    expect(btn(rows()[0], "Yes").disabled).toBe(true);
  });

  it("Save draft sends only answered rows", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(btn(rows()[2], "No"));
    await click(bottom("Save draft"));
    const save = state.calls.filter((c) => c.name === "mar_check_save");
    expect(save).toHaveLength(1);
    expect(save[0].args.p_answers).toEqual([{ item_code: "MAR3", status: "not_met", note: null }]);
    expect(host.textContent).toContain("Saved");
  });

  it("starts the Monday of this week and sends the home; Practice sends none", async () => {
    const a = createMarCheckStub(); setMarCheckTransport(a.transport);
    await mount();
    const start = a.state.calls.find((c) => c.name === "mar_check_start").args;
    expect(start.p_facility_id).toBe("home-1");
    expect(new Date(`${start.p_week_start}T00:00:00Z`).getUTCDay()).toBe(1);
    act(() => root.unmount()); host.remove();
    const b = createMarCheckStub(); setMarCheckTransport(b.transport);
    await mount({ facilityId: null, isPractice: true });
    expect(b.state.calls.find((c) => c.name === "mar_check_start").args.p_facility_id).toBeNull();
    expect(host.textContent).toContain("PRACTICE HOME");
    expect(host.textContent).toContain("Practice makes no tasks.");
  });

  it("Practice submit says nothing was created", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount({ facilityId: null, isPractice: true });
    for (const r of rows().slice(0, 4)) await click(btn(r, "No"));
    await typeDays(rows()[4], "3");
    await click(bottom("Submit"));
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("Practice only. 5 answers would have made a task. Nothing was created.");
  });

  it("the server's refusals show as plain sentences, with the answers kept", async () => {
    for (const [where, refusal] of [
      ["submit", { code: "answer_missing", error: "Answer all five questions before you submit." }],
      ["save", { code: "window_closed", error: "The window for this week's MAR check has closed." }],
      ["save", { code: "already_submitted", error: "This MAR check is already submitted." }],
    ]) {
      const { transport } = createMarCheckStub({ refuse: { [where]: refusal } }); setMarCheckTransport(transport);
      await mount();
      for (const r of rows().slice(0, 4)) await click(btn(r, "Yes"));
      await typeDays(rows()[4], "20");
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

  it("a check already submitted opens read-only with its answers", async () => {
    const { transport } = createMarCheckStub({ startStatus: "submitted", existing: [
      { item_code: "MAR1", status: "met", note: null }, { item_code: "MAR2", status: "not_met", note: "short" } ] });
    setMarCheckTransport(transport);
    await mount();
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("This MAR check was already submitted.");
    expect(btn(rows()[1], "No").getAttribute("aria-pressed")).toBe("true");
    expect(rows()[1].querySelector("textarea").value).toBe("short");
    expect(btn(rows()[1], "No").disabled).toBe(true);
    expect(bottom("Submit")).toBeUndefined();
  });

  it("the number box: 15 or more is Yes, 7 to 14 Needs attention, under 7 is No and urgent; blank or not a number is refused on screen", async () => {
    const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    const expectations = [["15", "Yes."], ["14", "Needs attention. A task is added for today."], ["7", "Needs attention. A task is added for today."],
      ["6", "No. Urgent: a task is added for today and leadership is alerted."], ["0", "No. Urgent: a task is added for today and leadership is alerted."]];
    for (const [typed, shown] of expectations) {
      await typeDays(rows()[4], typed);
      expect(rows()[4].querySelector('[data-testid="days-result"]').textContent).toBe(shown);
    }
    for (const bad of ["abc", "12.5", "-1", "3651", "1e3", "12 days"]) {
      await typeDays(rows()[4], bad);
      expect(rows()[4].querySelector('[role="alert"]').textContent).toBe("Enter a whole number of days, 0 or more.");
      expect(rows()[4].querySelector('[data-testid="days-result"]')).toBeNull();
    }
    // a blank or invalid number leaves the question unanswered: it is never sent, and Submit stays off
    await typeDays(rows()[4], "");
    for (const r of rows().slice(0, 4)) await click(btn(r, "Yes"));
    expect(bottom("Submit").disabled).toBe(true);
    await typeDays(rows()[4], "abc");
    expect(bottom("Submit").disabled).toBe(true);
    await click(bottom("Save draft"));
    expect(state.calls.find((c) => c.name === "mar_check_save").args.p_answers.map((a) => a.item_code)).toEqual(["MAR1", "MAR2", "MAR3", "MAR4"]);
    await typeDays(rows()[4], "6");
    await click(bottom("Submit"));
    expect(host.querySelector('[data-testid="mar-check-done"]').textContent).toBe("Submitted. 1 task was added to your list. Due Mon, Dec 7. Leadership was alerted about the low supply.");
    const sent = state.calls.filter((c) => c.name === "mar_check_save").pop().args.p_answers.find((a) => a.item_code === "MAR5");
    expect(sent).toEqual({ item_code: "MAR5", days: 6, note: null }); // the number goes, never a status
  });

  it("renders no medication names, resident names, doses or money anywhere", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    for (const r of rows().slice(0, 4)) await click(btn(r, "Needs attention"));
    await typeDays(rows()[4], "10");
    const text = host.textContent;
    expect(text).not.toMatch(/\d+\s?(mg|mcg|ml)\b/i);
    expect(text).not.toMatch(/\$\s?\d/);
    expect(text).not.toMatch(/\b(resident|patient|rx)\b/i);
    expect(text).not.toMatch(/\b(Mr|Mrs|Ms)\./);
  });
});
