// @vitest-environment jsdom
// Reuse for GuidedVisit: PersonRows, the answers helpers and the draft/save queue can be imported by name from their own files and used
// without WalkthroughForm. Re-exports from the old paths must be the same objects, so nothing is duplicated.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import * as answersMod from "@/lib/walkthroughAnswers";
import * as logicMod from "@/lib/overseerWalkthroughLogic";
import PersonRowsDefault, { PersonRows } from "@/components/overseer/PersonRows";
import ItemRowMod, { AnswerFields, PersonRows as PersonRowsViaItemRow } from "@/components/overseer/WalkthroughItemRow";
import useWalkthroughAnswersDefault, { useWalkthroughAnswers, SAVE_DELAY_MS, FAILED_SAVE_TEXT, FAILED_SAVE_TEXT_NO_DRAFT } from "@/hooks/useWalkthroughAnswers";

const ANSWER_EXPORTS = [
  "mergeAnswer", "mergeAnswers", "LABEL_MAX", "PERSON_NAME_WARNING", "EMPTY_PERSON_ITEM", "NAME_LOCKED_HINT", "NO_FULL_NAMES_WARNING",
  "normLabel", "cleanLabel", "isPerPerson", "rowKey", "newRowId", "rowsOf", "visibleRows", "addBlankRow", "changeRow", "answerRow", "commitName",
  "commitAllNames", "removeRow", "answersToArray", "clearSent", "markSaved", "orphanTombstones", "itemBlocker", "rowBlocker",
  "missingRequiredPhoto", "reviewCounts", "itemDone", "sectionProgress", "groupSections",
  // the photo rule (owner rule 2026-12-11): three settings, and the label/blocker helpers built on them
  "PHOTO_OPTIONAL", "PHOTO_REQUIRED", "PHOTO_REQUIRED_IF_PROBLEM", "PHOTO_REQUIREMENTS", "PROBLEM_STATUSES",
  "PHOTO_BLOCKER_MESSAGE", "photoRequired", "photoMissing", "photoButtonLabel",
];

describe("importable by name from their own files", () => {
  it("every answers helper is exported by walkthroughAnswers.js and is the same object from the old overseerWalkthroughLogic path", () => {
    for (const name of ANSWER_EXPORTS) {
      expect(answersMod[name], name).toBeDefined();
      expect(logicMod[name], `${name} via overseerWalkthroughLogic`).toBe(answersMod[name]);
    }
  });
  it("PersonRows is a named and default export of its own file and the same component from WalkthroughItemRow", () => {
    expect(typeof PersonRows).toBe("function");
    expect(PersonRowsDefault).toBe(PersonRows);
    expect(PersonRowsViaItemRow).toBe(PersonRows);
    expect(typeof AnswerFields).toBe("function");
    expect(typeof ItemRowMod).toBe("function");
  });
  it("the hook is a named and default export of its own file", () => {
    expect(typeof useWalkthroughAnswers).toBe("function");
    expect(useWalkthroughAnswersDefault).toBe(useWalkthroughAnswers);
    expect(SAVE_DELAY_MS).toBe(800);
  });
});

