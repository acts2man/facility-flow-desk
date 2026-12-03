import React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Lock, Plus, X } from "lucide-react";
import { LABEL_MAX, PERSON_NAME_WARNING, EMPTY_PERSON_ITEM, NAME_LOCKED_HINT } from "@/lib/walkthroughAnswers";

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
                className="h-11 text-base md:text-base" // 44px tall, 16px text (also stops iOS zooming in)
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
              className="h-11"
            >
              <X className="h-4 w-4" /> Remove
            </Button>
          </div>
          {renderFields(row)}
        </div>
      ))}
      <Button type="button" variant="outline" disabled={disabled} onClick={onAdd} className="h-12">
        <Plus className="h-4 w-4 mr-1" /> {addLabel}
      </Button>
    </div>
  );
}

export default PersonRows;
