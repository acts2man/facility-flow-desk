import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Loader2 } from "lucide-react";
import {
  scorecardItemsList, scorecardStart, scorecardSave, scorecardSubmit, scorecardGet, newScorecardClientKey,
} from "@/lib/overseerScorecardApi";
import {
  NOTES_MAX, NOT_AVAILABLE, NO_WALKTHROUGH_NOTICE, initialAnswers, mergeAnswer, answersToArray, mergeWarnings, blockersByItem,
  answersFromServer, prefillFromServer, getClientKey, saveDraft, loadDraft, clearDraft, GENERAL, NOTES_LABEL, notesArg, openingNotes,
} from "@/lib/overseerScorecardView";
import { draftIsStale, lastHandoffMs } from "@/lib/overseerPairApi";
import ScorecardItemRow from "./ScorecardItemRow";
import ScoreResult from "./ScoreResult";

const SAVE_DELAY_MS = 800;
const storage = () => { try { return window.localStorage; } catch { return null; } };

/** One scorecard (one kind). Props: kind, facilityId, isPractice, weekStart, rules. */
export default function KindScorecard({ kind, facilityId = null, isPractice = false, weekStart, rules }) {
  const scope = isPractice ? "practice" : facilityId || "none";
  const [clientKey] = useState(() => getClientKey(storage(), scope, kind, weekStart, newScorecardClientKey));
  const [items, setItems] = useState(null);
  const [card, setCard] = useState(null);
  const [prefill, setPrefill] = useState({});
  const [noWalkthrough, setNoWalkthrough] = useState(false);
  const [answers, setAnswers] = useState({});
  const [notes, setNotes] = useState("");
  const [warnings, setWarnings] = useState({});
  const [blockers, setBlockers] = useState({});
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [saveState, setSaveState] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = useRef(new Set());
  const notesDirty = useRef(false); // typed since the last good save
  const notesText = useRef("");
  const serverNotes = useRef(null); // what the server last held; null = unknown
  const latest = useRef({});
  const timer = useRef(null);
  const submitting = useRef(false);
  latest.current = answers;

  useEffect(() => {
    let live = true;
    (async () => {
      const [li, st0] = await Promise.all([
        scorecardItemsList(kind),
        scorecardStart(isPractice ? null : facilityId, kind, weekStart, clientKey),
      ]);
      if (!live) return;
      if (!li?.ok) { setItems([]); setError(li?.error || NOT_AVAILABLE); return; }
      const list = [...(li.items || [])].sort((a, b) => a.sort - b.sort);
      setItems(list);
      // A card for this home, kind and week already exists under another key (a cleared phone, a second phone):
      // the answer carries the card, so pick it up and read everything else back through scorecard_get.
      const existing = !st0?.ok && st0?.code === "already_exists" && st0?.scorecard?.id ? st0.scorecard : null;
      const st = existing ? { ok: true, scorecard: existing, prefill: null, no_walkthrough: false } : st0;
      if (!st?.ok) { setError(st?.error || NOT_AVAILABLE); return; }
      let held = null;
      let g = null;
      if (st.scorecard?.status === "draft" || existing) {
        g = await scorecardGet(st.scorecard.id); // the notes (and any saved answers) come back on reopen
        if (!live) return;
        if (g?.ok) held = String(g.scorecard?.notes ?? "");
        else if (existing) { setError(g?.error || NOT_AVAILABLE); return; }
      }
      let rows = st.prefill;
      let none = !!st.no_walkthrough;
      if (existing) {
        rows = prefillFromServer(g.answers, g.scorecard?.basis);
        none = rows.every((r) => r.computed_status == null); // basis is 'monday' even with no walkthrough, so it cannot tell
      }
      setPrefill(Object.fromEntries((rows || []).map((p) => [p.item_code, p])));
      setNoWalkthrough(none);
      setCard(st.scorecard);
      let draft = loadDraft(storage(), scope, kind, weekStart);
      // A training partner held this card after this phone last saved: the phone's older answers must not go back over theirs.
      if (draft && !isPractice && st.scorecard?.status === "draft" && draftIsStale(draft.savedAt, await lastHandoffMs(st.scorecard.id))) {
        clearDraft(storage(), scope, kind, weekStart); draft = null;
      }
      if (!live) return;
      serverNotes.current = held;
      notesDirty.current = !!draft?.notesDirty;
      const opening = openingNotes(draft, held);
      notesText.current = opening;
      setAnswers({ ...initialAnswers(list), ...answersFromServer(g?.ok ? g.answers : []), ...(draft?.answers || {}) });
      setNotes(opening);
      if (st.scorecard?.status === "submitted") {
        const r = await scorecardSubmit(st.scorecard.id);
        if (live && r?.ok) setResult(r);
      }
    })();
    return () => { live = false; };
  }, [kind, facilityId, isPractice, weekStart, clientKey, scope]);

  useEffect(() => () => timer.current && clearTimeout(timer.current), []);

  const persist = useCallback((patch = {}) => {
    saveDraft(storage(), scope, kind, weekStart, {
      answers: latest.current, notes: notesText.current, notesDirty: notesDirty.current, savedAt: Date.now(), ...patch,
    });
  }, [scope, kind, weekStart]);

  const flush = useCallback(async (id) => {
    const codes = [...dirty.current];
    const sentText = notesText.current;
    // Emptied a box over notes that were already empty: nothing to say.
    if (notesDirty.current && sentText.trim() === "" && serverNotes.current === "") { notesDirty.current = false; persist(); }
    if (!id || (!codes.length && !notesDirty.current)) return true;
    const arg = notesArg({ known: serverNotes.current !== null || notesDirty.current, text: sentText });
    setSaveState("Saving...");
    const r = await scorecardSave(id, answersToArray(items, latest.current, codes), arg);
    if (r?.ok) {
      codes.forEach((c) => dirty.current.delete(c));
      const notesRefused = arg !== undefined && (r.warnings || []).some((w) => w.item_code == null);
      if (arg !== undefined && !notesRefused) {
        serverNotes.current = arg.trim();
        if (notesText.current === sentText) { notesDirty.current = false; persist(); }
      }
      setWarnings((w) => mergeWarnings(w, [...codes, GENERAL], r.warnings));
      setSaveState("Saved");
      return true;
    }
    setSaveState("Saved on this phone. Will retry.");
    return false;
  }, [items, persist]);

  function change(code, patch) {
    setAnswers((prev) => {
      const next = mergeAnswer(prev, code, patch);
      latest.current = next;
      persist();
      return next;
    });
    dirty.current.add(code);
    if (timer.current) clearTimeout(timer.current);
    const id = card?.id;
    timer.current = setTimeout(() => flush(id), SAVE_DELAY_MS);
  }

  function changeNotes(text) {
    setNotes(text);
    notesText.current = text;
    notesDirty.current = true;
    persist();
    if (timer.current) clearTimeout(timer.current);
    const id = card?.id;
    timer.current = setTimeout(() => flush(id), SAVE_DELAY_MS);
  }

  async function submit() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true); setError(""); setBlockers({});
    try {
      if (timer.current) clearTimeout(timer.current);
      if (!(await flush(card.id))) { setError("Your answers could not be saved yet. Check your signal and try again."); return; }
      const r = await scorecardSubmit(card.id);
      if (r?.ok) { clearDraft(storage(), scope, kind, weekStart); setResult(r); return; }
      if (r?.code === "blockers") { setBlockers(blockersByItem(r.blockers)); setError("Some items need a fix before this can be submitted."); return; }
      setError(r?.error || NOT_AVAILABLE);
    } finally { submitting.current = false; setBusy(false); }
  }

  const byItem = useMemo(() => blockers, [blockers]);

  if (items === null) return <div className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;
  if (!card) return <p role="alert" className="p-4 text-sm text-muted-foreground">{error || NOT_AVAILABLE}</p>;
  if (card.status === "cancelled") return <p className="p-4 text-sm text-muted-foreground" data-testid="cancelled">This scorecard was cancelled.</p>;
  if (result) return <ScoreResult scores={result.scores} rules={rules} items={items} />;

  return (
    <div className="space-y-3" data-testid={`kind-${kind}`}>
      {noWalkthrough && <p data-testid="no-walkthrough" className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">{NO_WALKTHROUGH_NOTICE}</p>}
      {items.map((it) => (
        <ScorecardItemRow
          key={it.code}
          item={it}
          prefill={prefill[it.code]}
          answer={answers[it.code]}
          rules={rules}
          warnings={warnings[it.code] || []}
          blockerCodes={byItem[it.code] || []}
          onChange={(patch) => change(it.code, patch)}
          disabled={busy}
        />
      ))}
      <div className="space-y-1">
        <label className="text-sm font-medium" htmlFor={`notes-${kind}`}>{NOTES_LABEL}</label>
        <Textarea id={`notes-${kind}`} data-testid={`notes-${kind}`} rows={3} maxLength={NOTES_MAX} value={notes} onChange={(e) => changeNotes(e.target.value)} />
        {(warnings[GENERAL] || []).map((w, i) => <p key={i} data-testid={`notes-warning-${kind}`} className="text-xs text-amber-700">{w.message}</p>)}
      </div>
      <p className="text-xs text-muted-foreground">{saveState}</p>
      {error && <p role="alert" data-testid="submit-error" className="text-sm text-red-600">{error}</p>}
      <Button onClick={submit} disabled={busy} data-testid={`submit-${kind}`}>{busy ? "Sending..." : "Submit"}</Button>
    </div>
  );
}
