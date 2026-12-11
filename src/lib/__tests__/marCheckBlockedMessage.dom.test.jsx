// @vitest-environment jsdom
// The REAL MarCheckPage, rendered, reproducing Troy's screenshot: a resident answered "Yes" carrying two
// "medication running low soon" rows at 1 and 0 days left, Submit greyed out. It checks what the bottom of
// the screen now SAYS and that the "Go to this row" tap really points at that row's element.
//
// It changes no rule. Submit is still disabled in exactly the cases it was; `marCheckBlockedMessage.test.js`
// is where that is proved over the whole table.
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
const card = (id) => host.querySelector(`li[data-resident-id="${id}"]`);
const btn = (el, label) => [...el.querySelectorAll("button")].find((b) => b.textContent === label);
const bottom = (label) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await flush(); }
async function setInput(el, text) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  await act(async () => { setter.call(el, text); el.dispatchEvent(new Event("input", { bubbles: true })); });
}
const addNoticeBtn = (id) => [...card(id).querySelectorAll("button")].find((b) => /running low soon/.test(b.textContent));
const notices = (id) => [...card(id).querySelectorAll('[data-testid="mar-notice"]')];
const blockingLines = () => [...host.querySelectorAll('[data-testid="blocking-row"]')];
const blockingText = () => blockingLines().map((li) => li.querySelector('[data-testid="blocking-row-text"]').textContent);
const jumps = () => [...host.querySelectorAll('[data-testid="blocking-row-jump"]')];
const noteBox = () => host.querySelector('[data-testid="rows-incomplete-note"]');

// Put the screenshot on the screen: res-a answered Yes, two running-low rows at 1 and 0 days.
async function screenshotCase() {
  const { transport, state } = createMarCheckStub(); setMarCheckTransport(transport);
  await mount();
  await click(btn(card("res-a"), "Yes"));
  await click(btn(card("res-b"), "Yes"));
  for (const [med, days] of [["Lisinopril", "1"], ["Metformin", "0"]]) {
    await click(addNoticeBtn("res-a"));
    const n = notices("res-a").at(-1);
    await setInput(n.querySelector('[aria-label^="Notice medication"]'), med);
    await setInput(n.querySelector('[aria-label^="Notice days"]'), days);
  }
  return state;
}

beforeEach(() => { root = host = null; });
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); setMarCheckTransport(null); });

