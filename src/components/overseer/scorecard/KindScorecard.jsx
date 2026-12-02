import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Loader2 } from "lucide-react";
import {
  scorecardItemsList, scorecardStart, scorecardSave, scorecardSubmit, newScorecardClientKey,
} from "@/lib/overseerScorecardApi";
import {
  NOTES_MAX, NOT_AVAILABLE, NO_WALKTHROUGH_NOTICE, initialAnswers, mergeAnswer, answersToArray, mergeWarnings, blockersByItem,
  basisLabel, getClientKey, saveDraft, loadDraft, clearDraft,
} from "@/lib/overseerScorecardView";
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
  const latest = useRef({});
  const timer = useRef(null);
  const submitting = useRef(false);
  latest.current = answers;

  useEffect(() => {
    let live = true;
    (async () => {
      const [li, st] = await Promise.all([
        scorecardItemsList(kind),
        scorecardStart(isPractice ? null : facilityId, kind, weekStart, clientKey),
      ]);
      if (!live) return;
      if (!li?.ok) { setItems([]); setError(li?.error || NOT_AVAILABLE); return; }
      const list = [...(li.items || [])].sort((a, b) => a.sort - b.sort);
      setItems(list);
      if (!st?.ok) { setError(st?.error || NOT_AVAILABLE); return; }
      const rows = Object.fromEntries((st.prefill || []).map((p) => [p.item_code, p]));
      setPrefill(rows);
      setNoWalkthrough(!!st.no_walkthrough);
      setCard(st.scorecard);
      const draft = loadDraft(storage(), scope, kind, weekStart);
      setAnswers({ ...initialAnswers(list), ...(draft?.answers || {}) });
      setNotes(draft?.notes || "");
      if (st.scorecard?.status === "submitted") {
        const r = await scorecardSubmit(st.scorecard.id);
        if (live && r?.ok) setResult(r);
      }
    })();
    return () => { live = false; };
  }, [kind, facilityId, isPractice, weekStart, clientKey, scope]);

  useEffect(() => () => timer.current && clearTimeout(timer.current), []);

  const flush = useCallback(async (id) => {
    const codes = [...dirty.current];
    if (!id || !codes.length) return true;
    setSaveState("Saving...");
    const r = await scorecardSave(id, answersToArray(items, latest.current, codes));
    if (r?.ok) {
      codes.forEach((c) => dirty.current.delete(c));
      setWarnings((w) => mergeWarnings(w, codes, r.warnings));
      setSaveState("Saved");
      return true;
    }
    setSaveState("Saved on this phone. Will retry.");
    return false;
  }, [items]);

  function change(code, patch) {
    setAnswers((prev) => {
      const next = mergeAnswer(prev, code, patch);
      saveDraft(storage(), scope, kind, weekStart, { answers: next, notes });
      return next;
    });
    dirty.current.add(code);
    if (timer.current) clearTimeout(timer.current);
    const id = card?.id;
    timer.current = setTimeout(() => flush(id), SAVE_DELAY_MS);
  }

  function changeNotes(text) {
    setNotes(text);
    saveDraft(storage(), scope, kind, weekStart, { answers: latest.current, notes: text });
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

  const basis = basisLabel(rules, Object.values(prefill).find((p) => p.basis)?.basis);
  return (
    <div className="space-y-3" data-testid={`kind-${kind}`}>
      {noWalkthrough && <p data-testid="no-walkthrough" className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">{NO_WALKTHROUGH_NOTICE}</p>}
      {basis && <p data-testid="basis-label" className="text-sm text-muted-foreground">{basis}</p>}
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
        <label className="text-sm font-medium" htmlFor={`notes-${kind}`}>Notes</label>
        <Textarea id={`notes-${kind}`} data-testid={`notes-${kind}`} rows={3} maxLength={NOTES_MAX} value={notes} onChange={(e) => changeNotes(e.target.value)} />
      </div>
      <p className="text-xs text-muted-foreground">{saveState}</p>
      {error && <p role="alert" data-testid="submit-error" className="text-sm text-red-600">{error}</p>}
      <Button onClick={submit} disabled={busy} data-testid={`submit-${kind}`}>{busy ? "Sending..." : "Submit"}</Button>
    </div>
  );
}
