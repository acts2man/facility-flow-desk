// @vitest-environment jsdom
// The real MarCheckPage, with Troy's screenshot case typed in: a Yes resident and two running-low rows at 1 and 0 days.
// Before this, the only thing on screen was red text telling her to put the rows "under the problems above", where there
// was no problems block at all, and a bottom line that named nobody. These checks walk the way out on the real screen.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import MarCheckPage from "@/components/overseer/marcheck/MarCheckPage";
import ResidentList from "@/components/overseer/marcheck/ResidentList";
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
const card = (id) => host.querySelector(`li[data-resident-id="${id}"]`);
const btn = (el, label) => [...el.querySelectorAll("button")].find((b) => b.textContent === label);
const bottom = (label) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await flush(); }
async function setInput(el, text) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  await act(async () => { setter.call(el, text); el.dispatchEvent(new Event("input", { bubbles: true })); });
}
const notices = (id) => [...card(id).querySelectorAll('[data-testid="mar-notice"]')];
const meds = (id) => [...card(id).querySelectorAll('[data-testid="mar-med"]')];
const addNoticeBtn = (id) => [...card(id).querySelectorAll("button")].find((b) => /running low soon/.test(b.textContent));
const moveBtn = (row) => row.querySelector('[data-testid="move-to-problems"]');
const listed = () => [...host.querySelectorAll('[data-testid="incomplete-row-list"] li')].map((li) => li.textContent.replace("Go to this row", "").trim());
const field = (row, label) => row.querySelector(`[aria-label^="${label}"]`);

/** Yes for both residents, then two running-low rows on res-a: Metformin 1 day and Lisinopril 0 days. */
async function screenshotCase() {
  const stub = createMarCheckStub();
  setMarCheckTransport(stub.transport);
  await mount();
  await click(btn(card("res-a"), "Yes"));
  await click(btn(card("res-b"), "Yes"));
  await click(addNoticeBtn("res-a"));
  await click(addNoticeBtn("res-a"));
  const rows = notices("res-a");
  await setInput(field(rows[0], "Notice medication"), "Metformin");
  await setInput(field(rows[0], "Notice days"), "1");
  await setInput(field(rows[1], "Notice medication"), "Lisinopril");
  await setInput(field(rows[1], "Notice days"), "0");
  await flush();
  return stub;
}

beforeEach(() => { root = host = null; });
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); setMarCheckTransport(null); });

