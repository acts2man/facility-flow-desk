import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { AlertCircle, AlertTriangle, DollarSign } from "lucide-react";
import { Button } from "@/components/ui/button";
import RecordPayoutModal from "./RecordPayoutModal";
import ResidentNameLabel from "./ResidentNameLabel";
import { PayoutRowActions, PayoutNotesBody } from "./PayoutAdjustControls";
import { buildPayoutsDueRows, payoutDueAlertFilter } from "@/lib/bedLeasePayoutsDue";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

// Shared query key so any component that records a payout can refresh the panel.
export const PAYOUTS_DUE_ALERTS_KEY = ["bl-payouts-due-alerts"];

/**
 * "Payouts Due" — the on-page surface for the bed-lease payout alerts that
 * already fire into the global notification badge and the Exec task list. Shows
 * every open `bed_lease_payout_due` system_alert so staff working the Bed Lease
 * screen see them in context.
 *
 * Read-only: the panel never resolves an alert. `sweep_bed_lease_payout_alerts`
 * does that on its next daily run; until then a recorded payout drops off the
 * list because the obligation reads back `status='paid'` (and immediately, via
 * the optimistic `paidNow` set).
 */
export default function PayoutsDuePanel({ obligations, residentNameFor, homeNameFor }) {
  const { data: alerts = [] } = useQuery({
    queryKey: PAYOUTS_DUE_ALERTS_KEY,
    queryFn: () => base44.entities.SystemAlert.filter(payoutDueAlertFilter(), "-triggered_at", 200),
    staleTime: 30_000,
  });

  // Obligations paid from this panel — removed before the refetch lands.
  const [paidNow, setPaidNow] = useState([]);
  const [payoutCtx, setPayoutCtx] = useState(null);
  const [notesOpen, setNotesOpen] = useState({});

  const { rows, hasCritical, count } = useMemo(
    () => buildPayoutsDueRows(alerts, obligations, {
      dismissedObligationIds: paidNow,
      residentNameFor,
      homeNameFor,
    }),
    [alerts, obligations, paidNow, residentNameFor, homeNameFor],
  );

  if (count === 0) return null;

  // `divide` is separate from `border`: divide-y colors come from divide-*, not
  // from an inherited border-color on the wrapper.
  const accent = hasCritical
    ? { border: "border-red-300", divide: "divide-red-200", bg: "bg-red-50", text: "text-red-900", icon: "text-red-500" }
    : { border: "border-amber-300", divide: "divide-amber-200", bg: "bg-amber-50", text: "text-amber-900", icon: "text-amber-500" };
  const Icon = hasCritical ? AlertCircle : AlertTriangle;

  function openRecordPayout(row) {
    setPayoutCtx({
      facilityId: row.facilityId,
      homeName: row.homeName,
      obligationId: row.obligationId,
      // Same shape the dashboard's Ready-to-Pay rows pass: the home's own
      // obligations, with this one pre-checked.
      obligations: (obligations || []).filter(o => o.facility_id === row.facilityId),
      initialResidentId: row.residentId || "",
      initialSelectedIds: row.obligationId ? [row.obligationId] : [],
    });
  }

  return (
    <>
      <div className={`border rounded-lg mb-4 overflow-hidden ${accent.border} ${accent.bg} ${accent.text}`}>
        <div className={`flex items-center gap-2 px-4 py-2.5 border-b ${accent.border}`}>
          <Icon className={`w-4 h-4 shrink-0 ${accent.icon}`} />
          <p className="text-sm font-semibold">
            {count} payout{count === 1 ? "" : "s"} need{count === 1 ? "s" : ""} attention
          </p>
          <span className="text-xs opacity-75 ml-auto">
            {hasCritical ? "Overdue payouts are past their service month" : "Due this month"}
          </span>
        </div>

        <div className={`divide-y ${accent.divide}`}>
          {rows.map(row => (
            <div key={row.id} className="px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span
                className={`text-[10px] font-bold uppercase tracking-wide rounded px-1.5 py-0.5 border shrink-0 ${
                  row.overdue
                    ? "bg-red-100 text-red-800 border-red-300"
                    : "bg-amber-100 text-amber-800 border-amber-300"
                }`}
              >
                {row.overdue ? "Overdue" : "Due"}
              </span>

              {row.hasObligation ? (
                <span className="text-sm min-w-0 flex-1 truncate">
                  <ResidentNameLabel id={row.residentId} name={row.residentName} className="font-medium" />
                  <span className="opacity-60 mx-1.5">—</span>{row.monthLabel}
                  <span className="opacity-60 mx-1.5">—</span>
                  <span className="font-semibold">{usd.format(row.amount || 0)}</span>
                  <span className="opacity-60 mx-1.5">—</span>{row.homeName}
                </span>
              ) : (
                // Obligation not in the loaded set — fall back to the alert's own title.
                <span className="text-sm min-w-0 flex-1 truncate">{row.title}</span>
              )}

              <Button
                size="sm"
                variant="outline"
                className="shrink-0 bg-white"
                onClick={() => openRecordPayout(row)}
                disabled={!row.facilityId}
              >
                <DollarSign className="w-3.5 h-3.5 mr-1" /> Record Payout
              </Button>
              {row.obligation && (
                <PayoutRowActions
                  obligation={row.obligation}
                  label={`${row.residentName} — ${row.monthLabel}`}
                  notesOpen={!!notesOpen[row.id]}
                  onToggleNotes={() => setNotesOpen(p => ({ ...p, [row.id]: !p[row.id] }))}
                />
              )}
            </div>
            {notesOpen[row.id] && row.obligation && <PayoutNotesBody notes={row.obligation.notes} />}
            </div>
          ))}
        </div>
      </div>

      {payoutCtx && (
        <RecordPayoutModal
          facilityId={payoutCtx.facilityId}
          homeName={payoutCtx.homeName}
          obligations={payoutCtx.obligations}
          residentNameFor={residentNameFor}
          initialResidentId={payoutCtx.initialResidentId}
          initialSelectedIds={payoutCtx.initialSelectedIds}
          onRecorded={(recordedIds) => setPaidNow(prev => [...prev, ...recordedIds])}
          onClose={() => setPayoutCtx(null)}
        />
      )}
    </>
  );
}
