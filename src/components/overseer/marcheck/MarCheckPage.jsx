import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Loader2, CheckCircle2 } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import PracticeBanner from "../PracticeBanner";
import ResidentList from "./ResidentList";
import { marCheckItemsList, marCheckStart, marCheckSave, marCheckSubmit } from "@/lib/overseerMarCheckApi";
import {
  NOT_AVAILABLE, mondayOf, formatDay, newClientKey, residentsFromServer, residentsToArray, setStatus, setNote, toggleTick,
  unansweredNames, addMed, updateMed, removeMed, addNotice, updateNotice, removeNotice, canSubmit, counts, submitSummary, missingResidents, missingIssues, hasIncompleteMed,
} from "./marCheckLogic";

/**
 * The weekly MAR check: five questions; every Needs attention or No answer names the resident and medication. Paper is still the MAR record.
 * Props (contract M3): facilityId (string|null), isPractice. S10 decides when this page is shown; this component never checks that.
 */
export default function MarCheckPage({ facilityId = null, isPractice = false }) {
  const [clientKey] = useState(() => newClientKey());
  const weekStart = useMemo(() => mondayOf(todayLA()), []);
  const [items, setItems] = useState(null);
  const [check, setCheck] = useState(null);
  const [residents, setResidents] = useState([]);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState("");
  const [result, setResult] = useState(null);
  const submitting = useRef(false);
  const practice = isPractice || !facilityId;

  useEffect(() => {
    let live = true;
    (async () => {
      const list = await marCheckItemsList();
      if (!live) return;
      if (!list?.ok) { setItems([]); setLoadError(list?.error || NOT_AVAILABLE); return; }
      setItems(list.items || []);
      const started = await marCheckStart(practice ? null : facilityId, weekStart, clientKey);
      if (!live) return;
      if (!started?.ok) { setLoadError(started?.error || NOT_AVAILABLE); return; }
      setCheck(started.mar_check);
      setResidents(residentsFromServer(started.residents));
    })();
    return () => { live = false; };
  }, [facilityId, practice, weekStart, clientKey]);

  const submitted = check?.status === "submitted" || result?.ok === true;
  const c = useMemo(() => counts(residents), [residents]);
  const edit = useCallback((fn) => (...args) => { setError(""); setSaveState(""); setResidents((prev) => fn(prev, ...args)); }, []);

  async function save() {
    if (!check?.id) return false;
    const payload = residentsToArray(residents, items);
    if (!payload.length) return true;
    setSaveState("Saving...");
    const r = await marCheckSave(check.id, payload);
    if (r?.ok) { setSaveState("Saved"); return true; }
    setSaveState(""); setError(r?.error || NOT_AVAILABLE);
    return false;
  }
  async function onSave() { setBusy(true); setError(""); await save(); setBusy(false); }
  async function onSubmit() {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError("");
    try {
      if (!(await save())) return;
      const r = await marCheckSubmit(check.id);
      if (r?.ok) { setResult(r); return; }
      setError(r?.error || NOT_AVAILABLE);
    } finally { submitting.current = false; setBusy(false); }
  }

  if (items === null) return <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;
  if (loadError) return <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">{loadError}</div>;
  if (!check) return null;

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4" data-testid="mar-check-page">
      {practice && <PracticeBanner />}
      <div>
        <h2 className="text-lg font-semibold">MAR check</h2>
        <p className="text-sm text-muted-foreground">Week of {formatDay(check.week_start)}. Paper is still the MAR record. This check is about what is on the shelf.</p>
      </div>
      {submitted ? (
        <div role="status" className="flex items-start gap-2 rounded-md border border-green-300 bg-green-50 p-4 text-sm text-green-900" data-testid="mar-check-done">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{result ? submitSummary(result) : "This MAR check was already submitted."}</span>
        </div>
      ) : null}
      {residents.length === 0 && <p className="text-sm text-muted-foreground" data-testid="no-residents">No residents are listed for this home.</p>}
      <ResidentList residents={residents} items={items} disabled={submitted || busy}
        onStatus={edit(setStatus)} onNote={edit(setNote)} onTick={edit(toggleTick)} onAddMed={edit(addMed)}
        onMed={edit(updateMed)} onRemoveMed={edit(removeMed)}
        onAddNotice={edit(addNotice)} onNotice={edit(updateNotice)} onRemoveNotice={edit(removeNotice)} />
      {error && <div role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" data-testid="mar-check-error">{error}</div>}
      {!submitted && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{c.answered} of {c.total} residents answered{c.tasks ? `. ${c.tasks} ${c.tasks === 1 ? "task" : "tasks"} will be added to your list for today.` : "."}{c.orders ? ` ${c.orders} order ${c.orders === 1 ? "task" : "tasks"} will be due Thursday.` : ""}{practice ? " Practice makes no tasks." : ""}</p>
          {unansweredNames(residents).length > 0 && <p className="text-xs text-amber-800" data-testid="still-to-answer">Still to answer: {unansweredNames(residents).join(", ")}.</p>}
          {missingIssues(residents).length > 0 && <p className="text-xs text-amber-800" data-testid="issues-needed-note">Each resident marked Needs attention or No needs at least one problem.</p>}
          {hasIncompleteMed(residents) && <p className="text-xs text-amber-800" data-testid="rows-incomplete-note">Finish or remove the medication rows that are not complete.</p>}
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="h-12 flex-1" disabled={busy} onClick={onSave}>Save draft</Button>
            <Button type="button" className="h-12 flex-1" disabled={busy || !canSubmit(residents)} onClick={onSubmit}>Submit</Button>
          </div>
          {saveState && <p className="text-xs text-muted-foreground" role="status">{saveState}</p>}
        </div>
      )}
    </div>
  );
}