describe("Troy's screenshot, on the real page", () => {
  it("Submit is still greyed out and Save draft is still available", async () => {
    await screenshotCase();
    expect(bottom("Submit").disabled).toBe(true);
    expect(bottom("Save draft").disabled).toBe(false);
  });

  it("the row's own red line reads '1 day', not '1 days'", async () => {
    await screenshotCase();
    const errors = notices("res-a").map((n) => n.querySelector('[data-testid="notice-error"]').textContent);
    expect(errors[0]).toBe("1 day is a problem, not a notice. Put it under the problems above.");
    expect(errors[1]).toBe("0 days is a problem, not a notice. Put it under the problems above.");
    expect(host.textContent).not.toContain("1 days");
  });

  it("the bottom message no longer says only 'Finish or remove the medication rows that are not complete.'", async () => {
    await screenshotCase();
    expect(host.textContent).not.toContain("Finish or remove the medication rows that are not complete.");
    expect(noteBox()).not.toBeNull();
  });

  it("it names the resident and the row, and says what to do in one sentence", async () => {
    await screenshotCase();
    expect(blockingText()).toEqual([
      'Alder Test, running low row for "Lisinopril": 1 day left is a problem, not a notice - answer Alder Test '
      + '"Needs attention" or "No" and type this medication under her problems, or remove the row.',
      'Alder Test, running low row for "Metformin": 0 days left is a problem, not a notice - answer Alder Test '
      + '"Needs attention" or "No" and type this medication under her problems, or remove the row.',
    ]);
  });

  it("BOTH rows are shown, not just the first, and the count is said in words", async () => {
    await screenshotCase();
    expect(blockingLines()).toHaveLength(2);
    expect(noteBox().textContent).toContain("2 rows still need you before you can submit.");
  });

  it("every line has a 'Go to this row' tap pointing at that row's own element", async () => {
    await screenshotCase();
    const targets = jumps().map((b) => b.getAttribute("data-target"));
    expect(jumps()).toHaveLength(2);
    expect(jumps().map((b) => b.textContent)).toEqual(["Go to this row", "Go to this row"]);
    expect(new Set(targets).size).toBe(2);
    // each target is a real element on the page, and it is the right notice row
    for (const [i, id] of targets.entries()) {
      const el = document.getElementById(id);
      expect(el).not.toBeNull();
      expect(el).toBe(notices("res-a")[i]);
      expect(el.getAttribute("data-testid")).toBe("mar-notice");
    }
  });

  it("the tap moves the page and puts the cursor in that row, and changes no answer", async () => {
    await screenshotCase();
    const target = document.getElementById(jumps()[1].getAttribute("data-target"));
    const scrolled = [];
    target.scrollIntoView = (opts) => scrolled.push(opts);

    await click(jumps()[1]);

    expect(scrolled).toEqual([{ behavior: "smooth", block: "center" }]);
    expect(document.activeElement).toBe(target.querySelector('[aria-label^="Notice medication"]'));
    // nothing about the check moved
    expect(btn(card("res-a"), "Yes").getAttribute("aria-pressed")).toBe("true");
    expect(notices("res-a").map((n) => n.querySelector('[aria-label^="Notice days"]').value)).toEqual(["1", "0"]);
    expect(bottom("Submit").disabled).toBe(true);
  });

  it("the resident is NOT moved to Needs attention by the message or the tap", async () => {
    await screenshotCase();
    await click(jumps()[0]);
    expect(btn(card("res-a"), "Yes").getAttribute("aria-pressed")).toBe("true");
    expect(btn(card("res-a"), "Needs attention").getAttribute("aria-pressed")).toBe("false");
    expect(card("res-a").querySelector('[data-testid="problems"]')).toBeNull();
  });

  it("fixing one row leaves one line; fixing both clears the message and frees Submit", async () => {
    await screenshotCase();
    await setInput(notices("res-a")[0].querySelector('[aria-label^="Notice days"]'), "18");
    expect(blockingLines()).toHaveLength(1);
    expect(noteBox().textContent).toContain("One row still needs you before you can submit.");
    expect(blockingText()[0]).toContain('running low row for "Metformin"');
    expect(bottom("Submit").disabled).toBe(true);

    await setInput(notices("res-a")[1].querySelector('[aria-label^="Notice days"]'), "20");
    expect(noteBox()).toBeNull();
    expect(blockingLines()).toEqual([]);
    expect(bottom("Submit").disabled).toBe(false);
  });

  it("removing the rows still works, for anyone who wants that route", async () => {
    await screenshotCase();
    for (let i = 0; i < 2; i += 1) {
      const remove = [...notices("res-a")[0].querySelectorAll("button")].find((b) => /Remove/.test(b.textContent));
      await click(remove);
    }
    expect(notices("res-a")).toEqual([]);
    expect(noteBox()).toBeNull();
    expect(bottom("Submit").disabled).toBe(false);
  });

  it("Save draft still sends the same thing: the answers, with the unfinished notices left out", async () => {
    const state = await screenshotCase();
    await click(bottom("Save draft"));
    const save = state.calls.filter((c) => c.name === "mar_check_save").at(-1);
    expect(save.args.p_answers).toEqual([
      { resident_id: "res-a", status: "met", note: null, notices: [] },
      { resident_id: "res-b", status: "met", note: null, notices: [] },
    ]);
  });
});

describe("a half-typed problem row under a flagged resident", () => {
  it("is named with its position when the medication is still blank", async () => {
    const { transport } = createMarCheckStub(); setMarCheckTransport(transport);
    await mount();
    await click(btn(card("res-a"), "No"));
    await click(btn(card("res-b"), "Yes"));
    await click([...card("res-a").querySelectorAll("button")].find((b) => /^\s*Add a medication\s*$/.test(b.textContent)));
    const tick = card("res-a").querySelector('input[data-check-code]');
    await click(tick);

    expect(blockingLines()).toHaveLength(1);
    expect(blockingText()[0]).toBe("Alder Test, medication row 1: Type the medication name for Alder Test, or remove the row.");
    const el = document.getElementById(jumps()[0].getAttribute("data-target"));
    expect(el.getAttribute("data-testid")).toBe("mar-med");
    expect(bottom("Submit").disabled).toBe(true);
  });
});
