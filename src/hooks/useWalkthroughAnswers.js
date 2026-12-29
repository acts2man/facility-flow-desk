import { useCallback, useEffect, useRef, useState } from "react";
import {
  mergeAnswer, withServerAnswers, answersToArray, addBlankRow, answerRow, changeRow, commitName, commitAllNames, removeRow, clearSent, markSaved, orphanTombstones, onlyKnownItems, visibleRows,
} from "@/lib/walkthroughAnswers";
import { saveDraft, loadDraft, clearDraft } from "@/lib/overseerWalkthroughLogic";
import { ensurePersonRow, findPersonRow } from "@/lib/walkthroughResidents";

export const SAVE_DELAY_MS = 800;
export const FAILED_SAVE_TEXT = "Not sent yet. Saved on this phone. It sends again when you change an answer, stamp departure or submit.";
export const FAILED_SAVE_TEXT_NO_DRAFT = "Not sent yet. It sends again when you change an answer, stamp departure or submit.";
function storage() { try { return window.localStorage; } catch { return null; } }

/**
 * The walkthrough's answers, its on-phone draft and its save queue, with no screen attached (WalkthroughForm and GuidedVisit both use it).
 *
 * Args:
 *   walkthroughId  the id the answers are saved under (null until the walkthrough has started; nothing is sent while it is null)
 *   clientKey      the walkthrough's client key; the on-phone draft is stored under it
 *   saveFn         async (walkthroughId, answersArray) => { ok } ; the caller passes the API call (this hook imports no API)
 *   delayMs        quiet time before an automatic save (default 800)
 *   persistDraft   default true. false = never read, write or delete the on-phone draft (for Practice); the failed-save text then does not claim a phone copy
 *   initialAnswers optional. When given, the draft is owned by the CALLER (WalkthroughForm keeps one draft per person + home + week, with more in it
 *                  than answers): the hook starts from these answers, queues them as unsent, and never reads or writes localStorage itself.
 *   onPersist      optional (answers) => void, called wherever the hook would have written its own draft. Required to go with initialAnswers.
 *   draftWalkthroughId optional. The walkthrough id the restored draft was saved under. The restored answers belong to THAT walkthrough only: they are
 *                  queued once, when the screen opens, and are never sent to (or kept for) a walkthrough with a different id. This is main's rule: when
 *                  the saved walkthrough was cancelled, the form starts again with a new request key and nothing from the old one comes along.
 *   knownItemIds   optional array/Set of the item ids the server offers today. An answer for any other item (a draft written before an item
 *                  was swapped out) stays on the phone but is not sent, because the server refuses the whole save when one answer names an item it no longer offers.
 *   texts          optional { saving, saved, failed } to replace the three status lines (WalkthroughForm keeps main's wording).
 *   Added when #1387 was rebased onto main, so main's draft model stays the only one; a caller that passes none of the three gets the old behaviour.
 * Returns:
 *   answers            the answers map (ordinary items keyed by item id; person rows keyed "<item id>#<row id>")
 *   saveState          "", "Saving...", "Saved" or FAILED_SAVE_TEXT (FAILED_SAVE_TEXT_NO_DRAFT when persistDraft is false)
 *   rowNote            a one-line notice when a typed name reused an existing row ("" otherwise)
 *   flush(id)          save what is queued now; resolves true when nothing is left unsaved, false when the save failed. Call it before departure and submit.
 *   change(itemId, patch)                 an ordinary item
 *   addRow(itemId), changeName(key, text), commitRowName(key), changeRowAnswer(key, patch), removeRowAt(key)   person rows
 *   commitPendingNames()                  settle names still being typed (call when leaving the items step)
 *   discardDraft()                        delete the on-phone draft (after a successful submit)
 *   reset()                               forget every answer and everything queued
 *   loadServerAnswers(arr)                the server's saved answers (walkthrough_get) under this phone's; nothing is re-sent
 */
