// @vitest-environment jsdom
// Renders the real ScorecardPage against the contract-shaped stub transport.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { mondayOf, previousMonday } from "@/lib/overseerScorecardView";
import { todayLA } from "@/lib/dateLA";
import ScorecardPage from "@/components/overseer/scorecard/ScorecardPage";
import { setScorecardTransport } from "@/lib/overseerScorecardApi";
import { createScorecardStub, STUB_RULES } from "@/lib/__fixtures__/scorecardStub";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root, host;
const tick = async (ms = 0) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
async function mount(stub, props = { facilityId: "f1", isPractice: false }) {
  setScorecardTransport(stub);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<ScorecardPage {...props} />); });
  await tick(); await tick();
}
const q = (sel) => host.querySelector(sel);
const qa = (sel) => [...host.querySelectorAll(sel)];
async function click(sel) { await act(async () => { q(sel).dispatchEvent(new MouseEvent("click", { bubbles: true })); }); }
async function typeInto(sel, value) {
  const el = q(sel);
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
beforeEach(() => { try { window.localStorage.clear(); } catch { /* none */ } });
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  if (host) host.remove();
  root = host = null;
  setScorecardTransport(null);
});

describe("(a) three kinds render", () => {
  it("7, 6 and 8 rows; rating-only rows have no status control; STF-3 opens N/A; every row has a Computed from line", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    expect(qa('[data-testid^="row-"]')).toHaveLength(7);
    for (const [tab, n] of [["facility", 6], ["staff", 8]]) {
      await click(`[data-testid="tab-${tab}"]`);
      await tick(); await tick();
      expect(qa(`[data-testid="kind-${tab}"] [data-testid^="row-"]`)).toHaveLength(n);
    }
    // rating only
    expect(q('[data-testid="row-RES-7"]')).not.toBeNull();
    expect(q('[data-testid="status-RES-7"]')).toBeNull();
    expect(q('[data-testid="status-FAC-6"]')).toBeNull();
    expect(q('[data-testid="status-STF-8"]')).toBeNull();
    expect(q('[data-testid="status-RES-1"]')).not.toBeNull();
    // STF-3 opens N/A
    expect(q('[data-testid="status-STF-3-na"]').getAttribute("aria-pressed")).toBe("true");
    expect(q('[data-testid="status-RES-1-na"]').getAttribute("aria-pressed")).toBe("false");
    // computed line on every row
    const rows = qa('[data-testid^="row-"]');
    expect(rows).toHaveLength(21);
    for (const r of rows) expect(r.textContent).toContain("Computed from:");
    // a rating-only row has no sources (S3a's sample) and still shows a line
    expect(q('[data-testid="computed-RES-7"]').textContent).toBe("Computed from: no walkthrough question");
    expect(q('[data-testid="computed-RES-1"]').textContent).toBe("Computed from: STUB QUESTION W-RES-1-a Met (10)");
    // the notes box is on each kind
    expect(qa('[data-testid^="notes-"]')).toHaveLength(3);
  });
});

describe("(b) the chip", () => {
  it("shows at a difference of 3, not at 2; the threshold is read from the rules", async () => {
    const stub = createScorecardStub(); // RES-1 computed Met = 10 points
    await mount(stub);
    await click('[data-testid="rating-RES-1-8"]');
    expect(q('[data-testid="chip-RES-1"]')).toBeNull(); // 10 vs 8 = 2
    await click('[data-testid="rating-RES-1-7"]');
    expect(q('[data-testid="chip-RES-1"]').textContent).toBe("differs by 3");
    await click('[data-testid="status-RES-1-na"]');
    expect(q('[data-testid="chip-RES-1"]')).toBeNull(); // N/A hides rating and chip
  });
  it("changing the stub's threshold changes the behavior", async () => {
    const stub = createScorecardStub({ rules: { ...STUB_RULES, item_gap_chip_threshold: 2 } });
    await mount(stub);
    await click('[data-testid="rating-RES-1-8"]');
    expect(q('[data-testid="chip-RES-1"]').textContent).toBe("differs by 2");
  });
  it("the chip never blocks: Submit still goes to the server", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await click('[data-testid="rating-RES-1-1"]');
    expect(q('[data-testid="chip-RES-1"]')).not.toBeNull();
    expect(q('[data-testid="submit-resident"]').disabled).toBe(false);
  });
});

