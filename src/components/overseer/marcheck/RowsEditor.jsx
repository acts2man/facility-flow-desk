import React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Plus, Trash2 } from "lucide-react";
import { DAYS_ERROR, MEDICATION_MAX, ROW_MAX, ROW_NOTE_MAX, parseDays, rowComplete } from "./marCheckLogic";

/**
 * The resident-and-medication rows under a question. One row = one resident + one medication + a short note
 * (and, for the days question only, the number of days left). Each row becomes its own task when the check is submitted.
 * Props: kind 'choice' | 'days', rows, residents [{id,name}], disabled, onAdd, onChange(key, patch), onRemove(key).
 */
export default function RowsEditor({ kind = "choice", questionNumber, rows = [], residents = [], disabled = false, onAdd, onChange, onRemove }) {
  const days = kind === "days";
  return (
    <div className="space-y-2" data-testid={`rows-${questionNumber}`}>
      {rows.map((r, idx) => {
        const incomplete = !rowComplete(r, kind);
        const daysBad = days && String(r.days ?? "").trim() !== "" && parseDays(r.days) === null;
        const label = `question ${questionNumber}, row ${idx + 1}`;
        return (
          <div key={r.key} className="space-y-2 rounded-md border bg-muted/30 p-2" data-testid="mar-row">
            <select
              value={r.resident_id || ""}
              disabled={disabled}
              aria-label={`Resident, ${label}`}
              className="h-11 w-full rounded-md border border-input bg-background px-2 text-sm"
              onChange={(e) => onChange(r.key, { resident_id: e.target.value })}
            >
              <option value="">Choose a resident</option>
              {residents.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              {r.resident_id && !residents.some((x) => x.id === r.resident_id)
                ? <option value={r.resident_id}>{r.resident_name || "Resident no longer in this home"}</option> : null}
            </select>
            <Input
              type="text"
              value={r.medication_name || ""}
              disabled={disabled}
              maxLength={MEDICATION_MAX}
              placeholder="Medication"
              aria-label={`Medication, ${label}`}
              className="h-11 text-base"
              onChange={(e) => onChange(r.key, { medication_name: e.target.value })}
            />
            {days && (
              <div className="space-y-1">
                <Input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={r.days ?? ""}
                  disabled={disabled}
                  placeholder="Days of supply left"
                  aria-label={`Days of supply left, ${label}`}
                  aria-invalid={daysBad || undefined}
                  className="h-11 text-base"
                  onChange={(e) => onChange(r.key, { days: e.target.value })}
                />
                {daysBad && <p role="alert" className="text-xs text-red-700">{DAYS_ERROR}</p>}
              </div>
            )}
            <Input
              type="text"
              value={r.note || ""}
              disabled={disabled}
              maxLength={ROW_NOTE_MAX}
              placeholder="Short note (optional)"
              aria-label={`Note, ${label}`}
              className="h-11 text-base"
              onChange={(e) => onChange(r.key, { note: e.target.value })}
            />
            <div className="flex items-center justify-between gap-2">
              {incomplete && !daysBad
                ? <p className="text-xs text-amber-800" data-testid="row-incomplete">{days ? "Choose a resident, type a medication and the days left." : "Choose a resident and type a medication."}</p>
                : <span />}
              {!disabled && (
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${label}`} onClick={() => onRemove(r.key)}>
                  <Trash2 className="mr-1 h-4 w-4" /> Remove
                </Button>
              )}
            </div>
          </div>
        );
      })}
      {!disabled && rows.length < ROW_MAX && (
        <Button type="button" variant="outline" className="h-11 w-full" onClick={onAdd}>
          <Plus className="mr-1 h-4 w-4" /> Add a resident and medication
        </Button>
      )}
    </div>
  );
}
