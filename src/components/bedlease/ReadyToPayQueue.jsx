import React, { useMemo, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, DollarSign } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { formatServiceMonth } from "@/lib/bedLeasePayoutsDue";
import RecordPayoutModal from "./RecordPayoutModal";
import ResidentNameLabel from "./ResidentNameLabel";
import { PayoutRowActions, PayoutNotesBody } from "./PayoutAdjustControls";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/**
 * "Ready to Pay" queue — every unpaid payout obligation, grouped
 * home → resident → month, showing whether MasterCare has cleared each month.
 *
 * Read-only for display. The ONLY write path is the Record Payout button, which
 * opens RecordPayoutModal → the record_bed_lease_payout RPC. Nothing here
 * touches bed_lease_payout_obligation directly.
 *
 * Two modes:
 *   "ready"  (default) — only MC-cleared months are listed; those are the ones
 *                        we have actually been paid for.
 *   "early"            — awaiting-MasterCare months are listed too, muted, so
 *                        staff can deliberately front a home before MC pays us.
 *
 * @param {Object} queue  buildPayoutQueue() result (built by the page so its
 *                        summary cards read the same numbers)
 * @param {Array} obligations  all obligation rows — handed to the modal so it can
 *                        show every unpaid month for the picked resident
 * @param {(id:string)=>string} residentNameFor
 * @param {(ids:string[])=>void} onRecorded  paid obligations, for optimistic removal
 */
