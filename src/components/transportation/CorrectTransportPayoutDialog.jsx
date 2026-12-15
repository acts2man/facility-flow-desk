import React, { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle } from "lucide-react";
import { correctTransportPayout } from "@/lib/transportPayoutsApi";
import { correctionChanges } from "@/lib/transportPayouts";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const fmtDate = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "—");

function CodingList({ title, lines }) {
  return (
    <div>
      <div className="font-medium">{title}</div>
      {(lines || []).map((l, i) => (
        <div key={i} className="flex justify-between gap-2">
          <span className="truncate">{l.notes || "Transportation"}</span>
          <span>{USD.format(Number(l.amount || 0))}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * "Correct this payout" for one recorded transportation payout (Troy, option A).
 *
 * Type the corrected driver pay on one or more rides and a reason, Preview (a dry run
 * of correct_transport_payout), then Save. The database changes the rides' driver pay,
 * the payment, the check and its coding together or not at all, and refuses a payout
 * whose check has cleared, is matched to a bank line or is void. The resident's charge
 * is never changed here.
 */
export default function CorrectTransportPayoutDialog({ open, onOpenChange, payout, onCorrected }) {
  const [typed, setTyped] = useState({});
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) { setTyped({}); setReason(""); setPreview(null); setError(""); setBusy(false); }
  }, [open, payout?.payout_id]);

  const rides = payout?.rides || [];
  const { changes, invalid } = correctionChanges(rides, typed);
  const nChanges = Object.keys(changes).length;
  const reasonOk = reason.trim().length >= 5;
  const canPreview = !busy && nChanges > 0 && invalid.length === 0 && reasonOk;

  const run = async (dryRun) => {
    setBusy(true); setError("");
    try {
      const res = await correctTransportPayout(payout.payout_id, changes, reason.trim(), dryRun);
      if (!res?.ok) { setError(res?.error || "The correction was refused."); setPreview(null); return; }
      if (dryRun) { setPreview(res); return; }
      onCorrected?.(res);
      onOpenChange(false);
    } catch (e) {
      setError(e.message || "The correction could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  // Any edit after a preview makes the preview stale.
  const edit = (fn) => { setPreview(null); fn(); };

  if (!payout) return null;
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!busy) onOpenChange(v); }}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Correct this payout</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {payout.payee_name} · {USD.format(payout.net_amount)}{payout.reference ? ` · ${payout.reference}` : ""}.
          Type the corrected driver pay for any ride that was wrong. The payment, the check and its coding change with it.
          What the resident is charged does not change.
        </p>
        <div className="divide-y border rounded-md">
          {rides.map((r) => (
            <div key={r.ride_id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="w-16 shrink-0">{fmtDate(r.appointment_date)}</span>
              <span className="flex-1 min-w-0 truncate">{r.resident_name}</span>
              <span className="w-20 text-right shrink-0 text-muted-foreground">{USD.format(r.amount)}</span>
              <Input
                className={`w-24 h-8 ${invalid.includes(r.ride_id) ? "border-red-500" : ""}`}
                inputMode="decimal"
                placeholder="same"
                aria-label={`Corrected driver pay for ${r.resident_name} ${r.appointment_date}`}
                value={typed[r.ride_id] ?? ""}
                onChange={(e) => edit(() => setTyped((t) => ({ ...t, [r.ride_id]: e.target.value })))}
              />
            </div>
          ))}
        </div>
        {invalid.length > 0 && <p className="text-xs text-red-600">Enter an amount above $0 with at most 2 decimals, or leave the box empty.</p>}
        <div>
          <Label>Reason for the correction *</Label>
          <Textarea className="mt-1" rows={2} value={reason} onChange={(e) => edit(() => setReason(e.target.value))}
                    placeholder="e.g. Overseer was owed $50, not $150" />
        </div>
        {preview && (
          <div className="rounded-md border bg-muted/30 p-3 text-sm space-y-1" data-testid="correction-preview">
            <div className="font-medium">Before {USD.format(preview.before_total)} → after {USD.format(preview.after_total)}
              {" "}({preview.difference > 0 ? "+" : ""}{USD.format(preview.difference)})</div>
            {(preview.rides || []).filter((r) => Number(r.before) !== Number(r.after)).map((r) => (
              <div key={r.ride_id} className="text-xs">
                {fmtDate(r.appointment_date)} {r.resident_name}: {USD.format(r.before)} → {USD.format(r.after)} (resident still charged {USD.format(r.resident_charge)})
              </div>
            ))}
            {preview.has_check && (
              <div className="text-xs grid grid-cols-2 gap-2 pt-1">
                <CodingList title="Check coding before" lines={preview.coding_before} />
                <CodingList title="Check coding after" lines={preview.coding_after} />
              </div>
            )}
            <div className="text-xs text-muted-foreground">
              {preview.has_check
                ? "The check register entry and its coding change to match. Make sure the money actually sent matches the new amount."
                : "This payout was paid by card, so there is no check register entry; only the payment record changes. The card was already charged the original amount: settle any difference with the driver separately."}
            </div>
          </div>
        )}
        {error && (
          <div className="flex items-start gap-2 text-sm text-red-700" role="alert">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />{error}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          {!preview
            ? <Button onClick={() => run(true)} disabled={!canPreview}>{busy ? "Checking…" : "Preview"}</Button>
            : <Button onClick={() => run(false)} disabled={busy}>{busy ? "Saving…" : "Save correction"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
