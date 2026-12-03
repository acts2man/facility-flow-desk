import React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Lightbulb, Lock, Plus, X } from "lucide-react";
import PhotoCapture from "./PhotoCapture";
import {
  STATUS_ORDER, STATUS_LABELS, showsHint, itemBlocker, rowBlocker, LABEL_MAX,
  PERSON_NAME_WARNING, EMPTY_PERSON_ITEM, NAME_LOCKED_HINT,
} from "@/lib/overseerWalkthroughLogic";

const STATUS_STYLE = {
  met: "bg-green-600 hover:bg-green-700 text-white",
  needs_attention: "bg-amber-500 hover:bg-amber-600 text-white",
  not_met: "bg-red-600 hover:bg-red-700 text-white",
  na: "bg-slate-500 hover:bg-slate-600 text-white",
};

/**
 * The answer itself: the four status buttons, the hint, a note, photos and "Unsafe right now?".
 * Used once for an ordinary item and once per person for a person item.
 * Props: item, answer, walkthroughId, onChange(patch), disabled, blocker (text or null).
 */
export function AnswerFields({ item, answer = {}, walkthroughId, onChange, disabled = false, blocker = null }) {
  const status = answer.status;
  const photos = answer.photo_paths || [];
  const urgentOn = answer.urgent ?? false;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {STATUS_ORDER.map((s) => (
          <Button
            key={s}
            type="button"
            disabled={disabled}
            aria-pressed={status === s}
            onClick={() => onChange({ status: s })}
            className={`h-12 text-sm ${status === s ? STATUS_STYLE[s] : "bg-muted text-foreground hover:bg-muted/70"}`}
          >
            {STATUS_LABELS[s]}
          </Button>
        ))}
      </div>

      {showsHint(status) && (item.looks_like || item.check_text || item.then_text) && (
        <div className="rounded-md border border-yellow-300 bg-yellow-50 p-3 text-sm space-y-1">
          <div className="flex items-center gap-1 font-semibold text-yellow-900"><Lightbulb className="h-4 w-4" /> Hint</div>
          {item.looks_like && <p><span className="font-semibold">Looks like:</span> {item.looks_like}</p>}
          {item.check_text && <p><span className="font-semibold">Check:</span> {item.check_text}</p>}
          {item.then_text && <p><span className="font-semibold">Then:</span> {item.then_text}</p>}
        </div>
      )}

      <Textarea
        value={answer.note || ""}
        disabled={disabled}
        rows={2}
        placeholder="Note (optional)"
        onChange={(e) => onChange({ note: e.target.value })}
      />

      <PhotoCapture
        walkthroughId={walkthroughId}
        paths={photos}
        disabled={disabled}
        onChange={(p) => onChange({ photo_paths: p })}
        label={item.photo_requirement === "required" ? "Take photo (required)" : "Take photo"}
      />
      {blocker && <p role="alert" className="text-xs font-medium text-red-600">{blocker}</p>}

      <label className={`flex items-center gap-2 text-sm rounded px-2 py-1 ${item.ask_urgent ? "bg-red-50 border border-red-200" : ""}`}>
        <input
          type="checkbox"
          checked={!!urgentOn}
          disabled={disabled}
          onChange={(e) => onChange({ urgent: e.target.checked })}
        />
        Unsafe right now?
      </label>
    </div>
  );
}

/**
 * One row per person, with "+ add another". It knows nothing about walkthrough items, so the later "Other" write-in can use it as it is.
 * Props:
 *   rows            the rows to list: [{ key, resident_label, saved, ... }] (removed rows are not passed in)
 *   renderFields    (row) => node, the answer body shown under each name
 *   onChangeName    (key, text)   typing in a name box
 *   onCommitName    (key)         leaving the name box or pressing Enter
 *   onAdd           ()            "+ add another"
 *   onRemove        (key)
 *   addLabel, namePlaceholder, emptyText, warning   wording (defaults are the person wording)
 */
export function PersonRows({
  rows = [], renderFields, onChangeName, onCommitName, onAdd, onRemove, disabled = false,
  addLabel = "Add another person", namePlaceholder = "First name or room", emptyText = EMPTY_PERSON_ITEM, warning = PERSON_NAME_WARNING,
}) {
  return (
    <div className="space-y-3">
      {warning && <p className="text-xs text-amber-700">{warning}</p>}
      {rows.length === 0 && <p data-testid="person-rows-empty" className="text-sm text-muted-foreground">{emptyText}</p>}
      {rows.map((row, i) => (
        <div key={row.key} className="rounded-md border bg-muted/20 p-3 space-y-3" data-row-key={row.key}>
          <div className="flex items-start gap-2">
            <div className="flex-1 space-y-1">
              <Input
                value={row.resident_label || ""}
                disabled={disabled || !!row.saved}
                readOnly={!!row.saved}
                maxLength={LABEL_MAX}
                placeholder={namePlaceholder}
                aria-label={`${namePlaceholder} (person ${i + 1})`}
                onChange={(e) => onChangeName(row.key, e.target.value)}
                onBlur={() => onCommitName(row.key)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onCommitName(row.key); } }}
              />
              {row.saved && <p className="flex items-center gap-1 text-xs text-muted-foreground"><Lock className="h-3 w-3" /> {NAME_LOCKED_HINT}</p>}
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              aria-label={`Remove ${row.resident_label || `person ${i + 1}`}`}
              onClick={() => onRemove(row.key)}
              className="h-10"
            >
              <X className="h-4 w-4" /> Remove
            </Button>
          </div>
          {renderFields(row)}
        </div>
      ))}
      <Button type="button" variant="outline" disabled={disabled} onClick={onAdd} className="h-11">
        <Plus className="h-4 w-4 mr-1" /> {addLabel}
      </Button>
    </div>
  );
}

/**
 * One checklist item.
 * An ordinary item: item, answer, onChange(patch).
 * A person item (item.per_resident): rows (the visible rows), onChangeRow(key, patch), onChangeName(key, text), onCommitName(key),
 *   onAddRow(), onRemoveRow(key).
 * Both: walkthroughId, disabled.
 */
export default function WalkthroughItemRow({
  item, answer = {}, rows, walkthroughId, onChange, onChangeRow, onChangeName, onCommitName, onAddRow, onRemoveRow, disabled = false,
}) {
  if (item.per_resident) {
    const list = rows || [];
    return (
      <div className="rounded-lg border p-3 space-y-3" data-item-id={item.id}>
        <p className="font-medium text-sm">{item.label}</p>
        <PersonRows
          rows={list}
          disabled={disabled}
          onAdd={onAddRow}
          onRemove={onRemoveRow}
          onChangeName={onChangeName}
          onCommitName={onCommitName}
          renderFields={(row) => (
            <AnswerFields
              item={item}
              answer={row}
              walkthroughId={walkthroughId}
              disabled={disabled}
              onChange={(patch) => onChangeRow(row.key, patch)}
              blocker={rowBlocker(item, row, list)}
            />
          )}
        />
      </div>
    );
  }
  return (
    <div className="rounded-lg border p-3 space-y-3" data-item-id={item.id}>
      <p className="font-medium text-sm">{item.label}</p>
      <AnswerFields item={item} answer={answer} walkthroughId={walkthroughId} disabled={disabled} onChange={onChange} blocker={itemBlocker(item, answer)} />
    </div>
  );
}