export default function ReadyToPayQueue({ queue, obligations, residentNameFor, onRecorded }) {
  // "ready" = cleared months only (default). "early" = also show awaiting-MC.
  const [mode, setMode] = useState("ready");
  const [collapsedHomes, setCollapsedHomes] = useState({});
  // obligation_id → boolean. Absent means "use the default": cleared months are
  // checked, awaiting-MC months are not. Keyed this way so a refetch (or a mode
  // flip) never clobbers a deliberate check.
  const [checkOverrides, setCheckOverrides] = useState({});
  const [payoutCtx, setPayoutCtx] = useState(null);
  const [notesOpen, setNotesOpen] = useState({});

  const earlyMode = mode === "early";
  const isChecked = (m) => checkOverrides[m.obligation_id] ?? m.cleared;

  // Apply the mode filter, then drop residents/homes left with nothing to show.
  const homes = useMemo(() => {
    if (earlyMode) return queue.homes;
    return queue.homes
      .map((h) => {
        const residents = h.residents
          .map((r) => ({ ...r, months: r.months.filter((m) => m.cleared) }))
          .filter((r) => r.months.length > 0);
        return { ...h, residents };
      })
      .filter((h) => h.residents.length > 0);
  }, [queue.homes, earlyMode]);

  const toggleHome = (fid) =>
    setCollapsedHomes((prev) => ({ ...prev, [fid ?? "unknown"]: !prev[fid ?? "unknown"] }));
  const toggleMonth = (m) =>
    setCheckOverrides((prev) => ({ ...prev, [m.obligation_id]: !isChecked(m) }));

  // Visible + checked months for a resident — what the button pays and totals.
  const selectionFor = (res) => {
    const picked = res.months.filter(isChecked);
    return { ids: picked.map((m) => m.obligation_id), total: picked.reduce((s, m) => s + m.amount, 0) };
  };

  function openRecordPayout(home, res) {
    const { ids } = selectionFor(res);
    setPayoutCtx({
      facilityId: home.facility_id,
      homeName: home.home,
      // The modal lists this home's own unpaid months for the resident and
      // pre-checks the ones selected here.
      obligations: (obligations || []).filter((o) => o.facility_id === home.facility_id),
      initialResidentId: res.resident_id,
      initialSelectedIds: ids,
    });
  }

  // Visible subtotals: in early-pay mode a home/resident row sums every unpaid
  // month, in ready-only mode just the cleared ones it is actually showing.
  const subtotal = (node) => (earlyMode ? node.unpaidTotal : node.readyTotal);

  return (
    <>
      <Card className="mb-4">
        <CardContent className="p-0">
          <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b">
            <div className="flex items-center gap-2 mr-auto">
              <CheckCircle2 className="w-4 h-4 text-amber-600" />
              <p className="text-sm font-semibold">Ready to Pay</p>
            </div>

            {/* Ready-only vs include-early-pay */}
            <div className="inline-flex rounded-md border overflow-hidden text-xs">
              <button
                type="button"
                onClick={() => setMode("ready")}
                className={`px-2.5 py-1 transition-colors ${
                  !earlyMode ? "bg-amber-100 text-amber-900 font-medium" : "hover:bg-accent"
                }`}
              >
                Ready only
              </button>
              <button
                type="button"
                onClick={() => setMode("early")}
                className={`px-2.5 py-1 border-l transition-colors ${
                  earlyMode ? "bg-amber-100 text-amber-900 font-medium" : "hover:bg-accent"
                }`}
              >
                Include early-pay
              </button>
            </div>

            <span className="text-sm font-semibold text-amber-700 shrink-0">
              {usd.format(earlyMode ? queue.unpaidTotal : queue.readyTotal)}
            </span>
          </div>

          {homes.length === 0 ? (
            <p className="text-sm text-muted-foreground p-6 text-center">
              {earlyMode
                ? "No unpaid payout obligations — every home is current. 🎉"
                : "Nothing ready to pay — you're current. 🎉"}
            </p>
          ) : (
            <div className="divide-y">
              {homes.map((home) => {
                const open = !collapsedHomes[home.facility_id ?? "unknown"];
                return (
                  <div key={home.facility_id ?? "unknown"}>
                    {/* Home header */}
                    <button
                      type="button"
                      onClick={() => toggleHome(home.facility_id)}
                      className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-accent/40 transition-colors"
                    >
                      {open ? (
                        <ChevronDown className="w-4 h-4 shrink-0" />
                      ) : (
                        <ChevronRight className="w-4 h-4 shrink-0" />
                      )}
                      <span className="text-sm font-semibold truncate">{home.home}</span>
                      <span className="text-xs text-muted-foreground shrink-0">
                        {home.residents.length} resident{home.residents.length === 1 ? "" : "s"}
                      </span>
                      <span className="ml-auto text-sm font-semibold shrink-0">
                        {usd.format(subtotal(home))}
                      </span>
                    </button>

                    {open && (
                      <div className="px-4 pb-3 pl-10 space-y-2">
                        {home.residents.map((res) => {
                          const { ids, total } = selectionFor(res);
                          return (
                            <div key={res.resident_id} className="rounded-md border">
                              {/* Resident header */}
                              <div className="flex flex-wrap items-center gap-2 px-3 py-2 bg-muted/40 border-b">
                                <ResidentNameLabel id={res.resident_id} name={res.name} className="text-sm font-medium min-w-0 truncate" />
                                {res.discharged && (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] bg-slate-100 text-slate-600 border-slate-300"
                                  >
                                    Discharged
                                  </Badge>
                                )}
                                <span className="text-xs text-muted-foreground">
                                  {res.months.length} month{res.months.length === 1 ? "" : "s"}
                                </span>
                                <span className="ml-auto text-sm font-semibold shrink-0">
                                  {usd.format(subtotal(res))}
                                </span>
                                <Button
                                  size="sm"
                                  className="shrink-0"
                                  disabled={ids.length === 0}
                                  onClick={() => openRecordPayout(home, res)}
                                >
                                  <DollarSign className="w-3.5 h-3.5 mr-1" />
                                  Record Payout
                                  {ids.length > 0 && (
                                    <span className="ml-1 opacity-80">{usd.format(total)}</span>
                                  )}
                                </Button>
                              </div>

                              {/* Months — chronological, checkbox each */}
                              <div className="divide-y">
                                {res.months.map((m) => (
                                  <div key={m.obligation_id}>
                                  <label
                                    className={`flex items-center gap-3 px-3 py-1.5 cursor-pointer hover:bg-accent/40 ${
                                      m.cleared ? "" : "opacity-60"
                                    }`}
                                  >
                                    <Checkbox
                                      checked={isChecked(m)}
                                      onCheckedChange={() => toggleMonth(m)}
                                    />
                                    <span className="text-sm flex-1 min-w-0 truncate">
                                      {formatServiceMonth(m.monthIdx)}
                                    </span>
                                    {m.cleared ? (
                                      <Badge
                                        variant="outline"
                                        className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-200 shrink-0"
                                      >
                                        MC PAID — ready
                                      </Badge>
                                    ) : (
                                      <Badge
                                        variant="outline"
                                        className="text-[10px] bg-gray-100 text-gray-600 border-gray-200 shrink-0"
                                      >
                                        awaiting MC
                                      </Badge>
                                    )}
                                    <span className="text-sm font-medium shrink-0">
                                      {usd.format(m.amount)}
                                    </span>
                                    <PayoutRowActions
                                      obligation={{ id: m.obligation_id, status: m.status, amount_owed: m.amount, notes: m.notes }}
                                      label={`${res.name} — ${formatServiceMonth(m.monthIdx)}`}
                                      notesOpen={!!notesOpen[m.obligation_id]}
                                      onToggleNotes={() => setNotesOpen((p) => ({ ...p, [m.obligation_id]: !p[m.obligation_id] }))}
                                    />
                                  </label>
                                  {notesOpen[m.obligation_id] && (
                                    <div className="px-3 pb-1.5"><PayoutNotesBody notes={m.notes} /></div>
                                  )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {payoutCtx && (
        <RecordPayoutModal
          facilityId={payoutCtx.facilityId}
          homeName={payoutCtx.homeName}
          obligations={payoutCtx.obligations}
          residentNameFor={residentNameFor}
          initialResidentId={payoutCtx.initialResidentId}
          initialSelectedIds={payoutCtx.initialSelectedIds}
          onRecorded={onRecorded}
          onClose={() => setPayoutCtx(null)}
        />
      )}
    </>
  );
}