export function useWalkthroughAnswers({ walkthroughId, clientKey, saveFn, delayMs = SAVE_DELAY_MS, persistDraft = true, initialAnswers, onPersist, texts, draftWalkthroughId, knownItemIds }) {
  const callerOwnsDraft = typeof onPersist === "function";
  const firstKey = useRef(clientKey); // the request key the screen opened with = the key the restored draft was saved under
  const [answers, setAnswers] = useState(() => initialAnswers || {});
  const answersRef = useRef(initialAnswers || {}); // always the newest answers, so a handler never builds on a stale copy
  const persistRef = useRef(onPersist);
  persistRef.current = onPersist;
  const knownRef = useRef(knownItemIds);
  knownRef.current = knownItemIds; // item ids the server offers today; answers for any other item are kept but never sent
  const textRef = useRef(texts);
  textRef.current = texts;
  const T = (k, fallback) => textRef.current?.[k] ?? fallback;
  // Where the draft goes: the caller's own record when it owns the draft, else this hook's localStorage entry (the original behaviour).
  const writeDraft = (next) => {
    if (callerOwnsDraft) { if (persistRef.current) persistRef.current(next); return; }
    if (draftOn.current) saveDraft(storage(), clientKey, { answers: next });
  };
  const [rowNote, setRowNote] = useState("");
  const [saveState, setSaveState] = useState("");
  const timer = useRef(null);
  const foreign = useRef(false);
  const dirty = useRef({});
  const saveRef = useRef(saveFn);
  saveRef.current = saveFn;
  const draftOn = useRef(persistDraft);
  draftOn.current = persistDraft;

  useEffect(() => {
    if (callerOwnsDraft) {
      // The caller restored the draft itself. Every restored row is queued as unsent (see below).
      // Only under the key the draft was saved with. A new key means a new walkthrough (the old one was cancelled): re-queueing the old
      // answers here is what used to hand them to the next walkthrough.
      if (initialAnswers && clientKey === firstKey.current) dirty.current = { ...initialAnswers, ...dirty.current };
      return;
    }
    if (!draftOn.current) return;
    const d = loadDraft(storage(), clientKey);
    if (d?.answers) {
      answersRef.current = d.answers;
      setAnswers(d.answers);
      // The draft does not say which rows reached the server (an autosave may have failed, or the tab closed inside the delay), so every
      // restored row is queued as unsent: the next flush (a change, the departure stamp, submit) sends it. The server upserts by item and
      // name, so re-sending a row it already has changes nothing. Rows with no status or a name still being typed are skipped by answersToArray.
      dirty.current = { ...d.answers, ...dirty.current };
    }
  }, [clientKey]);

  // dirty holds the WHOLE newest row for every key changed since the last save (a person row is sent with its name, status, note and photos).
  const flush = useCallback(async (id) => {
    // A different walkthrough from the one the draft was saved under: whatever was restored is not its answers. Forget it, send nothing.
    if (callerOwnsDraft && id && draftWalkthroughId && id !== draftWalkthroughId && !foreign.current && Object.keys(initialAnswers || {}).length) {
      foreign.current = true;
      if (timer.current) clearTimeout(timer.current);
      dirty.current = {}; answersRef.current = {}; setAnswers({}); setRowNote("");
      return true;
    }
    const snapshot = onlyKnownItems(dirty.current, knownRef.current);
    const patch = answersToArray(snapshot);
    if (!id || !patch.length) return true;
    setSaveState(T("saving", "Saving..."));
    const r = await saveRef.current(id, patch);
    if (!r?.ok) { setSaveState(T("failed", draftOn.current ? FAILED_SAVE_TEXT : FAILED_SAVE_TEXT_NO_DRAFT)); return false; }
    dirty.current = clearSent(dirty.current, snapshot); // a row changed while saving stays queued
    // Rows that were sent are now saved (their names lock). A row removed while it was being sent is in the database: send it as N/A next.
    const orphans = orphanTombstones(snapshot, answersRef.current);
    const next = { ...markSaved(answersRef.current, snapshot), ...orphans };
    answersRef.current = next;
    setAnswers(next);
    writeDraft(next);
    if (Object.keys(orphans).length) { dirty.current = { ...dirty.current, ...orphans }; return flush(id); }
    setSaveState(T("saved", "Saved"));
    return true;
  }, [clientKey]);

  // One way in for every change: store the new answers, queue the rows that changed, drop the rows that are gone, save soon.
  function apply(next, touch = [], drop = []) {
    answersRef.current = next;
    setAnswers(next);
    writeDraft(next);
    const d = { ...dirty.current };
    for (const k of drop) delete d[k];
    for (const k of touch) if (next[k]) d[k] = next[k];
    dirty.current = d;
    if (timer.current) clearTimeout(timer.current);
    const id = walkthroughId;
    timer.current = setTimeout(() => flush(id), delayMs);
  }
  // An ordinary item (one answer, keyed by the item id).
  function change(itemId, patch) { apply(mergeAnswer(answersRef.current, itemId, patch), [itemId]); }
  // A person item: one row per person.
  function addRow(itemId) { setRowNote(""); apply(addBlankRow(answersRef.current, itemId).map); }
  function changeName(key, text) { apply(changeRow(answersRef.current, key, { resident_label: text }), [key]); }
  function commitRowName(key) {
    const before = answersRef.current;
    const r = commitName(before, key);
    if (r.reused) setRowNote(`${r.map[r.key]?.resident_label || "That name"} is already on this list, so that row was reused.`);
    if (r.map !== before) apply(r.map, [r.key], r.droppedKey ? [r.droppedKey] : []);
  }
  function commitPendingNames() {
    const r = commitAllNames(answersRef.current);
    if (r.map !== answersRef.current) apply(r.map, r.touch, r.drop);
  }
  function changeRowAnswer(key, patch) {
    const r = answerRow(answersRef.current, key, patch);
    apply(r.map, [r.key], r.droppedKey ? [r.droppedKey] : []);
  }
  function removeRowAt(key) {
    setRowNote("");
    const r = removeRow(answersRef.current, key);
    apply(r.map, r.deleted ? [] : [key], r.deleted ? [key] : []);
  }
  // Fill a person item with the home's residents (names come from the CRM, she never types them). Skips a name already on the item.
  // patches (optional): { [name]: answer patch } for a row that starts answered, e.g. a 602 the CRM shows as expired.
  function seedRows(itemId, names, patches = {}) {
    let map = answersRef.current;
    const touch = [];
    for (const n of names || []) {
      const label = String(n || "").trim();
      if (!label) continue;
      const r = addBlankRow(map, itemId);
      const c = commitName(changeRow(r.map, r.key, { resident_label: label }), r.key);
      map = c.map;
      const patch = Object.prototype.hasOwnProperty.call(patches || {}, label) ? patches[label] : null;
      if (patch && map[c.key] && !map[c.key].status) map = changeRow(map, c.key, patch);
      if (map[c.key] && !c.reused) touch.push(c.key);
    }
    if (map !== answersRef.current) apply(map, touch);
  }
  // "All met": every item of a section not yet answered becomes Met (person rows too). An answer she already gave is left alone.
  // The keys it filled are remembered per section, so the untick (clearSectionMet) takes back exactly those.
  const bulkMet = useRef({});
  const sectionKey = (sectionItems) => String(sectionItems?.[0]?.section || "");
  function markSectionMet(sectionItems) {
    let map = answersRef.current;
    const touch = [];
    for (const it of sectionItems || []) {
      if (it.per_resident) {
        for (const r of visibleRows(map, it.id)) {
          if (r.status || !String(r.resident_label || "").trim()) continue;
          const a = answerRow(map, r.key, { status: "met" });
          map = a.map; touch.push(a.key);
        }
      } else if (!map[it.id]?.status) {
        map = mergeAnswer(map, it.id, { status: "met" }); touch.push(it.id);
      }
    }
    if (touch.length) {
      const k = sectionKey(sectionItems);
      bulkMet.current = { ...bulkMet.current, [k]: [...new Set([...(bulkMet.current[k] || []), ...touch])] };
      apply(map, touch);
    }
  }
  // Untick "All met" / "Everything else is met" (owner ask 2026-12-29: she ticked it on the practice home and could not untick it).
  // Takes back the Met answers that button filled in this sitting; when it has no record (the screen was reopened), every Met answer
  // in the section with no note, no photo and no urgent flag. A taken-back answer is blank again and is sent once as a clear.
  function clearSectionMet(sectionItems) {
    const map0 = answersRef.current;
    const plainMet = (a) => a && a.status === "met" && !String(a.note || "").trim() && !(a.photo_paths || []).length && !a.urgent;
    const ids = new Set((sectionItems || []).map((it) => it.id));
    const remembered = (bulkMet.current[sectionKey(sectionItems)] || []).filter((k) => plainMet(map0[k]));
    const keys = remembered.length
      ? remembered
      : Object.keys(map0).filter((k) => ids.has(map0[k]?.item_id) && !map0[k]?.removed && plainMet(map0[k]));
    if (!keys.length) return;
    let map = map0;
    for (const k of keys) {
      const { maintenance_route: _r, form_issue: _f, ...rest } = map[k];
      map = { ...map, [k]: { ...rest, status: null, cleared: true } };
    }
    bulkMet.current = { ...bulkMet.current, [sectionKey(sectionItems)]: [] };
    apply(map, keys);
  }
  // ── Resident sections, grouped by person (Option B, 2026-12-18). Each still writes one person row per item. ──
  // One item for one resident (the tick sheet). The row is made when this person has none on that item yet.
  function residentAnswer(itemId, name, patch) {
    const e = ensurePersonRow(answersRef.current, itemId, name);
    const a = answerRow(e.map, e.key, patch);
    apply(a.map, [a.key], a.droppedKey ? [a.droppedKey] : []);
  }
  // The same patch on every one of this resident's rows in the section (the one note box and the one photo button).
  function residentAll(itemIds, name, patch) {
    let map = answersRef.current;
    const touch = [];
    for (const id of itemIds || []) {
      const e = ensurePersonRow(map, id, name);
      const a = answerRow(e.map, e.key, patch);
      map = a.map; touch.push(a.key);
    }
    if (touch.length) apply(map, touch);
  }
  // "Everything else is met" (status met) or "Not here today" (status na): every item this resident has no answer for yet.
  function residentFillRest(itemIds, name, status) {
    let map = answersRef.current;
    const touch = [];
    for (const id of itemIds || []) {
      if (findPersonRow(map, id, name)?.status) continue;
      const e = ensurePersonRow(map, id, name);
      const a = answerRow(e.map, e.key, { status, urgent: false, ...(status === "met" ? { maintenance_route: null } : {}) });
      map = a.map; touch.push(a.key);
    }
    if (touch.length) apply(map, touch);
  }
  // Untick a ticked item: unticked means nothing needs work, so it becomes Met (never blank: a blank row is not sent, and the
  // server would keep the old problem answer).
  function residentClear(itemId, name) { residentAnswer(itemId, name, { status: "met", urgent: false, maintenance_route: null, form_issue: null }); }
  // Whole-home items in the same sections: every one not yet answered becomes Met.
  function fillItemsMet(sectionItems) {
    let map = answersRef.current;
    const touch = [];
    for (const it of sectionItems || []) {
      if (it.per_resident || map[it.id]?.status) continue;
      map = mergeAnswer(map, it.id, { status: "met" }); touch.push(it.id);
    }
    if (touch.length) apply(map, touch);
  }
  // Forget every answer and everything queued (WalkthroughForm uses it when the server says the walkthrough was cancelled).
  function reset() {
    if (timer.current) clearTimeout(timer.current);
    dirty.current = {}; answersRef.current = {}; setAnswers({}); setRowNote(""); setSaveState("");
  }
  // The server's saved answers for this walkthrough, under the ones on this phone (this phone wins). Not queued: they are already saved.
  function loadServerAnswers(serverArr) {
    const next = withServerAnswers(serverArr, answersRef.current);
    answersRef.current = next; setAnswers(next);
    writeDraft(next);
  }
  function discardDraft() { if (!callerOwnsDraft && draftOn.current) clearDraft(storage(), clientKey); }
  useEffect(() => () => timer.current && clearTimeout(timer.current), []);

  return { answers, saveState, rowNote, flush, change, addRow, changeName, commitRowName, commitPendingNames, changeRowAnswer, removeRowAt, seedRows, markSectionMet, clearSectionMet, discardDraft, reset, loadServerAnswers, residentAnswer, residentAll, residentFillRest, residentClear, fillItemsMet };
}

export default useWalkthroughAnswers;
