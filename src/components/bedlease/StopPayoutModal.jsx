import React, { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { AlertTriangle, Info } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Round to cents, half-up, matching the RPC's round(numeric, 2). Epsilon guards
// against float noise landing a cent low.
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Money for the preview: no cents when whole, two decimals otherwise.
function money(n) {
  const r = round2(n);
  return Number.isInteger(r)
    ? r.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })
    : usd.format(r);
}

// UTC day-count from a YYYY-MM-DD string. Timezone-safe: parses the parts and
// builds a UTC date so DST never shifts the day.
function dayNumber(val) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(val ?? ""));
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
}

// Timezone-safe pieces of a YYYY-MM-DD move-out date.
function parseDateParts(val) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(val ?? ""));
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]); // 1-12
  const day = Number(m[3]);
  const daysInMonth = new Date(year, month, 0).getDate();
  const monthStart = `${m[1]}-${m[2]}-01`;
  const monthLabel = new Date(year, month - 1, 1)
    .toLocaleDateString("en-US", { month: "short", year: "numeric" });
  return { year, month, day, daysInMonth, monthStart, monthLabel };
}

// Stop payouts (move-out) for a bed-lease resident. Caps the active payout rate
// at the move-out date, prorates the move-out month to days occupied, and drops
// payout obligations for later months. Paid months are untouched, and — the
// lane boundary — resident status is deliberately NOT changed here. Every write
// goes through the stop_bed_lease_payouts RPC; the client-side preview mirrors
// the RPC's proration math so staff see the move-out month figure before saving.
export default function StopPayoutModal({ homeName, resident, rate, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [moveOutDate, setMoveOutDate] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const dateParts = useMemo(() => parseDateParts(moveOutDate), [moveOutDate]);
  const monthly = Number(rate?.monthly_payout) || 0;

  // Mirror of the RPC's move-out month proration:
  //   days = (move_out + 1) − max(effective_start, month_start), clamped [0, dim]
  //   amount = round(monthly × days / dim, 2)
  const preview = useMemo(() => {
    if (!dateParts) return null;
    const { monthStart, monthLabel, daysInMonth } = dateParts;
    const moveOut = dayNumber(moveOutDate);
    const start = dayNumber(rate?.effective_start) ?? dayNumber(monthStart);
    const monthStartNum = dayNumber(monthStart);
    const beforeStart = start != null && moveOut != null && moveOut < start;

    const countStart = Math.max(start ?? monthStartNum, monthStartNum);
    let days = (moveOut + 1) - countStart;
    if (days > daysInMonth) days = daysInMonth;
    if (days < 0) days = 0;

    return {
      monthLabel,
      daysInMonth,
      days,
      isPartial: days < daysInMonth,
      amount: round2((monthly * days) / daysInMonth),
      beforeStart,
    };
  }, [dateParts, moveOutDate, rate, monthly]);

  const canSave = !!moveOutDate && !preview?.beforeStart && !submitting;

  async function handleSave() {
    if (!canSave) return;
    setSubmitting(true);
    const { data, error } = await supabase.rpc("stop_bed_lease_payouts", {
      p_resident_id: resident?.id,
      p_move_out_date: moveOutDate,
    });
    setSubmitting(false);

    if (error) {
      // Surface the RPC exception verbatim (e.g. "No active payout rate to
      // stop…") and keep the modal open so staff can correct the date.
      toast({ title: "Couldn't stop payouts", description: error.message, variant: "destructive" });
      return;
    }

    const deleted = data?.future_obligations_deleted ?? 0;
    toast({
      title: "Payouts stopped",
      description: `Move-out month capped at ${usd.format(Number(data?.move_out_month_amount) || 0)} · ${deleted} future obligation${deleted === 1 ? "" : "s"} removed`,
    });

    // Refresh detail + dashboard so the capped rate and dropped months appear.
    // Prefix match invalidates the facility-scoped variants of each key.
    for (const key of [
      ["bed-lease-payout-rates"],
      ["bed-lease-obligations"],
      ["bed-lease-monthly-owed"],
      ["bed-lease-payout-payments"],
      ["bed-lease-ledger-residents"],
      ["bl-payout-dash-obligations"],
      ["bl-payout-dash-mc-invoices"],
    ]) {
      qc.invalidateQueries({ queryKey: key });
    }

    onClose();
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Stop Payouts
            {resident?.name ? ` — ${resident.name}` : ""}
            {homeName ? <span className="text-muted-foreground font-normal"> · {homeName}</span> : null}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1 max-h-[70vh] overflow-y-auto">
          {/* Move-out date */}
          <div>
            <Label className="text-xs mb-1 block">Move-out date <span className="text-red-500">*</span></Label>
            <Input
              type="date"
              value={moveOutDate}
              onChange={e => setMoveOutDate(e.target.value)}
              className="h-9 text-sm"
            />
            {preview?.beforeStart && (
              <p className="text-xs text-red-600 mt-1">
                Move-out date is before this rate started
                {rate?.effective_start ? ` (${rate.effective_start})` : ""}.
              </p>
            )}
          </div>

          {/* What this will do */}
          <div className="rounded-lg border bg-muted/30 p-3 space-y-2">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">What this does</p>
            {!moveOutDate ? (
              <p className="text-sm text-muted-foreground">Pick a move-out date to preview the change.</p>
            ) : (
              <p className="text-sm leading-relaxed">
                Caps this resident's payout rate
                {monthly > 0 ? <> ({money(monthly)}/mo)</> : null} at{" "}
                <span className="font-medium">{moveOutDate}</span>, prorates the move-out month
                {preview ? (
                  <> ({preview.monthLabel}) to {preview.days} of {preview.daysInMonth} days occupied
                    {" "}={" "}
                    <span className="font-semibold">{money(preview.amount)}</span></>
                ) : null}
                , and removes payout obligations for later months. Paid months are untouched.
              </p>
            )}
          </div>

          {/* Lane boundary — the copy staff must see */}
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 flex gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
            <p className="text-sm text-amber-900 leading-relaxed">
              This stops <span className="font-semibold">PAYOUTS only</span>. It does <span className="font-semibold">not</span> discharge
              the resident or change their status — the MasterCare final invoice is handled separately by billing.
            </p>
          </div>

          <p className="text-xs text-muted-foreground flex gap-1.5 items-start">
            <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            The preview is computed the same way as the server, so the move-out month figure above is exactly what will be saved.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button onClick={handleSave} disabled={!canSave} variant="destructive">
            {submitting ? "Stopping…" : "Stop Payouts"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
