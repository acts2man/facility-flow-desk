import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Lightbulb } from "lucide-react";
import PhotoCapture from "./PhotoCapture";
import MaintenanceRoutePicker from "./MaintenanceRoutePicker";
import PersonRows from "./PersonRows";
import PurchaseApprovalButton from "./PurchaseApprovalButton";
import { STATUS_ORDER, STATUS_LABELS, showsHint, showsRouteChoice, pickedRoute, statusPatch } from "@/lib/overseerWalkthroughLogic";
import { itemBlocker, rowBlocker, photoButtonLabel, rowWording } from "@/lib/walkthroughAnswers";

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
export function AnswerFields({ item, answer = {}, walkthroughId, onChange, disabled = false, blocker = null, person = null }) {
  const status = answer.status;
  const photos = answer.photo_paths || [];
  const urgentOn = answer.urgent ?? false;
  const hasHint = !!(item.looks_like || item.check_text || item.then_text);
  const [hintOpen, setHintOpen] = useState(false);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {STATUS_ORDER.map((s) => (
          <Button
            key={s}
            type="button"
            disabled={disabled}
            aria-pressed={status === s}
            onClick={() => onChange(statusPatch(item, answer, s))}
            className={`h-12 text-sm ${status === s ? STATUS_STYLE[s] : "bg-muted text-foreground hover:bg-muted/70"}`}
          >
            {STATUS_LABELS[s]}
          </Button>
        ))}
      </div>

      {hasHint && (
        <Button
          type="button"
          variant="outline"
          aria-expanded={hintOpen}
          data-testid="hint-button"
          onClick={() => setHintOpen((o) => !o)}
          className="h-10 text-sm border-yellow-400 text-yellow-900 bg-yellow-50 hover:bg-yellow-100"
        >
          <Lightbulb className="h-4 w-4 mr-1" /> Hint
        </Button>
      )}

      {(hintOpen || showsHint(status)) && hasHint && (
        <div className="rounded-md border border-yellow-300 bg-yellow-50 p-3 text-sm space-y-1">
          <div className="flex items-center gap-1 font-semibold text-yellow-900"><Lightbulb className="h-4 w-4" /> Hint</div>
          {item.looks_like && <p><span className="font-semibold">Looks like:</span> {item.looks_like}</p>}
          {item.check_text && <p><span className="font-semibold">Check:</span> {item.check_text}</p>}
          {item.then_text && <p><span className="font-semibold">Then:</span> {item.then_text}</p>}
        </div>
      )}

      {showsRouteChoice(item, answer) && (
        <MaintenanceRoutePicker
          value={pickedRoute(answer)}
          disabled={disabled}
          onChange={(route) => onChange({ maintenance_route: route })}
        />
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
        size="large"
        paths={photos}
        disabled={disabled}
        onChange={(p) => onChange({ photo_paths: p })}
        label={photoButtonLabel(item, answer)}
        allowUpload
      />
      {blocker && <p role="alert" className="text-xs font-medium text-red-600">{blocker}</p>}

      <label className={`flex items-center gap-2 text-sm rounded px-2 min-h-[44px] ${item.ask_urgent ? "bg-red-50 border border-red-200" : ""}`}>
        <input
          type="checkbox"
          className="h-5 w-5"
          checked={!!urgentOn}
          disabled={disabled}
          onChange={(e) => onChange({ urgent: e.target.checked })}
        />
        Unsafe right now?
      </label>
      {!disabled && <PurchaseApprovalButton item={item} answer={answer} person={person} isRepairItem={showsRouteChoice(item, answer)} />}
    </div>
  );
}

// PersonRows lives in ./PersonRows; it is re-exported here so an import from this file keeps working.
export { PersonRows };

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
          {...(rowWording(item) ? { addLabel: rowWording(item).addLabel, namePlaceholder: rowWording(item).namePlaceholder, emptyText: rowWording(item).emptyText, warning: rowWording(item).warning } : {})}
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
              person={row.resident_label || null}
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