describe("(c) warnings on draft, blockers on Submit, nothing blocked on the client", () => {
  it("out-of-band rating: a hint at once, the server's warning after the draft save, the server's blockers on Submit", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await click('[data-testid="status-RES-1-met"]');
    await click('[data-testid="rating-RES-1-4"]');
    expect(q('[data-testid="hint-RES-1"]').textContent).toContain("outside the usual range");
    expect(q('[data-testid="reason-RES-1"]')).not.toBeNull();
    await tick(900); // the debounce
    expect(stub.calls.some((c) => c.name === "scorecard_save")).toBe(true);
    expect(q('[data-testid="warning-RES-1"]').textContent).toBe("SERVER: rating 4 does not fit met.");
    // submit with the other rows empty: the client lets it through, the server answers with blockers
    expect(q('[data-testid="submit-resident"]').disabled).toBe(false);
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    expect(stub.calls.filter((c) => c.name === "scorecard_submit")).toHaveLength(1);
    expect(q('[data-testid="blocker-RES-1"]').textContent).toContain("do not agree");
    expect(q('[data-testid="blocker-RES-2"]').textContent).toContain("needs an answer");
    expect(q('[data-testid="score-result"]')).toBeNull();
  });
});

async function fillResident(stub) {
  for (const [i, st] of [[1, "met"], [2, "needs_attention"], [3, "not_met"], [4, "met"], [5, "met"], [6, "met"]]) {
    await click(`[data-testid="status-RES-${i}-${st}"]`);
    await click(`[data-testid="rating-RES-${i}-${st === "met" ? 9 : st === "needs_attention" ? 5 : 1}"]`);
  }
  await click('[data-testid="rating-RES-7-8"]');
  await tick(900);
  return stub;
}

describe("(d) basis label and the server's scores", () => {
  it("after Submit the server's scores come back unchanged", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await fillResident(stub);
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    const res = q('[data-testid="score-result"]');
    expect(res).not.toBeNull();
    expect(res.textContent).toContain("Computed score: 6.40");
    expect(res.textContent).toContain("Your score: 7.25");
    expect(res.textContent).toContain("Gap: 0.85");
    expect(res.textContent).toContain("Items counted: 6");
    expect(res.textContent).toContain("Based on Monday's answers");
    expect(res.textContent).toContain("STUB LABEL RES-7: 8");
  });
  it("no label when basis is latest, even with a computed score", async () => {
    const stub = createScorecardStub({ basis: "latest" });
    await mount(stub);
    await fillResident(stub);
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    expect(q('[data-testid="score-result"]').textContent).toContain("Computed score: 6.40");
    expect(q('[data-testid="basis-label"]')).toBeNull();
    expect(host.textContent).not.toContain("Based on Monday");
  });
  it("no_walkthrough:true shows a calm notice, no label, no chips, and the form still works", async () => {
    const stub = createScorecardStub({ noWalkthrough: true });
    await mount(stub);
    expect(q('[data-testid="no-walkthrough"]').textContent).toContain("no submitted walkthrough");
    expect(q('[data-testid="basis-label"]')).toBeNull();
    await click('[data-testid="rating-RES-1-1"]');
    expect(q('[data-testid="chip-RES-1"]')).toBeNull();
    expect(q('[data-testid="submit-resident"]').disabled).toBe(false);
  });
  it("practice sends no facility id", async () => {
    const stub = createScorecardStub();
    await mount(stub, { facilityId: "f1", isPractice: true });
    const start = stub.calls.find((c) => c.name === "scorecard_start");
    expect(start.args.p_facility_id).toBeNull();
    expect(host.textContent.toLowerCase()).toContain("practice");
  });
});

// ---- the notes box: "Notes and potential fires" ----
const saves = (stub) => stub.calls.filter((c) => c.name === "scorecard_save");
const NOTES = "Furnace is making a noise. Possible fire risk near the kitchen.";

