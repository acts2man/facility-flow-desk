import React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Plus, Trash2, ArrowUp } from "lucide-react";
import {
  STATUS_ORDER, STATUS_LABELS, NOTE_MAX, MEDICATION_MAX, ROW_NOTE_MAX, DAYS_CODE, DAYS_MET_AT, DAYS_URGENT_MAX, NOTICE_MAX, NOTICE_TEXT, capitalizeFirst, medProblem, noticeProblem, problemCount, canMoveNotice,
} from "./marCheckLogic";

/** The DOM id of one typed row, so the bottom of the page can jump straight to it. */
export const rowDomId = (residentId, rowKey) => `mar-row-${residentId}-${rowKey}`;

const STATUS_STYLE = {
  met: "bg-green-600 hover:bg-green-700 text-white",
  needs_attention: "bg-amber-500 hover:bg-amber-600 text-white",
  not_met: "bg-red-600 hover:bg-red-700 text-white",
};

/**
 * One card per resident of the home (the CRM roster). Yes / Needs attention / No; for the last two, tick which checks are the problem.
 * The days-of-supply check is typed per medication. Each tick or medication row becomes its own task when the check is submitted.
 * Props: residents (screen state), items (the 11 checks), disabled, and the change callbacks.
 */
export default function ResidentList({ residents, items, disabled, onStatus, onNote, onTick, onAddMed, onMed, onRemoveMed, onAddNotice, onNotice, onRemoveNotice, onMoveNotice }) {
  const ticks = items.filter((i) => i.code !== DAYS_CODE);
  const daysItem = items.find((i) => i.code === DAYS_CODE);
  return (
    <ul className="space-y-3" data-testid="resident-list">
      {residents.map((r) => {
        const flagged = r.status === "needs_attention" || r.status === "not_met";
        return (
          <li key={r.resident_id} data-resident-id={r.resident_id} data-on-hold={r.on_hold ? "true" : undefined} className={`space-y-3 rounded-lg border p-3 ${r.left ? "opacity-60" : ""} ${r.on_hold ? "bg-muted/40 text-muted-foreground" : ""}`}>
            <p className="text-sm font-medium">{r.resident_name}{r.left ? " (left this home)" : ""}{r.on_hold ? " (on hospital hold)" : ""}</p>
            <div className="grid grid-cols-3 gap-2">
              {STATUS_ORDER.map((s) => (
                <Button key={s} type="button" disabled={disabled || r.left} aria-pressed={r.status === s} onClick={() => onStatus(r.resident_id, s)}
                  className={`h-12 text-sm ${r.status === s ? STATUS_STYLE[s] : "bg-muted text-foreground hover:bg-muted/70"}`}>
                  {STATUS_LABELS[s]}
                </Button>
              ))}
            </div>
            {r.on_hold && !r.status && !disabled && <p className="text-xs" data-testid="hold-default">On hospital hold. Counts as Yes unless you change it.</p>}
            {flagged && !r.left && (
              <div className="space-y-2" data-testid="problems">
                <p className="text-xs text-muted-foreground">Tick what is wrong. Each problem makes its own task for today.</p>
                {ticks.map((i) => (r.na_codes || []).includes(i.code) ? (
                  <p key={i.code} className="text-sm text-muted-foreground" data-na-code={i.code}>{capitalizeFirst(i.question_text)}: Not applicable on hospital hold</p>
                ) : (
                  <label key={i.code} className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1 h-5 w-5" disabled={disabled} checked={!!r.ticks[i.code]} data-check-code={i.code}
                      aria-label={`${capitalizeFirst(i.question_text)}, ${r.resident_name}`} onChange={() => onTick(r.resident_id, i.code)} />
                    <span>{capitalizeFirst(i.question_text)}</span>
                  </label>
                ))}
                {daysItem && (
                  <div className="space-y-2" data-testid="days-block">
                    <p className="text-sm">{capitalizeFirst(daysItem.question_text)}</p>
                    <p className="text-xs text-muted-foreground">
                      Type each medication with {DAYS_MET_AT - 1} days or fewer left. {DAYS_URGENT_MAX} days or fewer is urgent and leadership is alerted.
                    </p>
                    {r.meds.map((m, idx) => {
                      const bad = medProblem(m);
                      return (
                        <div key={m.key} id={rowDomId(r.resident_id, m.key)} data-row-key={m.key} className="space-y-2 rounded-md border bg-muted/30 p-2" data-testid="mar-med">
                          <Input type="text" value={m.medication_name} disabled={disabled} maxLength={MEDICATION_MAX} placeholder="Medication"
                            aria-label={`Medication ${idx + 1}, ${r.resident_name}`} className="h-11 text-base"
                            onChange={(e) => onMed(r.resident_id, m.key, { medication_name: e.target.value })} />
                          <Input type="text" inputMode="numeric" pattern="[0-9]*" value={m.days} disabled={disabled} placeholder="Days of supply left"
                            aria-label={`Days of supply left ${idx + 1}, ${r.resident_name}`} className="h-11 text-base"
                            onChange={(e) => onMed(r.resident_id, m.key, { days: e.target.value })} />
                          {bad && <p role="alert" className="text-xs text-red-700" data-testid="med-error">{bad}</p>}
                          <Input type="text" value={m.note} disabled={disabled} maxLength={ROW_NOTE_MAX} placeholder="Note (optional)"
                            aria-label={`Note ${idx + 1}, ${r.resident_name}`} className="h-11 text-base"
                            onChange={(e) => onMed(r.resident_id, m.key, { note: e.target.value })} />
                          <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onRemoveMed(r.resident_id, m.key)}>
                            <Trash2 className="mr-1 h-4 w-4" /> Remove
                          </Button>
                        </div>
                      );
                    })}
                    <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onAddMed(r.resident_id)}>
                      <Plus className="mr-1 h-4 w-4" /> Add a medication
                    </Button>
                  </div>
                )}
            {problemCount(r) === 0 && !disabled && <p className="text-xs text-amber-800" data-testid="problem-needed">Tick at least one problem.</p>}
              </div>
            )}
            {!r.left && (
              <div className="space-y-2" data-testid="notices">
                {(r.notices || []).map((n, idx) => {
                  const bad = noticeProblem(n);
                  return (
                    <div key={n.key} id={rowDomId(r.resident_id, n.key)} data-row-key={n.key} className="space-y-2 rounded-md border border-sky-200 bg-sky-50 p-2 text-foreground" data-testid="mar-notice">
                      <p className="text-xs text-sky-900" data-testid="notice-text">{NOTICE_TEXT}</p>
                      <Input type="text" value={n.medication_name} disabled={disabled} maxLength={MEDICATION_MAX} placeholder="Medication"
                        aria-label={`Notice medication ${idx + 1}, ${r.resident_name}`} className="h-11 text-base"
                        onChange={(e) => onNotice(r.resident_id, n.key, { medication_name: e.target.value })} />
                      <Input type="text" inputMode="numeric" pattern="[0-9]*" value={n.days} disabled={disabled} placeholder={`Days of supply left (${DAYS_MET_AT} to ${NOTICE_MAX})`}
                        aria-label={`Notice days ${idx + 1}, ${r.resident_name}`} className="h-11 text-base"
                        onChange={(e) => onNotice(r.resident_id, n.key, { days: e.target.value })} />
                      {bad && <p role="alert" className="text-xs text-red-700" data-testid="notice-error">{bad}</p>}
                      {canMoveNotice(r, n) && (
                        <Button type="button" variant="outline" size="sm" disabled={disabled} data-testid="move-to-problems"
                          aria-label={`Move to problems, ${n.medication_name || `running low row ${idx + 1}`}, ${r.resident_name}`}
                          onClick={() => onMoveNotice(r.resident_id, n.key)}>
                          <ArrowUp className="mr-1 h-4 w-4" /> Move to problems
                        </Button>
                      )}
                      <label className="flex items-center gap-2 text-sm">
                        <input type="checkbox" className="h-5 w-5" disabled={disabled} checked={!!n.order_now} aria-label={`Order it now ${idx + 1}, ${r.resident_name}`}
                          onChange={(e) => onNotice(r.resident_id, n.key, { order_now: e.target.checked })} />
                        <span>Order it now (a task is due Thursday)</span>
                      </label>
                      <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onRemoveNotice(r.resident_id, n.key)}>
                        <Trash2 className="mr-1 h-4 w-4" /> Remove
                      </Button>
                    </div>
                  );
                })}
                <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onAddNotice(r.resident_id)}>
                  <Plus className="mr-1 h-4 w-4" /> Add a medication running low soon
                </Button>
              </div>
            )}
            <Textarea value={r.note} disabled={disabled || r.left} maxLength={NOTE_MAX} rows={2} placeholder="Note (optional)"
              aria-label={`Note for ${r.resident_name}`} onChange={(e) => onNote(r.resident_id, e.target.value)} />
          </li>
        );
      })}
    </ul>
  );
}
