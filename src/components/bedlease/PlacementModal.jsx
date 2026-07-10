import React, { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { ArrowRight } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Default monthly rate prefilled when Recuperative is selected. Editable — the
// user can override before saving.
const RECUP_DEFAULT_RATE = 4500;

const ARRANGEMENTS = [
  {
    value: "recup",
    label: "Recuperative",
    // Preview note mirrors the create_bed_lease_placement RPC's recup path.
    preview: "Bills a 90-day window from the start date, first/last month prorated.",
  },
  {
    value: "room_and_board",
    label: "Room & Board",
    preview: "Bills from start date through the current horizon, first month prorated.",
  },
];

function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Place a resident at a bed-lease home with a payout rate. Resident list and
// facility come from the detail page (only residents without an active
// bed-lease rate are eligible). Every write goes through the
// create_bed_lease_placement RPC — no direct table writes here. Wrapped is NOT
// an arrangement offered here; it's the separate "Mark as Wrapped" action.
export default function PlacementModal({ facilityId, homeName, residents = [], onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [residentId, setResidentId] = useState("");
  const [arrangement, setArrangement] = useState("recup");
  const [rate, setRate] = useState(String(RECUP_DEFAULT_RATE));
  const [rateEdited, setRateEdited] = useState(false);
  const [startDate, setStartDate] = useState(() => todayStr());
  const [submitting, setSubmitting] = useState(false);

  // Keep the rate defaulted per arrangement until the user hand-edits it:
  // Recuperative prefills $4,500; Room & Board clears the default.
  useEffect(() => {
    if (rateEdited) return;
    setRate(arrangement === "recup" ? String(RECUP_DEFAULT_RATE) : "");
  }, [arrangement, rateEdited]);

  const selected = useMemo(
    () => ARRANGEMENTS.find(a => a.value === arrangement),
    [arrangement],
  );

  const rateNum = Number(rate);
  const canSave = !!residentId && rateNum > 0 && !!startDate && !submitting;

  async function handleSave() {
    if (!canSave) return;
    setSubmitting(true);
    const { data, error } = await supabase.rpc("create_bed_lease_placement", {
      p_resident_id: residentId,
      p_facility_id: facilityId,
      p_arrangement: arrangement,
      p_monthly_rate: rateNum,
      p_start_date: startDate,
    });
    setSubmitting(false);

    if (error) {
      // Surface the RPC exception verbatim (e.g. "already has an active payout
      // rate") and keep the modal open so staff can adjust.
      toast({ title: "Couldn't add placement", description: error.message, variant: "destructive" });
      return;
    }

    const created = Number(data?.obligations_created) || 0;
    toast({
      title: "Placement added",
      description: `${created} obligation${created === 1 ? "" : "s"} created`,
    });

    // Refresh detail + dashboard so the new rate and obligations appear. Prefix
    // match invalidates the facility-scoped variants of each key.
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
            Add Resident
            {homeName ? <span className="text-muted-foreground font-normal"> · {homeName}</span> : null}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1 max-h-[70vh] overflow-y-auto">
          {/* Resident */}
          <div>
            <Label className="text-xs mb-1 block">Resident</Label>
            {residents.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Every current resident at this home already has an active bed-lease rate.
              </p>
            ) : (
              <Select value={residentId} onValueChange={setResidentId}>
                <SelectTrigger className="h-9 text-sm">
                  <SelectValue placeholder="Select a resident…" />
                </SelectTrigger>
                <SelectContent>
                  {residents.map(r => (
                    <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {/* Arrangement */}
          <div>
            <Label className="text-xs mb-1 block">Arrangement</Label>
            <div className="inline-flex rounded-md border p-0.5">
              {ARRANGEMENTS.map(a => (
                <button
                  key={a.value}
                  type="button"
                  onClick={() => setArrangement(a.value)}
                  className={`px-3 py-1.5 text-sm rounded ${arrangement === a.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  {a.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground mt-1.5">
              Wrapped is not an arrangement here — use the per-resident{" "}
              <span className="font-medium">Mark as Wrapped</span> action to convert a recup
              resident to a wrapped payout.
            </p>
          </div>

          {/* Monthly rate */}
          <div>
            <Label className="text-xs mb-1 block">Monthly rate ($)</Label>
            <Input
              type="number"
              min="0"
              step="0.01"
              value={rate}
              onChange={e => { setRate(e.target.value); setRateEdited(true); }}
              placeholder="0.00"
              className="h-9 text-sm"
            />
          </div>

          {/* Start date */}
          <div>
            <Label className="text-xs mb-1 block">Start date</Label>
            <Input
              type="date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              className="h-9 text-sm"
            />
          </div>

          {/* Preview */}
          <div className="rounded-lg border bg-muted/30 p-3 space-y-2">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Preview</p>
            {rateNum > 0 ? (
              <p className="text-sm flex items-center gap-1.5 flex-wrap">
                <span>{selected?.label}</span>
                <ArrowRight className="w-3.5 h-3.5 text-muted-foreground" />
                <span className="font-semibold">{usd.format(rateNum)}/mo</span>
                {startDate && (
                  <>
                    <ArrowRight className="w-3.5 h-3.5 text-muted-foreground" />
                    <span>from {startDate}</span>
                  </>
                )}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">Enter a monthly rate to see the placement summary.</p>
            )}
            <p className="text-xs text-muted-foreground leading-relaxed border-t pt-2">
              {selected?.preview}
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button onClick={handleSave} disabled={!canSave}>
            {submitting ? "Adding…" : "Add Resident"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