describe("notes box reaches the call", () => {
  it("is labelled, and typed text goes out as p_notes on the debounced save (no answers needed)", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    expect(q('label[for="notes-resident"]').textContent).toBe("Notes and potential fires");
    await typeInto('[data-testid="notes-resident"]', NOTES);
    expect(saves(stub)).toHaveLength(0);
    await tick(900);
    expect(saves(stub)).toHaveLength(1);
    expect(saves(stub)[0].args).toEqual({ p_scorecard_id: "sc-resident", p_answers: [], p_notes: NOTES });
    expect(stub.state.notes).toBe(NOTES);
  });
  it("answers and notes together are one call; later answer-only saves carry the same notes again (N1: every save)", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await click('[data-testid="status-RES-1-met"]');
    await typeInto('[data-testid="notes-resident"]', NOTES);
    await tick(900);
    expect(saves(stub)).toHaveLength(1);
    expect(saves(stub)[0].args.p_notes).toBe(NOTES);
    expect(saves(stub)[0].args.p_answers.map((a) => a.item_code)).toEqual(["RES-1"]);
    await click('[data-testid="rating-RES-1-9"]');
    await tick(900);
    expect(saves(stub)).toHaveLength(2);
    expect(saves(stub)[1].args.p_notes).toBe(NOTES);
  });
  it("an answer-only save keeps the notes the server holds (the box was loaded from the server, so it does not wipe them)", async () => {
    const stub = createScorecardStub({ initialNotes: "Held on the server." });
    await mount(stub);
    await click('[data-testid="status-RES-1-met"]');
    await tick(900);
    expect(saves(stub)).toHaveLength(1);
    expect(saves(stub)[0].args.p_notes).toBe("Held on the server.");
    expect(stub.state.notes).toBe("Held on the server.");
  });
  it("blank box over blank server notes: every save still carries p_notes (blank)", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await click('[data-testid="status-RES-1-met"]');
    await tick(900);
    expect(saves(stub)[0].args.p_notes).toBe("");
  });
  it("when the notes could not be read back, an answer-only save sends no p_notes (cannot clear what it never saw)", async () => {
    const stub = createScorecardStub({ initialNotes: "Held on the server." });
    const wrapped = async (name, args) => (name === "scorecard_get" ? { ok: false, error: "Not available yet." } : stub(name, args));
    wrapped.calls = stub.calls;
    await mount(wrapped);
    await click('[data-testid="status-RES-1-met"]');
    await tick(900);
    expect("p_notes" in saves(stub)[0].args).toBe(false);
    expect(stub.state.notes).toBe("Held on the server.");
  });
  it("Submit saves the notes first, in the same breath, even when the debounce has not fired", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await typeInto('[data-testid="notes-resident"]', NOTES);
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    const names = stub.calls.map((c) => c.name);
    const iSave = names.lastIndexOf("scorecard_save");
    const iSubmit = names.indexOf("scorecard_submit");
    expect(iSave).toBeGreaterThan(-1);
    expect(iSave).toBeLessThan(iSubmit);
    expect(stub.calls[iSave].args.p_notes).toBe(NOTES);
    expect(stub.state.notes).toBe(NOTES);
  });
  it("sent once: after a good save the same text is not sent again", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await typeInto('[data-testid="notes-resident"]', NOTES);
    await tick(900);
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    expect(saves(stub)).toHaveLength(1);
  });
});

describe("notes load back on reopen", () => {
  it("another phone (nothing stored locally) shows what the server holds, read through scorecard_get", async () => {
    const stub = createScorecardStub({ initialNotes: "Saved earlier from the office." });
    await mount(stub);
    expect(stub.calls.filter((c) => c.name === "scorecard_get")).toHaveLength(1);
    expect(q('[data-testid="notes-resident"]').value).toBe("Saved earlier from the office.");
    // and viewing them sends nothing back
    await tick(900);
    expect(saves(stub)).toHaveLength(0);
  });
  it("save, close, reopen the same scorecard: the box comes back filled", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await typeInto('[data-testid="notes-resident"]', NOTES);
    await tick(900);
    await act(async () => root.unmount()); host.remove();
    window.localStorage.clear();
    await mount(stub);
    expect(q('[data-testid="notes-resident"]').value).toBe(NOTES);
  });
  it("text typed but not yet sent survives a reload and wins over the server's older text", async () => {
    const stub = createScorecardStub({ initialNotes: "Old server text" });
    await mount(stub);
    await typeInto('[data-testid="notes-resident"]', "Newer, never sent");
    await act(async () => root.unmount()); host.remove(); // closed before the debounce fired
    expect(saves(stub)).toHaveLength(0);
    await mount(stub);
    expect(q('[data-testid="notes-resident"]').value).toBe("Newer, never sent");
    await tick(900);
    expect(saves(stub)).toHaveLength(0); // restored text is not auto-sent until she changes it or submits
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    expect(saves(stub).pop().args.p_notes).toBe("Newer, never sent");
  });
});

