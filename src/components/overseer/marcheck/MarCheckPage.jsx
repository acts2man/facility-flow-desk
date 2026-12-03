import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Loader2, CheckCircle2 } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import PracticeBanner from "../PracticeBanner";
import { marCheckItemsList, marCheckStart, marCheckSave, marCheckSubmit } from "@/lib/overseerMarCheckApi";
import {
  STATUS_ORDER, STATUS_LABELS, NOTE_MAX, NOT_AVAILABLE, capitalizeFirst, mondayOf, formatDay, newClientKey,
  mergeAnswer, answersFromServer, answersToArray, canSubmit, counts, submitSummary, statusFromDays, DAYS_ERROR,
} from "./marCheckLogic";

const STATUS_STYLE = {
  met: "bg-green-600 hover:bg-green-700 text-white",
  needs_attention: "bg-amber-500 hover:bg-amber-600 text-white",
  not_met: "bg-red-600 hover:bg-red-700 text-white",
};

/**
 * The weekly MAR check: five questions, three answers, a note. Paper is still the MAR record.
 * Props (contract M3): facilityId (string|null), isPractice. S10 decides when this page is shown; this component never checks that.
 */
export default function MarCheckPage({ facilityId = null, isPractice = false }) {
  const [clientKey] = useState(() => newClientKey());
  const weekStart = useMemo(() => mondayOf(todayLA()), []);
  const [items, setItems] = useState(null);
  const [check, setCheck] = useState(null);
  const [answers, setAnswers] = useState({});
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
      setAnswers(answersFromServer(started.answers));
    })();
    return () => { live = false; };
  }, [facilityId, practice, weekStart, clientKey]);

  const submitted = check?.status === "submitted" || result?.ok === true;
  const c = useMemo(() => counts(items, answers), [items, answers]);

  const changeDays = useCallback((code, raw) => {
    setError(""); setSaveState("");
    const s = statusFromDays(raw);
    // the status follows the number; an invalid or blank number leaves the question unanswered
    setAnswers((prev) => mergeAnswer(prev, code, { days: raw, status: s ? s.status : undefined }));
  }, []);

  const change = useCallback((code, patch) => {
    setError(""); setSaveState("");
    setAnswers((prev) => mergeAnswer(prev, code, patch));
  }, []);

  async function save() {
    if (!check?.id) return false;
    const payload = answersToArray(answers);
    if (!payload.length) return true;
    setSaveState("Saving...");
    const r = await marCheckSave(check.id, payload);
    if (r?.ok) { setSaveState("Saved"); return true; }
    setSaveState(""); setError(r?.error || NOT_AVAILABLE);
    return false;
  }

  async function onSave() {
    setBusy(true); setError("");
    await save();
    setBusy(false);
  }

  async function onSubmit() {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError("");
    try {
      if (!(await save())) return;
      const r = await marCheckSubmit(check.id);
      if (r?.ok) { setResult(r); return; }
      setError(r?.error || NOT_AVAILABLE);
    } finally {
      submitting.current = false; setBusy(false);
    }
  }

  if (items === null) {
    return <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;
  }
  if (loadError) {
    return <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">{loadError}</div>;
  }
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

      <ol className="space-y-3">
        {items.map((item, i) => {
          const a = answers[item.code] || {};
          return (
            <li key={item.code} className="space-y-3 rounded-lg border p-3" data-item-code={item.code}>
              <p className="text-sm font-medium">{i + 1}. {capitalizeFirst(item.question_text)}</p>
              {item.answer_kind === "days" ? (
                <div className="space-y-1">
                  <Input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={a.days ?? ""}
                    disabled={submitted || busy}
                    placeholder="Number of days"
                    aria-label="Fewest days of supply left, as a whole number"
                    aria-invalid={a.days ? !statusFromDays(a.days) : undefined}
                    className="h-12 text-base"
                    onChange={(e) => changeDays(item.code, e.target.value)}
                  />
                  {a.days && !statusFromDays(a.days) ? (
                    <p role="alert" className="text-xs text-red-700">{DAYS_ERROR}</p>
                  ) : a.days ? (
                    <p className="text-xs text-muted-foreground" data-testid="days-result">
                      {statusFromDays(a.days).urgent
                        ? "No. Urgent: a task is added for today and leadership is alerted."
                        : statusFromDays(a.days).status === "needs_attention"
                          ? "Needs attention. A task is added for today."
                          : "Yes."}
                    </p>
                  ) : null}
                </div>
              ) : (
              <div className="grid grid-cols-3 gap-2">
                {STATUS_ORDER.map((s) => (
                  <Button
                    key={s}
                    type="button"
                    disabled={submitted || busy}
                    aria-pressed={a.status === s}
                    onClick={() => change(item.code, { status: s })}
                    className={`h-12 text-sm ${a.status === s ? STATUS_STYLE[s] : "bg-muted text-foreground hover:bg-muted/70"}`}
                  >
                    {STATUS_LABELS[s]}
                  </Button>
                ))}
              </div>
              )}
              <Textarea
                value={a.note || ""}
                disabled={submitted || busy}
                maxLength={NOTE_MAX}
                rows={2}
                placeholder="Note (optional)"
                aria-label={`Note for question ${i + 1}`}
                onChange={(e) => change(item.code, { note: e.target.value })}
              />
            </li>
          );
        })}
      </ol>

      {error && <div role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" data-testid="mar-check-error">{error}</div>}

      {!submitted && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{c.answered} of {c.total} answered{c.flagged ? `. ${c.flagged} will become a task on your list.` : "."}{practice ? " Practice makes no tasks." : ""}</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="h-12 flex-1" disabled={busy} onClick={onSave}>Save draft</Button>
            <Button type="button" className="h-12 flex-1" disabled={busy || !canSubmit(items, answers)} onClick={onSubmit}>Submit</Button>
          </div>
          {saveState && <p className="text-xs text-muted-foreground" role="status">{saveState}</p>}
        </div>
      )}
    </div>
  );
}
