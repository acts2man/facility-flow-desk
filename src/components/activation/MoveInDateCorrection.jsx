import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import { useToast } from "@/components/ui/use-toast";
import { safeFormat } from "@/lib/dateValidation";
import { canSubmitMoveInCorrection, explainMoveInCorrectionError } from "@/lib/moveInCorrection";
import { correctMoveInBeforeActivation } from "@/lib/moveInCorrectionApi";

// Move-In Date in the Activate Resident wizard, with a way to correct it.
// Saving moves the bed assignment's start date and the resident's move-in date
// together (the database refuses once billing exists, or for a resident with
// more than one assignment). The wizard then re-reads the assignment, so
// billing start, recoup timing and the MC notice all follow the new date.
export default function MoveInDateCorrection({ residentId, moveInDate, residentMoveInDate, onCorrected }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(moveInDate || "");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const start = () => { setValue(moveInDate || ""); setReason(""); setError(null); setEditing(true); };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await correctMoveInBeforeActivation({ residentId, newDate: value, reason: reason.trim() });
      onCorrected?.(moveInDate, value);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["assignment"] }),
        qc.invalidateQueries({ queryKey: ["residents"] }),
      ]);
      toast({ title: "Move-in date corrected", description: `Now ${safeFormat(value, "MMM d, yyyy")} on the bed assignment and the resident record.` });
      setEditing(false);
    } catch (e) {
      setError(explainMoveInCorrectionError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <Label className="text-xs">Move-In Date</Label>
      <div className="mt-1 p-2 bg-muted rounded text-sm font-mono">{safeFormat(moveInDate)}</div>
      <p className="text-xs text-muted-foreground mt-0.5">From assignment record. Used for length-of-stay, 602 expiration, recoup timing.</p>
      {residentMoveInDate && residentMoveInDate !== moveInDate && (
        <p className="text-xs text-amber-700 mt-0.5">The resident record says {safeFormat(residentMoveInDate)}. Correct the date below so both match.</p>
      )}
      {!editing && residentId && (
        <button type="button" className="text-xs text-blue-700 underline mt-1" onClick={start}>
          Wrong date? Correct it
        </button>
      )}
      {editing && (
        <div className="mt-2 space-y-2 rounded border border-blue-200 bg-white p-2">
          <ValidatedDateInput value={value} onChange={(e) => setValue(e.target.value)} className="h-9" />
          <Input placeholder="Reason (optional)" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} className="h-9 text-sm" />
          <p className="text-xs text-muted-foreground">Changes the bed assignment and the resident record together. Only possible before billing is set up.</p>
          {error && <p className="text-xs text-red-700">{error}</p>}
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={saving || !canSubmitMoveInCorrection(value, moveInDate, residentMoveInDate)} onClick={save}>
              {saving ? "Saving…" : "Save move-in date"}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}