describe("clearing the box", () => {
  it("emptying notes the server holds sends '' so they clear; emptying a box that was always empty sends nothing", async () => {
    const stub = createScorecardStub({ initialNotes: "Something" });
    await mount(stub);
    await typeInto('[data-testid="notes-resident"]', "");
    await tick(900);
    expect(saves(stub)).toHaveLength(1);
    expect(saves(stub)[0].args.p_notes).toBe("");
    expect(stub.state.notes).toBeNull();
    await act(async () => root.unmount()); host.remove(); window.localStorage.clear();

    const empty = createScorecardStub();
    await mount(empty);
    await typeInto('[data-testid="notes-resident"]', "x");
    await typeInto('[data-testid="notes-resident"]', "");
    await tick(900);
    expect(saves(empty)).toHaveLength(0); // the server holds nothing, so there is nothing to clear and nothing is sent
  });
  it("a server warning about the notes shows under the box and does not mark them saved", async () => {
    const stub = createScorecardStub();
    const wrapped = async (name, args) => {
      if (name === "scorecard_save" && args.p_notes) { stub.calls.push({ name, args }); return { ok: true, saved: 0, warnings: [{ item_code: null, code: "invalid_value", message: "The notes are longer than 2000 characters, so they were not saved." }] }; }
      return stub(name, args);
    };
    wrapped.calls = stub.calls;
    await mount(wrapped);
    await typeInto('[data-testid="notes-resident"]', NOTES);
    await tick(900);
    expect(q('[data-testid="notes-warning-resident"]').textContent).toContain("not saved");
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    expect(saves(wrapped).filter((c) => c.args.p_notes === NOTES).length).toBeGreaterThan(1); // still dirty, sent again
  });
});

// ---- shapes taken from S3a's samples (PR 1380) ----
describe("a card that already exists under another key (start answered already_exists)", () => {
  it("picks the card up and rebuilds the Computed-from lines, the saved answers and the notes from scorecard_get", async () => {
    const stub = createScorecardStub({ alreadyExists: true, initialNotes: "Held on the server." });
    // an earlier phone saved these through the same stub
    await stub("scorecard_save", { p_scorecard_id: "sc-resident", p_answers: [{ item_code: "RES-1", rating: 9, status: "met", reason: null }], p_notes: "Held on the server." });
    stub.calls.length = 0;
    await mount(stub);
    expect(q('[data-testid="kind-resident"]')).not.toBeNull();
    expect(q('[data-testid="submit-error"]')).toBeNull();
    expect(stub.calls.filter((c) => c.name === "scorecard_get")).toHaveLength(1);
    expect(q('[data-testid="computed-RES-1"]').textContent).toBe("Computed from: STUB QUESTION W-RES-1-a Met (10)");
    expect(q('[data-testid="computed-RES-7"]').textContent).toBe("Computed from: no walkthrough question");
    expect(q('[data-testid="status-RES-1-met"]').getAttribute("aria-pressed")).toBe("true");
    expect(q('[data-testid="rating-RES-1-9"]').getAttribute("aria-pressed")).toBe("true");
    expect(q('[data-testid="notes-resident"]').value).toBe("Held on the server.");
    expect(q('[data-testid="basis-label"]')).toBeNull(); // a draft has no computed score
  });
  it("a draft reopened on the same key also gets its saved answers back, not only the notes", async () => {
    const stub = createScorecardStub();
    await stub("scorecard_save", { p_scorecard_id: "sc-resident", p_answers: [{ item_code: "RES-2", rating: 5, status: "needs_attention", reason: null }] });
    await mount(stub);
    expect(q('[data-testid="rating-RES-2-5"]').getAttribute("aria-pressed")).toBe("true");
    expect(q('[data-testid="status-RES-2-needs_attention"]').getAttribute("aria-pressed")).toBe("true");
  });
  it("no walkthrough on an existing card: the calm notice shows from the read-back too", async () => {
    const stub = createScorecardStub({ alreadyExists: true, noWalkthrough: true });
    await mount(stub);
    expect(q('[data-testid="no-walkthrough"]')).not.toBeNull();
    expect(q('[data-testid="basis-label"]')).toBeNull();
  });
});

describe("refusals shaped like S3a's samples", () => {
  it("submit before the window opens (window_closed): the server's sentence shows, nothing else changes", async () => {
    const stub = createScorecardStub({ windowClosed: true });
    await mount(stub);
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    expect(q('[data-testid="submit-error"]').textContent).toBe("Submit opens Thursday Dec 3. Your answers are saved as a draft.");
    expect(q('[data-testid="score-result"]')).toBeNull();
    expect(q('[data-testid="submit-resident"]').disabled).toBe(false);
  });
  it("start on a non-Monday (wrong_week): the server's sentence shows", async () => {
    const stub = createScorecardStub({ wrongWeek: true });
    await mount(stub);
    expect(q('[role="alert"]').textContent).toBe("A scorecard week starts on a Monday.");
  });
  it("a refused call (42501 from the database) reads 'You do not have access to this.'", async () => {
    const err = Object.assign(new Error("You do not have access to this."), { code: "42501" });
    await mount(async () => { throw err; });
    expect(host.textContent).toContain("You do not have access to this.");
  });
});

