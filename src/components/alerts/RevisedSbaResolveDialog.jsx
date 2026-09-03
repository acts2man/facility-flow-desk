import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import {
  lastMoveInDate,
  sbaReceivedTimestamp,
  formatSbaDate,
  validateRevisedSbaDate,
  revisedSbaResolveNotes,
} from "@/lib/revisedSba";

/**
 * RevisedSbaResolveDialog — the Resolve action for a 'revised_sba_needed'
 * alert.
 *
 * The generic Resolve only stamps `system_alert.resolved_at`, which does not
 * touch the resident record. sync_revised_sba_alerts() re-raises the alert the
 * next morning because `resident.sba_received_at` still predates the last
 * move-in, so staff have been resolving the same alerts month after month.
 *
 * This dialog closes the loop: it records the revised SBA date on the RESIDENT
 * first, and only then resolves the alert. The two writes are sequenced, not
 * parallel — a failed resident update must leave the alert open, because an
 * alert resolved without the underlying fix is exactly the silent re-raise this
 * is here to stop.
 *
 * The secondary "Not needed — dismiss" path is the escape hatch for the case
 * MasterCare confirms no revised SBA is required. It resolves WITHOUT touching
 * the resident (so the alert will legitimately re-raise if the situation
 * changes) and demands a note explaining why.
 *
 * Props:
 *   open, onOpenChange — dialog control.
 *   alert     — the system_alert row (needs id, resident_id, facility_id).
 *   resident  — the Resident record, for the name in the body text.
 *   userEmail — current user's email, written to resolved_by.
 *   onResolved — called after both writes succeed.
 */
export default function RevisedSbaResolveDialog({
  open, onOpenChange, alert, resident, userEmail, onResolved,
}) {
  const [receivedDate, setReceivedDate] = useState("");
  const [notes, setNotes] = useState("");
  const [dismissMode, setDismissMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const residentId = alert?.resident_id || null;

  // The resident's transfer history — the alert function keys off
  // MAX(move_in_date), so the dialog validates against the same value.
  const { data: moves = [], isLoading: movesLoading } = useQuery({
    queryKey: ["move-history", residentId],
    queryFn: () => base44.entities.MoveHistory.filter({ resident_id: residentId }),
    enabled: !!residentId && !!open,
  });

  // Shared cache key with the dashboards, so this rarely costs a fetch.
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: !!open,
  });

  const lastMoveIn = useMemo(() => lastMoveInDate(moves), [moves]);

  // Prefer the facility the alert was stamped with (mh.to_facility_id at raise
  // time); fall back to the destination on the latest move row.
  const facilityId = alert?.facility_id
    || [...moves].sort((a, b) => (a.move_in_date || "").localeCompare(b.move_in_date || "")).pop()?.to_facility_id
    || null;
  const facility = facilityId ? facilities.find(f => f.id === facilityId) : null;
  const facilityName = facility?.name || "their new facility";

  const residentName = resident
    ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "This resident"
    : "This resident";

  // Reset the form each time the dialog is opened for an alert.
  useEffect(() => {
    if (!open) return;
    setReceivedDate("");
    setNotes("");
    setDismissMode(false);
    setError(null);
    setSubmitting(false);
  }, [open, alert?.id]);

  const resolveAlert = (resolvedNotes) =>
    base44.entities.SystemAlert.update(alert.id, {
      resolved_at: new Date().toISOString(),
      resolved_by: userEmail || null,
      resolved_notes: resolvedNotes,
    });

  const handleSave = async () => {
    const check = validateRevisedSbaDate({ receivedDate, lastMoveIn });
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      // ORDER MATTERS. The resident write is the fix; the alert write is the
      // bookkeeping. If the first throws we never reach the second, so the
      // alert stays open and the failure is visible instead of silent.
      await base44.entities.Resident.update(residentId, {
        sba_received_at: sbaReceivedTimestamp(receivedDate),
      });
      await resolveAlert(revisedSbaResolveNotes(receivedDate, notes));
      onResolved?.({ residentId, receivedDate });
      onOpenChange(false);
    } catch (err) {
      setError(err?.message || "Could not save the revised SBA date. The alert was left open.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDismiss = async () => {
    const typed = notes.trim();
    if (!typed) {
      setError("Explain why no revised SBA is needed before dismissing.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      // Deliberately does NOT write the resident — nothing about the record
      // changed, so the alert is free to re-raise if the facts change.
      await resolveAlert(`No revised SBA needed — ${typed}`);
      onResolved?.({ residentId, receivedDate: null, dismissed: true });
      onOpenChange(false);
    } catch (err) {
      setError(err?.message || "Could not resolve the alert.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Record revised SBA</DialogTitle></DialogHeader>

        <p className="text-sm text-muted-foreground">
          {residentName} transferred to {facilityName} on {formatSbaDate(lastMoveIn)}. Enter the
          date the revised SBA was received from MasterCare.
        </p>

        <div className="space-y-3">
          <div>
            <Label htmlFor="revised-sba-date">
              Revised SBA received date <span className="text-destructive">*</span>
            </Label>
            <ValidatedDateInput
              id="revised-sba-date"
              className="mt-1"
              value={receivedDate}
              onChange={(e) => {
                setReceivedDate(e.target.value);
                setError(null);
              }}
              disabled={submitting || dismissMode}
            />
            {!movesLoading && !lastMoveIn && (
              <p className="text-xs text-muted-foreground mt-1">
                No transfer history on file for this resident — any date is accepted.
              </p>
            )}
          </div>

          <div>
            <Label htmlFor="revised-sba-notes">
              Notes {dismissMode ? <span className="text-destructive">*</span> : "(optional)"}
            </Label>
            <Textarea
              id="revised-sba-notes"
              className="mt-1"
              rows={3}
              placeholder={dismissMode
                ? "Why is no revised SBA required? (e.g. MasterCare confirmed the original SBA covers the new facility)"
                : "Anything worth recording with this SBA"}
              value={notes}
              onChange={(e) => { setNotes(e.target.value); setError(null); }}
              disabled={submitting}
            />
          </div>

          {error && (
            <p className="text-xs text-destructive flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
              <span>{error}</span>
            </p>
          )}

          {/* Escape hatch — deliberately a text link, not a button, so it reads
              as the exception it is rather than a peer of Save. */}
          {!dismissMode ? (
            <button
              type="button"
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              onClick={() => { setDismissMode(true); setError(null); }}
              disabled={submitting}
            >
              Not needed — dismiss
            </button>
          ) : (
            <div className="text-xs text-muted-foreground">
              Dismissing resolves the alert without recording an SBA date. The resident record is
              left untouched, so the nightly check will raise this alert again tomorrow — use it
              only to note MasterCare's answer, not to close the item for good.{" "}
              <button
                type="button"
                className="underline underline-offset-2 hover:text-foreground"
                onClick={() => { setDismissMode(false); setError(null); }}
                disabled={submitting}
              >
                Record a date instead
              </button>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          {dismissMode ? (
            <Button onClick={handleDismiss} disabled={submitting}>
              {submitting ? "Dismissing…" : "Dismiss alert"}
            </Button>
          ) : (
            <Button onClick={handleSave} disabled={submitting}>
              {submitting ? "Saving…" : "Save"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
