import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AlertTriangle, ChevronDown, ChevronRight, Info } from "lucide-react";
import { fetchTransportPayoutHistory } from "@/lib/transportPayoutsApi";
import CorrectTransportPayoutDialog from "@/components/transportation/CorrectTransportPayoutDialog";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const fmtDate = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");

export const PAID_PAYOUTS_QUERY_KEY = ["transport-paid-payouts"];

/**
 * The "Paid" tab on Transportation Payouts: one row per transportation payout, newest
 * first. Nothing here records, voids or restores a payment; a recorded payout can be
 * corrected (driver pay) with "Correct this payout" (correct_transport_payout).
 *
 * Each row: pay date, who it was paid to (the vendor on the check, never the staff
 * name), the company it was paid FROM, the total, and recorded / voided. Open a row to
 * see its rides (date, resident, the company the cost is booked to, amount). The rides
 * come from the payout's OWN saved snapshot, so a voided payout still shows the rides
 * it covered. A payout with no saved ride list says "ride list not recorded".
 *
 * Fails loudly: if the history cannot be loaded the tab shows a red warning with Retry,
 * never an empty list that would read as "nothing has been paid".
 *
 * Props: llcName(llc_id) -> display name, defaultExpanded (payout ids open at first).
 */
export default function TransportPaidPayouts({ llcName = (id) => id || "", defaultExpanded = [] }) {
  const [open, setOpen] = useState(() => new Set(defaultExpanded));
  const [correcting, setCorrecting] = useState(null);
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: PAID_PAYOUTS_QUERY_KEY,
    queryFn: () => fetchTransportPayoutHistory(),
    retry: 1,
    staleTime: 30 * 1000,
  });

  const toggle = (id) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  if (q.isLoading) return <p className="text-sm text-muted-foreground" data-testid="paid-loading">Loading paid payouts…</p>;

  if (q.isError) {
    return (
      <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 flex items-start gap-2" role="alert" data-testid="paid-error">
        <AlertTriangle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" />
        <div className="text-xs text-red-800 flex-1">
          <span className="font-semibold">Could not load the paid transportation payouts.</span>{" "}
          This is not the same as "nothing has been paid": the list did not load.
          {q.error?.message ? ` (${q.error.message})` : ""}
        </div>
        <Button size="sm" variant="outline" onClick={() => q.refetch()} disabled={q.isFetching}>
          {q.isFetching ? "Retrying…" : "Retry"}
        </Button>
      </div>
    );
  }

  if (q.data && q.data.live === false) {
    return (
      <div className="rounded-lg border bg-muted/30 px-4 py-2 text-xs text-muted-foreground flex items-start gap-2" data-testid="paid-not-live">
        <Info className="w-4 h-4 mt-0.5 shrink-0" />
        The paid-payouts history is not turned on in the database yet. It appears here as soon as the update is applied.
      </div>
    );
  }

  const payouts = q.data?.payouts || [];
  if (payouts.length === 0) {
    return <p className="text-sm text-muted-foreground border rounded-lg p-6 text-center" data-testid="paid-empty">No transportation payouts have been recorded yet.</p>;
  }

  return (
    <div className="space-y-2" data-testid="paid-list">
      <p className="text-xs text-muted-foreground">
        Every transportation payout, newest first. Open a row to see the rides it covered. Voided payouts are greyed out.
      </p>
      {payouts.map((p) => {
        const voided = p.status === "voided";
        const isOpen = open.has(p.payout_id);
        const paidFrom = llcName(p.paying_llc_id) || p.paying_llc_name || p.paying_llc_id || "—";
        return (
          <div key={p.payout_id} className={`rounded-lg border ${voided ? "bg-muted/40 text-muted-foreground" : "bg-card"}`} data-status={p.status}>
            <button
              type="button"
              className="w-full flex items-center gap-3 px-3 py-2 text-left text-sm"
              aria-expanded={isOpen}
              onClick={() => toggle(p.payout_id)}
            >
              {isOpen ? <ChevronDown className="w-4 h-4 shrink-0" /> : <ChevronRight className="w-4 h-4 shrink-0" />}
              <span className="w-28 shrink-0 whitespace-nowrap">{fmtDate(p.pay_date)}</span>
              <span className="flex-1 min-w-0">
                <span className={`font-medium ${voided ? "" : "text-foreground"}`}>{p.payee_name}</span>
                <span className="block text-xs truncate">
                  from {paidFrom}
                  {p.reference ? ` · ${p.reference}` : ""}
                  {" · "}
                  {p.ride_list_recorded
                    ? `${p.ride_count} ride${p.ride_count === 1 ? "" : "s"}`
                    : "ride list not recorded"}
                </span>
              </span>
              {voided
                ? <Badge className="bg-gray-200 text-gray-700 text-xs shrink-0">Voided</Badge>
                : <Badge className="bg-emerald-100 text-emerald-700 text-xs shrink-0">Recorded</Badge>}
              <span className={`w-24 text-right shrink-0 ${voided ? "line-through" : "font-semibold text-foreground"}`}>{USD.format(p.net_amount)}</span>
            </button>

            {isOpen && (
              <div className="border-t px-3 py-2 text-sm" data-testid="paid-rides">
                {voided && (
                  <p className="text-xs mb-2">
                    This payout was voided. The rides below are shown as they were when it was paid; they count as unpaid again unless a newer payout covers them.
                  </p>
                )}
                {!p.ride_list_recorded ? (
                  <p className="text-xs italic">ride list not recorded</p>
                ) : (
                  <div className="divide-y">
                    {p.rides.map((r) => (
                      <div key={r.ride_id} className="flex items-center gap-3 py-1">
                        <span className="w-28 shrink-0 whitespace-nowrap">{fmtDate(r.appointment_date)}</span>
                        <span className="flex-1 min-w-0 truncate">{r.resident_name}</span>
                        <span className="text-xs shrink-0">booked to {llcName(r.cost_llc_id) || r.cost_llc_name || r.cost_llc_id || "—"}</span>
                        <span className="w-24 text-right shrink-0">{USD.format(r.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}
                {!voided && p.ride_list_recorded && (
                  <div className="flex justify-end pt-2">
                    <Button size="sm" variant="outline" onClick={() => setCorrecting(p)}>Correct this payout</Button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      <CorrectTransportPayoutDialog
        open={!!correcting}
        onOpenChange={(v) => { if (!v) setCorrecting(null); }}
        payout={correcting}
        onCorrected={() => {
          queryClient.invalidateQueries({ queryKey: PAID_PAYOUTS_QUERY_KEY });
          queryClient.invalidateQueries({ queryKey: ["transport-payout-rides"] });
          queryClient.invalidateQueries({ queryKey: ["vendor-1099-ytd"] });
        }}
      />
    </div>
  );
}