describe("Troy's ruling: the basis label shows only when the card has a computed score", () => {
  it("draft with no computed score (the database says basis monday): hidden", async () => {
    const stub = createScorecardStub(); // prefill rows say basis monday; a draft has no computed score yet
    await mount(stub);
    expect(stub.calls.find((c) => c.name === "scorecard_start")).toBeTruthy();
    expect(q('[data-testid="kind-resident"]')).not.toBeNull();
    expect(q('[data-testid="basis-label"]')).toBeNull();
    expect(host.textContent).not.toContain("Based on Monday");
    // a draft reopened from the server: still hidden
    const again = createScorecardStub({ alreadyExists: true });
    await act(async () => root.unmount()); host.remove(); window.localStorage.clear();
    await mount(again);
    expect(q('[data-testid="basis-label"]')).toBeNull();
  });
  it("submitted with no walkthrough (basis still monday, computed null): hidden, and the calm no-walkthrough notice shows", async () => {
    const stub = createScorecardStub({ noWalkthrough: true });
    await mount(stub);
    await fillResident(stub);
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    const res = q('[data-testid="score-result"]');
    expect(res).not.toBeNull();
    expect(stub.calls.find((c) => c.name === "scorecard_submit")).toBeTruthy();
    expect(res.textContent).toContain("Computed score: None");
    expect(q('[data-testid="basis-label"]')).toBeNull();
    expect(res.textContent).not.toContain("Based on Monday");
    expect(q('[data-testid="no-walkthrough"]').textContent).toContain("no submitted walkthrough");
  });
  it("submitted with a computed score and basis monday: shown", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    await fillResident(stub);
    await click('[data-testid="submit-resident"]');
    await tick(); await tick();
    expect(q('[data-testid="score-result"]').textContent).toContain("Computed score: 6.40");
    expect(q('[data-testid="basis-label"]').textContent).toBe("Based on Monday's answers");
    expect(q('[data-testid="no-walkthrough"]')).toBeNull();
  });
});

describe("this week or last week (late)", () => {
  const THIS = mondayOf(todayLA());
  const LAST = previousMonday(THIS);
  const startWeeks = (stub) => stub.calls.filter((c) => c.name === "scorecard_start").map((c) => c.args.p_week_start);
  it("opens on this week and asks for this Monday only", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    expect(q('[data-testid="week-this"]').getAttribute("aria-pressed")).toBe("true");
    expect(q('[data-testid="week-last"]').getAttribute("aria-pressed")).toBe("false");
    expect(new Set(startWeeks(stub))).toEqual(new Set([THIS]));
  });
  it("Last week starts the previous Monday's scorecard (a Monday, as the server requires) and says it is late", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    expect(q('[data-testid="week-last"]').textContent).toMatch(/Last week, late/);
    await click('[data-testid="week-last"]'); await tick(); await tick();
    expect(q('[data-testid="week-last"]').getAttribute("aria-pressed")).toBe("true");
    expect(startWeeks(stub)).toContain(LAST);
    expect(new Date(`${LAST}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(qa('[data-testid^="row-"]').length).toBeGreaterThan(0);
  });
  it("the kind tabs stay a three-tab list; the week buttons are not tabs", async () => {
    await mount(createScorecardStub());
    expect(qa('[role="tab"]')).toHaveLength(3);
    expect(qa('[data-testid="week-choice"] [role="tab"]')).toHaveLength(0);
  });
  it("going back to this week reuses this week's request key (nothing new is created)", async () => {
    const stub = createScorecardStub();
    await mount(stub);
    const keyThis = stub.calls.find((c) => c.name === "scorecard_start" && c.args.p_week_start === THIS).args.p_client_key;
    await click('[data-testid="week-last"]'); await tick(); await tick();
    await click('[data-testid="week-this"]'); await tick(); await tick();
    const keys = stub.calls.filter((c) => c.name === "scorecard_start" && c.args.p_week_start === THIS && c.args.p_kind === "resident").map((c) => c.args.p_client_key);
    expect(new Set(keys)).toEqual(new Set([keyThis]));
  });
});
