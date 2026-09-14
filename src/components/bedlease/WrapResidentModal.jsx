import React, { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import SbaCoverSheetButton from "@/components/bedlease/SbaCoverSheetButton";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Round to cents. Amounts here are always positive, so half-up matches the
// RPC's round(numeric, 2). The epsilon guards against float noise like
// 5599.999999998 landing a cent low.
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Money for the preview: no cents when whole (so "$8,000" reads like the SBA),
// two decimals otherwise.
function money(n) {
  const r = round2(n);
  return Number.isInteger(r)
    ? r.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })
    : usd.format(r);
}

// Timezone-safe pieces of a YYYY-MM-DD date. Returns null when unparseable.
function parseDateParts(val) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(val ?? ""));
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]); // 1-12
  const day = Number(m[3]);
  const daysInMonth = new Date(year, month, 0).getDate();
  const monthLabel = new Date(year, month - 1, 1)
    .toLocaleDateString("en-US", { month: "short", year: "numeric" });
  return { year, month, day, daysInMonth, monthLabel };
}

// Convert a recup resident to a wrapped payout rate. Home + resident come from
// the detail page; every write goes through the wrap_bed_lease_resident RPC —
// no direct table writes here. The client-side preview mirrors the RPC math
// exactly so staff see the split before saving.
export default function WrapResidentModal({ facilityId, homeName, resident, onClose }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [mcPortion, setMcPortion] = useState("");
  const [ppPortion, setPpPortion] = useState("");
  const [isCharity, setIsCharity] = useState(false);
  const [wrapDate, setWrapDate] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Set once the RPC succeeds — flips the modal to its confirmation step, which
  // offers the SBA Cover Sheet. Holds the RPC's return payload.
  const [saved, setSaved] = useState(null);

  const mcNum = Number(mcPortion) || 0;
  const ppNum = Number(ppPortion) || 0;
  const combined = mcNum + ppNum;

  // Mirror of wrap_bed_lease_resident: charity → 60% of the combined rate PLUS
  // the resident's own portion, which SSC advances (wrapped_loa); non-charity →
  // 70%, with the resident paying their portion directly (wrapped_no_loa).
  const monthly = useMemo(
    () => (isCharity ? round2(combined * 0.6 + ppNum) : round2(combined * 0.7)),
    [combined, isCharity, ppNum],
  );

  const dateParts = useMemo(() => parseDateParts(wrapDate), [wrapDate]);

  // Prorated first month: monthly × (days from wrap date to month-end inclusive)
  // ÷ days-in-month. Only meaningful when the wrap date is mid-month.
  const firstMonth = useMemo(() => {
    if (!dateParts || combined <= 0) return null;
    const { day, daysInMonth, monthLabel } = dateParts;
    const days = daysInMonth - day + 1;
    return {
      monthLabel,
      isPartial: day > 1,
      days,
      daysInMonth,
      amount: round2((monthly * days) / daysInMonth),
    };
  }, [dateParts, combined, monthly]);

  const canSave = combined > 0 && !!wrapDate && !submitting;

  async function handleSave() {
    if (!canSave) return;
    setSubmitting(true);
    const { data, error } = await supabase.rpc("wrap_bed_lease_resident", {
      p_resident_id: resident?.id,
      p_facility_id: facilityId,
      p_mc_portion: mcNum,
      p_pp_portion: ppNum,
      p_is_charity: isCharity,
      p_wrap_date: wrapDate,
    });
    setSubmitting(false);

    if (error) {
      // Surface the RPC exception verbatim (e.g. the split-month message) and
      // keep the modal open so staff can correct the wrap date.
      toast({ title: "Couldn't mark as wrapped", description: error.message, variant: "destructive" });
      return;
    }

    // Wrap succeeded — transition billing from MC Recuperative to MC
    // Long-Term at the wrap rate and bill the wrap→today catch-up now.
    // Idempotent server-side; a failure here doesn't undo the wrap (the
    // payout rate/obligations are already saved), so surface it as a
    // separate warning rather than blocking the confirmation step.
    const { error: billingError } = await supabase.rpc("ensure_mc_lt_billing_on_wrap", {
      p_resident_id: resident?.id,
      p_wrap_date: wrapDate,
      p_mc_rate: Number(data?.monthly_payout) || monthly,
    });
    if (billingError) {
      toast({
        title: "Wrapped, but MC Long-Term billing needs attention",
        description: billingError.message,
        variant: "destructive",
      });
    }

    toast({
      title: "Resident wrapped",
      description: `${usd.format(Number(data?.monthly_payout) || 0)}/mo · ${data?.wrap_obligations_created ?? 0} wrap month${data?.wrap_obligations_created === 1 ? "" : "s"} created`,
    });

    // Refresh detail + dashboard so the new wrap rate and months appear. Prefix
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

    // Stay open on a confirmation step so the SBA Cover Sheet can be generated
    // straight from the wrap that just saved, rather than making staff find the
    // resident again on the detail page.
    setSaved(data || {});
  }

  const arrangementLabel = isCharity ? "charity 60% + resident portion" : "non-charity 70%";

  // ---- Step 2: wrapped, offer the cover sheet ------------------------------
  if (saved) {
    return (
      <Dialog open onOpenChange={onClose}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              Resident wrapped
              {resident?.name ? ` — ${resident.name}` : ""}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-1">
            <div className="rounded-lg border bg-emerald-50/60 p-3 space-y-1">
              <p className="text-sm">
                <span className="font-semibold">{money(Number(saved.monthly_payout) || monthly)}/mo</span>{" "}
                <span className="text-muted-foreground">
                  ({arrangementLabel}){homeName ? ` · ${homeName}` : ""}
                </span>
              </p>
              <p className="text-xs text-muted-foreground">
                {saved.wrap_obligations_created ?? 0} wrap month
                {saved.wrap_obligations_created === 1 ? "" : "s"} created.
              </p>
            </div>

            <div className="rounded-lg border p-3 space-y-2">
              <p className="text-sm font-medium">Generate the SBA Cover Sheet?</p>
              <p className="text-xs text-muted-foreground leading-relaxed">
                Fills in the payment summary from the rate just saved, files it under the resident's
                documents, and downloads a copy for the home to sign. You can also generate it later
                from the resident's row on this page.
              </p>
              <SbaCoverSheetButton
                residentId={resident?.id}
                facilityId={facilityId}
                homeName={homeName}
                size="sm"
                variant="default"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={onClose}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  // ---- Step 1: enter the SBA figures ---------------------------------------
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Mark as Wrapped
            {resident?.name ? ` — ${resident.name}` : ""}
            {homeName ? <span className="text-muted-foreground font-normal"> · {homeName}</span> : null}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1 max-h-[70vh] overflow-y-auto">
          <p className="text-xs text-muted-foreground">
            All figures come from the SBA. The preview below is computed the same way as the
            server, so what you see is exactly what will be saved.
          </p>

          {/* MC caregiving portion */}
          <div>
            <Label className="text-xs mb-1 block">MC caregiving portion ($)</Label>
            <Input
              type="number"
              min="0"
              step="0.01"
              value={mcPortion}
              onChange={e => setMcPortion(e.target.value)}
              placeholder="0.00"
              className="h-9 text-sm"
            />
          </div>

          {/* Resident R&B portion */}
          <div>
            <Label className="text-xs mb-1 block">Resident Room &amp; Board portion ($)</Label>
            <Input
              type="number"
              min="0"
              step="0.01"
              value={ppPortion}
              onChange={e => setPpPortion(e.target.value)}
              placeholder="0.00"
              className="h-9 text-sm"
            />
          </div>

          {/* Arrangement */}
          <div>
            <Label className="text-xs mb-1 block">Arrangement</Label>
            <div className="inline-flex rounded-md border p-0.5">
              <button
                type="button"
                onClick={() => setIsCharity(true)}
                className={`px-3 py-1.5 text-sm rounded ${isCharity ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                Charity
              </button>
              <button
                type="button"
                onClick={() => setIsCharity(false)}
                className={`px-3 py-1.5 text-sm rounded ${!isCharity ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                Non-charity
              </button>
            </div>
          </div>

          {/* Wrap date */}
          <div>
            <Label className="text-xs mb-1 block">Wrap date <span className="text-muted-foreground">(SBA effective date)</span></Label>
            <Input
              type="date"
              value={wrapDate}
              onChange={e => setWrapDate(e.target.value)}
              className="h-9 text-sm"
            />
          </div>

          {/* Live preview */}
          <div className="rounded-lg border bg-muted/30 p-3 space-y-2">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Preview</p>
            {combined <= 0 ? (
              <p className="text-sm text-muted-foreground">Enter the MC and R&amp;B portions to see the wrap math.</p>
            ) : (
              <>
                <p className="text-sm flex items-center gap-1.5 flex-wrap">
                  <span>Combined <span className="font-medium">{money(combined)}</span></span>
                  <ArrowRight className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>{arrangementLabel}</span>
                  <ArrowRight className="w-3.5 h-3.5 text-muted-foreground" />
                  <span className="font-semibold">{money(monthly)}/mo</span>
                </p>

                {firstMonth?.isPartial && (
                  <p className="text-sm text-muted-foreground">
                    First month ({firstMonth.monthLabel}) prorated: {money(monthly)} ×{" "}
                    {firstMonth.days}/{firstMonth.daysInMonth} ={" "}
                    <span className="font-medium text-foreground">{money(firstMonth.amount)}</span>
                  </p>
                )}

                {wrapDate && (
                  <p className="text-xs text-muted-foreground leading-relaxed border-t pt-2">
                    Recup ends at its 90-day expiry, the gap until the wrap date is $0, and{" "}
                    {money(monthly)}/mo wrap payouts begin {firstMonth?.monthLabel} through the current horizon.
                  </p>
                )}
              </>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button onClick={handleSave} disabled={!canSave}>
            {submitting ? "Wrapping…" : "Mark as Wrapped"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
