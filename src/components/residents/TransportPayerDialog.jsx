import React, { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AlertTriangle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { PAYERS, RESIDENT_PAY_METHODS, payerChoiceError } from "@/lib/transportRides";

/**
 * "Who is paying for this ride?" — asked after a ride is first saved (and
 * whenever a ride still has no payer).
 *
 * required = true: cannot be dismissed — no close button, Escape and
 * outside clicks do nothing, and there is no Cancel. Until it is answered the
 * ride stays "payer not set" and the tab shows a warning.
 * required = false: used to CHANGE the payer from a ride card; Cancel allowed.
 *
 * Saving writes who_pays / resident_pay_method only. The database then
 * creates, updates or removes the PNI charge (trigger
 * transport_ride_pni_sync) — this dialog never touches pni_transaction or any
 * invoice.
 */
export default function TransportPayerDialog({ ride, required, onDone, onCancel }) {
  const open = !!ride;
  const [payer, setPayer] = useState("");
  const [method, setMethod] = useState("");
  const [coveredCharge, setCoveredCharge] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!ride) return;
    setPayer(ride.who_pays || "");
    setMethod(ride.resident_pay_method || "");
    setCoveredCharge(ride.covered_charge != null ? String(ride.covered_charge) : "");
    setError(null);
    setSaving(false);
  }, [ride]);

  const hasDriver = !!ride?.driver_id;
  const choiceError = payerChoiceError({ payer, method, hasDriver, coveredCharge });

  const save = async () => {
    if (choiceError) { setError(choiceError); return; }
    setSaving(true);
    setError(null);
    try {
      const saved = await base44.entities.ResidentTransportation.update(ride.id, {
        who_pays: payer,
        resident_pay_method: payer === "resident_rp" ? method : null,
        // Home-covered (TKT-01086): the charge to recover; cleared for every
        // other payer, together with any recovered marker.
        covered_charge: payer === "home_covered" ? Number(coveredCharge) : null,
        ...(payer === "home_covered" ? {} : { covered_recovered_on: null, covered_recovered_note: null }),
      });
      onDone?.(saved);
    } catch (err) {
      setError(err?.message || "The payer could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const block = (e) => { if (required) e.preventDefault(); };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v && !required) onCancel?.(); }}>
      <DialogContent
        className={`max-w-md ${required ? "[&>button:last-child]:hidden" : ""}`}
        onEscapeKeyDown={block}
        onInteractOutside={block}
      >
        <DialogHeader>
          <DialogTitle>Who is paying for this ride?</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {PAYERS.map(p => {
              // A ride with one of our drivers gets "LLC" (pay, no charge) and
              // backbill (charge) from the two questions on Edit, which store the
              // typed charge. Picking them here would charge the resident the
              // driver's pay (owner rule 2026-12-23), so they are not offered.
              const disabled = (p.needsDriver && !hasDriver) || (hasDriver && p.value === "llc");
              return (
                <Button key={p.value} type="button" size="sm" disabled={disabled}
                  variant={payer === p.value ? "default" : "outline"} aria-pressed={payer === p.value}
                  onClick={() => { setPayer(p.value); if (p.value !== "resident_rp") setMethod(""); setError(null); }}>
                  {p.label}
                </Button>
              );
            })}
          </div>
          {hasDriver && (
            <p className="text-[11px] text-muted-foreground">
              To pay the driver or charge the resident's PNI account, close this and use Edit (pencil): it asks what we pay
              the driver and what we charge the resident as two separate amounts.
            </p>
          )}
          {!hasDriver && (
            <p className="text-[11px] text-muted-foreground">
              This ride has no driver of ours (MotiveCare is driving), so the LLC can't pay a driver for it.
              Resident/RP can only be "pays the transport company directly".
            </p>
          )}

          {payer === "home_covered" && (
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Charge the home is covering</p>
              <Input type="number" min="0" step="0.01" inputMode="decimal" className="h-8 w-40"
                value={coveredCharge} onChange={e => { setCoveredCharge(e.target.value); setError(null); }}
                placeholder="0.00" aria-label="Charge the home is covering" />
              <p className="text-[11px] text-muted-foreground">
                {PAYERS.find(p => p.value === "home_covered")?.hint} No driver payout and no PNI charge are made.
              </p>
            </div>
          )}

          {payer === "resident_rp" && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Backbill this resident, or will they pay the transport company directly?</p>
              <div className="grid grid-cols-1 gap-2">
                {RESIDENT_PAY_METHODS.map(m => {
                  const disabled = (m.needsDriver && !hasDriver) || (hasDriver && m.value === "backbill");
                  return (
                    <Button key={m.value} type="button" size="sm" disabled={disabled}
                      variant={method === m.value ? "default" : "outline"} aria-pressed={method === m.value}
                      className="justify-start h-auto py-2 text-left whitespace-normal"
                      onClick={() => { setMethod(m.value); setError(null); }}>
                      <span>
                        <span className="font-medium">{m.label}</span>
                        <span className="block text-[11px] opacity-80">{m.hint}</span>
                      </span>
                    </Button>
                  );
                })}
              </div>
            </div>
          )}

          {error && (
            <p className="text-xs text-destructive flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />{error}
            </p>
          )}
        </div>

        <DialogFooter>
          {!required && <Button variant="outline" onClick={onCancel} disabled={saving}>Cancel</Button>}
          <Button onClick={save} disabled={saving || !!choiceError}>{saving ? "Saving..." : "Save payer"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