let host; let root;
beforeEach(() => { window.localStorage.clear(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.useRealTimers(); });

describe("PersonRows alone, with no walkthrough around it", () => {
  it("renders the rows it is given, calls the handlers with the row key, and shows the generic add label", async () => {
    const seen = [];
    const rows = [{ key: "i#a", resident_label: "Mary", saved: true }, { key: "i#b", resident_label: "", saved: false }];
    await act(async () => {
      root.render(
        <PersonRows
          rows={rows}
          addLabel="Add another person"
          renderFields={(r) => <span data-testid={`f-${r.key}`}>fields</span>}
          onAdd={() => seen.push("add")}
          onRemove={(k) => seen.push(`remove:${k}`)}
          onChangeName={(k, t) => seen.push(`name:${k}:${t}`)}
          onCommitName={(k) => seen.push(`commit:${k}`)}
        />,
      );
    });
    expect(host.querySelectorAll("[data-row-key]")).toHaveLength(2);
    expect(host.querySelector('[data-testid="f-i#a"]')).not.toBeNull();
    const saved = host.querySelector('[data-row-key="i#a"] input');
    expect(saved.disabled || saved.readOnly).toBe(true);
    expect(host.querySelector('[data-row-key="i#b"] input').getAttribute("maxlength")).toBe("60");
    const btn = (label) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent.trim() === label || b.getAttribute("aria-label") === label);
    await act(async () => { btn("Add another person").dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { btn("Remove Mary").dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(seen).toEqual(["add", "remove:i#a"]);
  });
  it("with no rows it shows the empty text", async () => {
    await act(async () => { root.render(<PersonRows rows={[]} renderFields={() => null} onAdd={() => {}} onRemove={() => {}} onChangeName={() => {}} onCommitName={() => {}} />); });
    expect(host.querySelector('[data-testid="person-rows-empty"]').textContent).toContain("No one is listed.");
  });
});

describe("phone sizes (class tokens; jsdom has no layout, so the pixel result is Tailwind's: h-11 = 44px, h-12 = 48px)", () => {
  const has = (el, ...tokens) => tokens.every((t) => el.className.split(/\s+/).includes(t));
  it("PersonRows: name box 44px tall with 16px text, Remove 44px, Add another person 48px", async () => {
    await act(async () => {
      root.render(<PersonRows rows={[{ key: "i#a", resident_label: "", saved: false }]} renderFields={() => null} onAdd={() => {}} onRemove={() => {}} onChangeName={() => {}} onCommitName={() => {}} />);
    });
    const name = host.querySelector("[data-row-key] input");
    expect(has(name, "h-11", "text-base", "md:text-base")).toBe(true);
    const btn = (label) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent.trim() === label || b.getAttribute("aria-label") === label);
    expect(has(btn("Remove person 1"), "h-11")).toBe(true);
    expect(has(btn("Add another person"), "h-12")).toBe(true);
  });
  it("AnswerFields: the status buttons stay 48px and the Unsafe right now row is at least 44px tall", async () => {
    await act(async () => { root.render(<AnswerFields item={{ id: "x", photo_requirement: "optional" }} answer={{}} onChange={() => {}} />); });
    const unsafe = Array.from(host.querySelectorAll("label")).find((l) => l.textContent.includes("Unsafe right now?"));
    expect(has(unsafe, "min-h-[44px]")).toBe(true);
    expect(has(unsafe.querySelector("input"), "h-5", "w-5")).toBe(true);
    for (const b of Array.from(host.querySelectorAll("button")).filter((x) => ["Met", "Needs attention", "Not met", "N/A"].includes(x.textContent.trim()))) expect(has(b, "h-12")).toBe(true);
  });
});

describe("useWalkthroughAnswers alone, with a fake save function", () => {
  function Harness({ saveFn, onApi, walkthroughId = "wt-9", persistDraft }) {
    const api = useWalkthroughAnswers({ walkthroughId, clientKey: "reuse-key", saveFn, ...(persistDraft === undefined ? {} : { persistDraft }) });
    onApi(api);
    return <pre data-testid="a">{JSON.stringify(api.answers)}</pre>;
  }
  async function mount(saveFn, walkthroughId, persistDraft) {
    let api;
    await act(async () => { root.render(<Harness saveFn={saveFn} walkthroughId={walkthroughId} persistDraft={persistDraft} onApi={(a) => { api = a; }} />); });
    return () => api;
  }

  it("an ordinary item is saved whole after the quiet time, under the walkthrough id", async () => {
    const saveFn = vi.fn(async () => ({ ok: true }));
    const get = await mount(saveFn);
    await act(async () => { get().change("item-1", { status: "met" }); });
    expect(saveFn).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
    expect(saveFn).toHaveBeenCalledTimes(1);
    expect(saveFn.mock.calls[0][0]).toBe("wt-9");
    expect(saveFn.mock.calls[0][1]).toEqual([expect.objectContaining({ item_id: "item-1", status: "met" })]);
    expect(get().saveState).toBe("Saved");
  });

  it("two people on one item become two answers; the name locks once saved; removing a saved row re-sends it as N/A", async () => {
    const saveFn = vi.fn(async () => ({ ok: true }));
    const get = await mount(saveFn);
    let k1; let k2;
    await act(async () => { get().addRow("item-r"); });
    k1 = Object.keys(get().answers).find((k) => k.startsWith("item-r#"));
    await act(async () => { get().changeName(k1, "Mary"); get().commitRowName(k1); });
    await act(async () => { get().changeRowAnswer(k1, { status: "met" }); });
    await act(async () => { get().addRow("item-r"); });
    k2 = Object.keys(get().answers).find((k) => k.startsWith("item-r#") && k !== k1);
    await act(async () => { get().changeName(k2, "Jose"); get().commitRowName(k2); });
    await act(async () => { get().changeRowAnswer(k2, { status: "needs_attention" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
    const sent = saveFn.mock.calls.flatMap((c) => c[1]).map((a) => [a.resident_label, a.status]).sort();
    expect(sent).toEqual([["Jose", "needs_attention"], ["Mary", "met"]]);
    expect(get().answers[k1].saved).toBe(true);
    await act(async () => { get().removeRowAt(k1); });
    await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
    expect(saveFn.mock.calls.at(-1)[1]).toEqual([expect.objectContaining({ resident_label: "Mary", status: "na" })]);
  });

  it("a row removed while its save is in flight is re-sent as N/A right after (hook only)", async () => {
    const calls = []; let release;
    const saveFn = vi.fn((id, answers) => new Promise((resolve) => { calls.push(answers); release = () => resolve({ ok: true }); }));
    const get = await mount(saveFn);
    await act(async () => { get().addRow("item-r"); });
    const k = Object.keys(get().answers).find((x) => x.startsWith("item-r#"));
    await act(async () => { get().changeName(k, "Tom"); get().commitRowName(k); });
    await act(async () => { get().changeRowAnswer(k, { status: "needs_attention" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); }); // the save starts and waits
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([expect.objectContaining({ resident_label: "Tom", status: "needs_attention" })]);
    await act(async () => { get().removeRowAt(k); }); // never saved as far as the screen knows, so it is deleted from the screen
    expect(Object.keys(get().answers).filter((x) => x.startsWith("item-r#"))).toHaveLength(0);
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); }); // first save lands: Tom is now in the database
    expect(calls).toHaveLength(2); // the N/A follow-up was started without any new typing
    expect(calls[1]).toEqual([expect.objectContaining({ resident_label: "Tom", status: "na", urgent: false, photo_paths: [] })]);
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
    expect(get().saveState).toBe("Saved");
    expect(saveFn).toHaveBeenCalledTimes(2);
  });

  it("flush(id) resolves false when the save fails, keeps the draft on the phone, and true once a later save works", async () => {
    let ok = false;
    const saveFn = vi.fn(async () => ({ ok }));
    const get = await mount(saveFn);
    await act(async () => { get().change("item-1", { status: "not_met" }); });
    let r;
    await act(async () => { r = await get().flush("wt-9"); });
    expect(r).toBe(false);
    expect(get().saveState).toBe(FAILED_SAVE_TEXT);
    expect(window.localStorage.length).toBeGreaterThan(0);
    ok = true;
    await act(async () => { r = await get().flush("wt-9"); });
    expect(r).toBe(true);
  });

  it("after a failed save nothing is retried by itself; the next change (or a flush) sends the failed row again with it", async () => {
    let ok = false;
    const saveFn = vi.fn(async () => ({ ok }));
    const get = await mount(saveFn);
    await act(async () => { get().change("item-1", { status: "met" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
    expect(saveFn).toHaveBeenCalledTimes(1); // the autosave failed
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60 * 1000); }); // ten minutes, back online or not
    expect(saveFn).toHaveBeenCalledTimes(1); // no timer, no retry
    ok = true;
    await act(async () => { get().change("item-2", { status: "not_met" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
    expect(saveFn).toHaveBeenCalledTimes(2);
    expect(saveFn.mock.calls[1][1].map((a) => a.item_id).sort()).toEqual(["item-1", "item-2"]);
    expect(get().saveState).toBe("Saved");
  });

  it("persistDraft false: nothing is read, written or deleted on the phone, saving to the server still works, and the failed text claims no phone copy", async () => {
    window.localStorage.setItem(logicMod.draftKey("reuse-key"), JSON.stringify({ answers: { stale: { status: "met" } } })); // a draft that must be ignored
    const before = JSON.stringify(Object.entries(window.localStorage));
    let ok = true;
    const saveFn = vi.fn(async () => ({ ok }));
    const get = await mount(saveFn, "wt-9", false);
    expect(get().answers).toEqual({}); // the existing draft was not loaded
    await act(async () => { get().change("item-1", { status: "met" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
    expect(saveFn).toHaveBeenCalledTimes(1);
    expect(get().saveState).toBe("Saved");
    ok = false;
    await act(async () => { get().change("item-1", { status: "not_met" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
    expect(get().saveState).toBe(FAILED_SAVE_TEXT_NO_DRAFT);
    expect(FAILED_SAVE_TEXT_NO_DRAFT).not.toMatch(/phone/i);
    await act(async () => { get().discardDraft(); });
    expect(JSON.stringify(Object.entries(window.localStorage))).toBe(before); // untouched, not even the stale draft deleted
  });

  it("persistDraft left out behaves as true: the draft is written and read back", async () => {
    const get = await mount(vi.fn(async () => ({ ok: true })));
    await act(async () => { get().change("item-1", { status: "met" }); });
    expect(window.localStorage.length).toBe(1);
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    const get2 = await mount(vi.fn(async () => ({ ok: true })));
    expect(get2().answers["item-1"]).toEqual(expect.objectContaining({ status: "met" }));
  });

  describe("a reopened draft is queued as unsent", () => {
    async function firstSession(saveFn, closeBeforeSave) {
      const get = await mount(saveFn);
      await act(async () => { get().change("item-1", { status: "met" }); get().change("item-2", { status: "not_met", note: "broken lock" }); });
      if (!closeBeforeSave) await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
      await act(async () => { root.unmount(); }); // the tab closes
      root = createRoot(host);
    }
    const ids = (fn) => fn.mock.calls.flatMap((c) => c[1]).map((a) => a.item_id).sort();

    it("after an autosave that FAILED, the reopened answers are sent by the next flush (departure or submit)", async () => {
      const failing = vi.fn(async () => ({ ok: false }));
      await firstSession(failing, false);
      expect(failing).toHaveBeenCalled();
      const saveFn = vi.fn(async () => ({ ok: true }));
      const get = await mount(saveFn);
      expect(Object.keys(get().answers).sort()).toEqual(["item-1", "item-2"]); // shown again
      expect(saveFn).not.toHaveBeenCalled(); // nothing is sent until something flushes
      let r;
      await act(async () => { r = await get().flush("wt-9"); });
      expect(r).toBe(true);
      expect(ids(saveFn)).toEqual(["item-1", "item-2"]);
      expect(saveFn.mock.calls[0][1].find((a) => a.item_id === "item-2").note).toBe("broken lock");
      await act(async () => { await get().flush("wt-9"); });
      expect(saveFn).toHaveBeenCalledTimes(1); // sent once; the queue is empty again
    });

    it("after the tab closed INSIDE the 800 ms delay (no save was ever tried), the reopened answers are sent by the next flush", async () => {
      const never = vi.fn(async () => ({ ok: true }));
      await firstSession(never, true);
      expect(never).not.toHaveBeenCalled();
      const saveFn = vi.fn(async () => ({ ok: true }));
      const get = await mount(saveFn);
      await act(async () => { await get().flush("wt-9"); });
      expect(ids(saveFn)).toEqual(["item-1", "item-2"]);
    });

    it("the next ordinary change also carries the restored rows with it", async () => {
      await firstSession(vi.fn(async () => ({ ok: false })), false);
      const saveFn = vi.fn(async () => ({ ok: true }));
      const get = await mount(saveFn);
      await act(async () => { get().change("item-3", { status: "met" }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
      expect(ids(saveFn)).toEqual(["item-1", "item-2", "item-3"]);
    });

    it("a restored person row that is saved and named is sent again as the same row; a half-typed one is not sent", async () => {
      const get1 = await mount(vi.fn(async () => ({ ok: false })));
      await act(async () => { get1().addRow("item-r"); });
      const k1 = Object.keys(get1().answers).find((x) => x.startsWith("item-r#"));
      await act(async () => { get1().changeName(k1, "Mary"); get1().commitRowName(k1); });
      await act(async () => { get1().changeRowAnswer(k1, { status: "met" }); });
      await act(async () => { get1().addRow("item-r"); });
      const k2 = Object.keys(get1().answers).find((x) => x.startsWith("item-r#") && x !== k1);
      await act(async () => { get1().changeName(k2, "Jo"); }); // still being typed: no commit, no status
      await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
      await act(async () => { root.unmount(); }); root = createRoot(host);
      const saveFn = vi.fn(async () => ({ ok: true }));
      const get = await mount(saveFn);
      await act(async () => { await get().flush("wt-9"); });
      expect(saveFn.mock.calls.flatMap((c) => c[1]).map((a) => [a.resident_label, a.status])).toEqual([["Mary", "met"]]);
    });

    it("persistDraft false: nothing is restored, nothing extra is sent, and the phone is not touched", async () => {
      window.localStorage.setItem(logicMod.draftKey("reuse-key"), JSON.stringify({ answers: { "item-1": { item_id: "item-1", status: "met" } } }));
      const before = JSON.stringify(Object.entries(window.localStorage));
      const saveFn = vi.fn(async () => ({ ok: true }));
      const get = await mount(saveFn, "wt-9", false);
      expect(get().answers).toEqual({});
      await act(async () => { await get().flush("wt-9"); });
      expect(saveFn).not.toHaveBeenCalled();
      await act(async () => { get().change("item-9", { status: "met" }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
      expect(ids(saveFn)).toEqual(["item-9"]); // only what she changed in this session, never the old draft
      expect(JSON.stringify(Object.entries(window.localStorage))).toBe(before);
    });
  });

  it("discardDraft removes the on-phone draft", async () => {
    const get = await mount(vi.fn(async () => ({ ok: true })));
    await act(async () => { get().change("item-1", { status: "met" }); });
    expect(window.localStorage.length).toBeGreaterThan(0);
    await act(async () => { get().discardDraft(); });
    expect(window.localStorage.length).toBe(0);
  });

  it("nothing is sent while the walkthrough has no id", async () => {
    const saveFn = vi.fn(async () => ({ ok: true }));
    const get = await mount(saveFn, null);
    await act(async () => { get().change("item-1", { status: "met" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 50); });
    expect(saveFn).not.toHaveBeenCalled();
  });
});