describe("MarCheckPage: Move to problems", () => {
  it("the dead end is gone: both rows carry the button, the red text says what to tap, and the bottom names both rows", async () => {
    await screenshotCase();
    const rows = notices("res-a");
    expect(rows[0].querySelector('[data-testid="notice-error"]').textContent).toBe("1 day is a problem, not a notice. Tap Move to problems.");
    expect(rows[1].querySelector('[data-testid="notice-error"]').textContent).toBe("0 days is a problem, not a notice. Tap Move to problems.");
    expect(moveBtn(rows[0]).textContent.trim()).toBe("Move to problems");
    expect(moveBtn(rows[1])).not.toBeNull();
    expect(bottom("Submit").disabled).toBe(true);
    expect(host.querySelector('[data-testid="rows-incomplete-note"]').textContent).toContain("2 rows are not finished:");
    expect(listed()).toEqual([
      "Alder Test - Metformin: Tap Move to problems.",
      "Alder Test - Lisinopril: Tap Move to problems.",
    ]);
  });

  it("one tap each: she is Needs attention, both are problem rows with the same names and days, no notice rows, Submit opens", async () => {
    const stub = await screenshotCase();
    await click(moveBtn(notices("res-a")[0]));
    expect(btn(card("res-a"), "Needs attention").getAttribute("aria-pressed")).toBe("true");
    expect(card("res-a").querySelector('[data-testid="problems"]')).not.toBeNull();   // the problems block now exists
    expect(notices("res-a")).toHaveLength(1);
    expect(listed()).toEqual(["Alder Test - Lisinopril: Tap Move to problems."]);

    await click(moveBtn(notices("res-a")[0]));
    expect(notices("res-a")).toHaveLength(0);
    expect(meds("res-a").map((m) => [field(m, "Medication").value, field(m, "Days of supply left").value]))
      .toEqual([["Metformin", "1"], ["Lisinopril", "0"]]);
    expect(meds("res-a").some((m) => m.querySelector('[data-testid="med-error"]'))).toBe(false);
    expect(host.querySelector('[data-testid="rows-incomplete-note"]')).toBeNull();
    expect(host.querySelector('[data-testid="problem-needed"]')).toBeNull();
    expect(host.textContent).toContain("2 tasks will be added to your list for today.");
    expect(bottom("Submit").disabled).toBe(false);

    await click(bottom("Submit"));
    const save = stub.state.calls.filter((c) => c.name === "mar_check_save").pop();
    const sent = save.args.p_answers.find((a) => a.resident_id === "res-a");
    expect(sent.status).toBe("needs_attention");
    expect(sent.notices).toEqual([]);
    expect(sent.issues).toEqual([
      { item_code: "MAR5", medication_name: "Metformin", days: 1 },
      { item_code: "MAR5", medication_name: "Lisinopril", days: 0 },
    ]);
    // 1 and 0 days are urgent, so two urgent tasks and ONE alert, and no order task at all
    expect(stub.state.tasksCreated).toBe(2);
    expect(stub.state.orderTasksCreated || 0).toBe(0);
    const done = host.querySelector('[data-testid="mar-check-done"]').textContent;
    expect(done).toContain("2 tasks were added to your list.");
    expect(done).toContain("Leadership was alerted about the low supply.");
  });

  it("a ticked Order it now is carried into the moved row's note, where she can read and change it", async () => {
    const stub = await screenshotCase();
    const row = notices("res-a")[0];
    await click(row.querySelector('input[aria-label^="Order it now"]'));
    await click(moveBtn(notices("res-a")[0]));
    const note = field(meds("res-a")[0], "Note");
    expect(note.value).toBe("Order it now was ticked.");
    await setInput(note, "Pharmacy called");
    await click(moveBtn(notices("res-a")[0]));
    await click(bottom("Submit"));
    const sent = stub.state.calls.filter((c) => c.name === "mar_check_save").pop().args.p_answers.find((a) => a.resident_id === "res-a");
    expect(sent.issues[0]).toEqual({ item_code: "MAR5", medication_name: "Metformin", days: 1, note: "Pharmacy called" });
    expect(sent.notices).toEqual([]);
    expect(stub.state.orderTasksCreated || 0).toBe(0);   // the tick made no order task, and none was duplicated
    expect(stub.state.tasksCreated).toBe(2);
  });

  it("a 15 to 21 day row has no button and is left alone, and its Order it now still makes its order task", async () => {
    const stub = createMarCheckStub({ thursday: "2026-12-10" });
    setMarCheckTransport(stub.transport);
    await mount();
    await click(btn(card("res-a"), "Yes")); await click(btn(card("res-b"), "Yes"));
    await click(addNoticeBtn("res-a"));
    const row = notices("res-a")[0];
    await setInput(field(row, "Notice medication"), "Warfarin");
    for (const d of ["15", "18", "21"]) {
      await setInput(field(row, "Notice days"), d);
      expect([d, moveBtn(notices("res-a")[0])]).toEqual([d, null]);
      expect([d, notices("res-a")[0].querySelector('[data-testid="notice-error"]')]).toEqual([d, null]);
    }
    await setInput(field(row, "Notice days"), "22");
    expect(moveBtn(notices("res-a")[0])).toBeNull();        // 22 or more needs nothing: remove it, do not move it
    await setInput(field(row, "Notice days"), "18");
    await click(notices("res-a")[0].querySelector('input[aria-label^="Order it now"]'));
    expect(bottom("Submit").disabled).toBe(false);
    await click(bottom("Submit"));
    expect(stub.state.orderTasksCreated).toBe(1);
    expect(stub.state.tasksCreated).toBe(0);
  });

  it("a blank row offers no button; the bottom tells her to finish or remove it and jumps to it", async () => {
    createMarCheckStub && setMarCheckTransport(createMarCheckStub().transport);
    await mount();
    await click(btn(card("res-a"), "Yes")); await click(btn(card("res-b"), "Yes"));
    await click(addNoticeBtn("res-a"));
    expect(moveBtn(notices("res-a")[0])).toBeNull();
    expect(listed()).toEqual(["Alder Test - Running low row 1: Finish it or remove it."]);
    const go = host.querySelector('[data-testid="go-to-row"]');
    const key = notices("res-a")[0].getAttribute("data-row-key");
    expect(host.querySelector(`#mar-row-res-a-${key}`)).toBe(notices("res-a")[0]);
    await click(go);                                        // the jump focuses the row's first box
    expect(document.activeElement).toBe(field(notices("res-a")[0], "Notice medication"));
    expect(bottom("Submit").disabled).toBe(true);
  });

  it("the button is there but dead while the page is busy or already submitted", async () => {
    // the list on its own, so the disabled state can be seen without a save on a submitted check
    const residents = [{ resident_id: "res-a", resident_name: "Alder Test", status: "met", note: "", left: false, on_hold: false,
      na_codes: [], ticks: {}, meds: [], notices: [{ key: "n1", medication_name: "Metformin", days: "2", order_now: false }] }];
    const items = [{ code: "MAR3", sort: 3, question_text: "nothing is expired", answer_kind: "choice" },
                   { code: "MAR5", sort: 5, question_text: "days of supply left", answer_kind: "days" }];
    const noop = () => {};
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => {
      root.render(<ResidentList residents={residents} items={items} disabled onStatus={noop} onNote={noop} onTick={noop}
        onAddMed={noop} onMed={noop} onRemoveMed={noop} onAddNotice={noop} onNotice={noop} onRemoveNotice={noop} onMoveNotice={noop} />);
    });
    const b = moveBtn(notices("res-a")[0]);
    expect(b).not.toBeNull();
    expect(b.disabled).toBe(true);
  });
});
