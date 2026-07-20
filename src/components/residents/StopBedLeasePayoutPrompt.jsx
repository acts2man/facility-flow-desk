import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";

// Linked payout-stop prompt that fires right after a bed-lease resident is
// discharged / marked moved-out. It exists so staff don't have to remember to
// go re-do the same move-out on the payout side: the discharge sets it up, this
// closes the loop by calling the SAME stop_bed_lease_payouts RPC the Bed-Lease
// dashboard uses. It only touches the payout lane — the discharge itself
// (resident status, MasterCare final invoice) is already done by the caller and
// is not re-written here.
export default function StopBedLeasePayoutPrompt({ resident, rate, dischargeDate, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  // Pre-fill from the discharge/move-out date; editable so staff can correct it.
  const [moveOutDate, setMoveOutDate] = useState(dischargeDate || "");
  const [submitting, setSubmitting] = useState(false);
  // Manual-review state: set when the RPC rejects because the active rate starts
  // after the move-out date (a wrap scheduled after the resident left). We do
  // NOT auto-write in that case — a human needs to reconcile the setup first.
  const [needsReview, setNeedsReview] = useState(false);

  // Home the payouts are owed to. rate.facility_id points at the leased-home
  // Facility row; strip the UI-only "#NN " prefix for display.
  const { data: facility } = useQuery({
    queryKey: ["facility", rate?.facility_id],
    queryFn: () => base44.entities.Facility.filter({ id: rate.facility_id }).then(r => r?.[0] || null),
    enabled: !!rate?.facility_id,
  });
  const homeName = useMemo(
    () => (facility?.name || "").replace(/^#\d+\s*/, "").trim() || "this home",
    [facility],
  );

  async function handleConfirm() {
    if (!moveOutDate || submitting) return;
    setSubmitting(true);
    setNeedsReview(false);
    const { error } = await supabase.rpc("stop_bed_lease_payouts", {
      p_resident_id: resident?.id,
      p_move_out_date: moveOutDate,
    });
    setSubmitting(false);

    if (error) {
      // The RPC rejects "move-out before the rate start" when an active rate is
      // scheduled to begin AFTER the resident left — a real data inconsistency
      // (e.g. a wrap dated past the move-out). Route that to a human instead of
      // forcing a bad auto-write. Any other error is surfaced verbatim, and the
      // prompt stays open so nothing proceeds silently.
      if (/before the rate start/i.test(error.message || "")) {
        setNeedsReview(true);
        return;
      }
      toast({ title: "Couldn't stop payouts", description: error.message, variant: "destructive" });
      return;
    }

    toast({
      title: "Payouts stopped",
      description: "Future obligations removed, move-out month prorated.",
    });

    // Refresh the payout data everywhere it surfaces, including the derived
    // "payouts still active" badge on this resident.
    for (const key of [
      ["bed-lease-active-rate", resident?.id],
      ["bed-lease-payout-rates"],
      ["bed-lease-obligations"],
      ["bed-lease-monthly-owed"],
      ["bed-lease-payout-payments"],
      ["bed-lease-ledger-residents"],
      ["bl-payout-dash-obligations"],
      ["bl-payout-dash-mc-invoices"],
      ["residents"],
    ]) {
      qc.invalidateQueries({ queryKey: key });
    }

    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-base">
            STOP BED-LEASE PAYOUTS to {homeName}
            {resident?.name ? <span className="text-muted-foreground font-normal"> · {resident.name}</span> : null}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <p className="text-sm leading-relaxed">
            This resident was just discharged and still has an active bed-lease payout rate to{" "}
            <span className="font-medium">{homeName}</span>. Stop their payouts effective the move-out
            date below? This caps the rate, prorates the move-out month, and removes future obligations.
          </p>

          <div>
            <Label className="text-xs mb-1 block">
              Effective move-out date <span className="text-red-500">*</span>
            </Label>
            <Input
              type="date"
              value={moveOutDate}
              onChange={e => { setMoveOutDate(e.target.value); setNeedsReview(false); }}
              className="h-9 text-sm"
            />
          </div>

          {/* Manual-review dead-end: rate scheduled to start after move-out. */}
          {needsReview && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 flex gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
              <p className="text-sm text-amber-900 leading-relaxed">
                This resident's payout setup needs manual review before payouts can be stopped
                (a rate is scheduled to start after the move-out date).
              </p>
            </div>
          )}

          <p className="text-xs text-muted-foreground">
            Payout side only — the discharge and the MasterCare final invoice are handled separately and
            are not changed here. Choose <span className="font-medium">Skip</span> to leave payouts running;
            the resident will be flagged so it isn't forgotten.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Skip</Button>
          <Button onClick={handleConfirm} disabled={!moveOutDate || submitting || needsReview} variant="destructive">
            {submitting ? "Stopping…" : "Confirm — Stop Payouts"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
