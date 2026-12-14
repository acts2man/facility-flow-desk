import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Loader2, AlertTriangle, Search, Ban, Pencil, PlusCircle } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import RecordPaymentDialog from "@/components/payments/RecordPaymentDialog";
import UnreconciledTab from "@/components/payments/UnreconciledTab";
import VoidContractorPaymentDialog from "@/components/payments/VoidContractorPaymentDialog";
import EditContractorPaymentDialog from "@/components/payments/EditContractorPaymentDialog";
import CorrectContractorPaymentDialog from "@/components/payments/CorrectContractorPaymentDialog";
import { canOfferEdit, canOfferCorrect, invalidateAfterPaymentEdit } from "@/lib/paymentEdit";
import {
  getOutstandingPayouts, getPaymentHistory, getLlcs, getUnbackedPaid, getStaffOverrides, getStaffDepositHolders,
  PAYMENT_METHODS, PAYMENT_TYPES, methodLabel, paymentTypeLabel,
} from "@/lib/paymentsData";
import {
  overrideMap, overrideExplanation, llcNamer, homeList, companiesForPeriod,
  depositHolderMap, depositHolderExplanation,
} from "@/lib/paymentDecisions";
import { llcShortName } from "@/lib/llcLabel";
// Every who-is-owed query is keyed under one root; recording a payment
// refreshes the root from the mutation's onSuccess. This screen builds its
// keys from payoutKeys and never invalidates one by name.
import { payoutKeys, invalidatePayoutQueries } from "@/lib/payoutQueries";
import { OverrideNote, DepositHolderNote, DepositHolderBadge } from "@/components/payments/PaymentContextNotes";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-");
  return `${m}/${d}/${y}`;
};

const fmtPeriod = (a, b) => (a && b ? `${fmtDate(a)} – ${fmtDate(b)}` : "No period");

// Pay-method vocabularies differ across the app (staff.payment_method says
// 'live_check', the ledger says 'check'). One label function, so a row and its
// dialog never disagree about how someone is paid.
const prettyStaffMethod = (m) => {
  if (!m) return "—";
  if (m === "live_check") return "Check";
  if (m === "direct_deposit") return "ACH / Direct deposit";
  return methodLabel(m);
};

/**
 * Payments — recording contractor money from the UI instead of by hand.
 *
 * Three tabs:
 *   Outstanding   what is still owed, ALL-TIME, from get_outstanding_payouts.
 *   History       every contractor_payment, newest first, each voidable.
 *   Unreconciled  days marked paid with no payment behind them — the backlog
 *                 left by treating 'paid' as a flag, and the tools to clear it.
 *
 * THE HOUSE RULE, enforced on the Outstanding tab: nobody is payable until
 * every scheduled day of theirs at that company in that period is settled. A
 * row with open days gets a "Not ready" chip naming them and its Record payment
 * button is DISABLED — paying against a period that still has open days is how
 * a worker gets a second check for days that later turn up on a timecard.
 */
export default function Payments() {
  return (
    <PayrollAccessGuard>
      <PaymentsContent />
    </PayrollAccessGuard>
  );
}

const TABS = ["outstanding", "history", "unreconciled"];

function PaymentsContent() {
  // The unbacked-paid alerts link straight here with ?tab=unreconciled, so the
  // person reading "Nina shows 14 paid days with no payment on record" lands on
  // the queue that clears it rather than on Outstanding.
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("tab");
  const tab = TABS.includes(requested) ? requested : "outstanding";
  const setTab = (v) => setSearchParams(v === "outstanding" ? {} : { tab: v }, { replace: true });

  const unreconciledQ = useQuery({
    queryKey: payoutKeys.unbackedPaid(),
    queryFn: () => getUnbackedPaid(),
    staleTime: 60 * 1000,
  });
  const unreconciledCount = (unreconciledQ.data || []).length;

  return (
    <div className="space-y-4 p-4 md:p-6">
      <PageHeader
        title="Payments"
        description="Record what goes out to contractors, and see everything already recorded."
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="outstanding">Outstanding</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
          <TabsTrigger value="unreconciled">
            Unreconciled
            {unreconciledCount > 0 && (
              <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                {unreconciledCount}
              </span>
            )}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="outstanding" className="mt-4"><OutstandingTab /></TabsContent>
        <TabsContent value="history" className="mt-4"><HistoryTab /></TabsContent>
        <TabsContent value="unreconciled" className="mt-4"><UnreconciledTab /></TabsContent>
      </Tabs>
    </div>
  );
}

/* ────────────────────────────── Outstanding ────────────────────────────── */

function OutstandingTab() {
  const [llcFilter, setLlcFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [readyOnly, setReadyOnly] = useState(false);
  const [dialogRow, setDialogRow] = useState(null);
  // Bulk selection, keyed on (staff, llc, period) — the row's natural identity.
  const [selected, setSelected] = useState(() => new Set());
  // The queue a bulk "Record payments" walks, one dialog at a time. Each check
  // carries its own number, so a shared dialog for the whole selection would be
  // a lie about how the money went out.
  const [queue, setQueue] = useState([]);

  const q = useQuery({
    queryKey: payoutKeys.outstanding(),
    queryFn: () => getOutstandingPayouts(),
  });
  const llcQ = useQuery({ queryKey: ["payments-llcs"], queryFn: getLlcs, staleTime: 5 * 60 * 1000 });
  // DEFECT 4 — who carries a paying-company override, from staff directly.
  const overridesQ = useQuery({ queryKey: ["staff-overrides"], queryFn: getStaffOverrides, staleTime: 5 * 60 * 1000 });
  const overrides = useMemo(() => overrideMap(overridesQ.data || []), [overridesQ.data]);
  const llcNameFor = useMemo(() => llcNamer(llcQ.data || []), [llcQ.data]);
  // Deposit into another person's account — whose bank account to pay.
  const depositQ = useQuery({ queryKey: ["staff-deposit-holders"], queryFn: () => getStaffDepositHolders(), staleTime: 5 * 60 * 1000 });
  const depositHolders = useMemo(() => depositHolderMap(depositQ.data || []), [depositQ.data]);
  // DEFECT 3 — the payments already recorded, so a worker whose OTHER company
  // has already paid still shows as owed two payments, one of them done. The
  // same read the History tab makes, shared through the query cache.
  const historyQ = useQuery({ queryKey: payoutKeys.history(), queryFn: () => getPaymentHistory() });

  const rows = q.data || [];
  const keyOf = (r) => `${r.staff_id}|${r.llc_id}|${r.period_start}`;
  const isReady = (r) => (Number(r.days_unsettled) || 0) === 0;
  const companiesFor = (r) => companiesForPeriod({
    outstanding: rows, payments: historyQ.data || [],
    staffId: r.staff_id, periodStart: r.period_start, periodEnd: r.period_end, currentLlcId: r.llc_id,
  });

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (llcFilter !== "all" && r.llc_id !== llcFilter) return false;
      if (term && !(r.worker || "").toLowerCase().includes(term)) return false;
      if (readyOnly && !isReady(r)) return false;
      return true;
    });
  }, [rows, llcFilter, search, readyOnly]);

  // Grouped by paying LLC, named in full. A bare LLC-0005 never reaches the
  // screen — the operator thinks in company names.
  const groups = useMemo(() => {
    const map = new Map();
    filtered.forEach((r) => {
      if (!map.has(r.llc_id)) map.set(r.llc_id, { llcId: r.llc_id, name: r.llc_name || r.llc_id, list: [] });
      map.get(r.llc_id).list.push(r);
    });
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [filtered]);

  const grandNet = filtered.reduce((s, r) => s + (Number(r.est_net) || 0), 0);
  const notReady = filtered.filter((r) => !isReady(r)).length;

  // Only ready rows are ever selectable, so a bulk action cannot reach a row
  // whose own button is disabled.
  const selectableKeys = useMemo(
    () => filtered.filter(isReady).map(keyOf), [filtered],
  );
  const selectedRows = useMemo(
    () => filtered.filter((r) => selected.has(keyOf(r)) && isReady(r)), [filtered, selected],
  );

  const toggle = (r) => setSelected((prev) => {
    const next = new Set(prev);
    const k = keyOf(r);
    if (next.has(k)) next.delete(k); else next.add(k);
    return next;
  });

  // Advance the bulk queue: the dialog that just recorded closes, the next
  // row's opens. Cancelling drops the whole queue rather than silently walking
  // on to someone else's payment.
  //
  // No invalidation here. The record mutation's onSuccess has already refetched
  // this list (and every other who-is-owed screen) by the time onRecorded
  // fires — see src/hooks/usePayoutMutations.js. Keeping a second, hand-kept
  // list of keys in this handler is exactly what went stale before.
  const activeRow = dialogRow || queue[0] || null;
  const closeDialog = () => { setDialogRow(null); setQueue([]); };
  const afterRecorded = () => {
    setSelected(new Set());
    setQueue((rest) => rest.slice(1));
  };

  if (q.isLoading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading what is still owed…
      </div>
    );
  }
  if (q.error) {
    return (
      <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
        Failed to load outstanding payouts: {q.error.message || String(q.error)}
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={150}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <Label className="text-xs">Company</Label>
            <Select value={llcFilter} onValueChange={setLlcFilter}>
              <SelectTrigger className="w-[240px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All companies</SelectItem>
                {(llcQ.data || []).map((l) => (
                  <SelectItem key={l.llc_id} value={l.llc_id}>{llcShortName(l)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Worker</Label>
            <div className="relative">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="w-[220px] pl-8"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search a name…"
              />
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2 pb-2 text-sm">
            <Checkbox checked={readyOnly} onCheckedChange={(v) => setReadyOnly(!!v)} />
            Ready to pay only
          </label>
          {selectedRows.length > 0 && (
            <Button className="ml-auto" onClick={() => setQueue(selectedRows)}>
              Record payments ({selectedRows.length})
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>
            {filtered.length} outstanding payout{filtered.length === 1 ? "" : "s"} ·{" "}
            <span className="font-semibold text-foreground">{money(grandNet)}</span> estimated
          </span>
          {notReady > 0 && (
            <span className="flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5" />
              {notReady} not ready — open scheduled days
            </span>
          )}
        </div>

        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-muted/60 text-left">
                <th className="w-8 p-2">
                  <Checkbox
                    checked={selectableKeys.length > 0 && selectedRows.length === selectableKeys.length}
                    onCheckedChange={(on) => setSelected(on ? new Set(selectableKeys) : new Set())}
                    aria-label="Select every ready row"
                  />
                </th>
                <th className="p-2">Worker</th>
                <th className="p-2">Worked At</th>
                <th className="p-2">Period</th>
                <th className="p-2 text-right">Days</th>
                <th className="p-2 text-right">Rate</th>
                <th className="p-2 text-right">Gross</th>
                <th className="p-2 text-right">Adjustments</th>
                <th className="p-2 text-right">Advance</th>
                <th className="p-2 text-right">Est. Net</th>
                <th className="p-2">Method</th>
                <th className="p-2">Status</th>
                <th className="p-2" />
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <React.Fragment key={g.llcId}>
                  <tr className="bg-muted/40">
                    <td colSpan={13} className="p-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {g.name}
                    </td>
                  </tr>
                  {g.list.map((r) => {
                    const ready = isReady(r);
                    const k = keyOf(r);
                    return (
                      <tr key={k} className="border-t border-border">
                        <td className="p-2">
                          <Checkbox
                            checked={selected.has(k)}
                            disabled={!ready}
                            onCheckedChange={() => toggle(r)}
                            aria-label={`Select ${r.worker}`}
                          />
                        </td>
                        <td className="p-2">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="font-medium">{r.worker}</span>
                            <DepositHolderBadge info={depositHolders.get(r.staff_id)} />
                          </div>
                          {(() => {
                            const d = depositHolders.get(r.staff_id);
                            if (!d) return null;
                            return (
                              <div className="mt-0.5 max-w-xs">
                                <DepositHolderNote compact text={depositHolderExplanation({
                                  workerName: r.worker, holderName: d.holderName, last4: d.last4, note: d.note,
                                })} />
                              </div>
                            );
                          })()}
                          {(() => {
                            const c = companiesFor(r);
                            if (!c.multi) return null;
                            return (
                              <div className="mt-0.5 max-w-xs text-xs font-medium text-sky-800 dark:text-sky-300">
                                Paid by {c.companies.length} companies this period —{" "}
                                {c.others.map((o) => `${o.name}: ${o.recorded.length > 0
                                  ? `recorded ${money(o.recorded.reduce((s2, p) => s2 + p.net, 0))} on ${fmtDate(o.recorded[0].payDate)}`
                                  : "NOT yet recorded"}`).join("; ")}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="p-2">
                          <div>{r.worked_at || "—"}</div>
                          {overrides.get(r.staff_id) === r.llc_id && (
                            <div className="mt-0.5 max-w-xs">
                              <OverrideNote compact text={overrideExplanation({
                                workerName: r.worker, overrideLlcId: r.llc_id,
                                llcLabelFor: llcNameFor, homes: homeList(r.worked_at),
                              })} />
                            </div>
                          )}
                        </td>
                        <td className="p-2 whitespace-nowrap">{fmtPeriod(r.period_start, r.period_end)}</td>
                        <td className="p-2 text-right tabular-nums">{r.days ?? 0}</td>
                        <td className="p-2 text-right tabular-nums">{r.rate == null ? "—" : money(r.rate)}</td>
                        <td className="p-2 text-right tabular-nums">{money(r.gross)}</td>
                        <td className="p-2 text-right tabular-nums">{money(r.unapplied_adjustments)}</td>
                        <td className="p-2 text-right tabular-nums">
                          {Number(r.open_loan_installment) ? `−${money(r.open_loan_installment)}` : "—"}
                        </td>
                        <td className="p-2 text-right font-medium tabular-nums">{money(r.est_net)}</td>
                        <td className="p-2 whitespace-nowrap">{prettyStaffMethod(r.payment_method)}</td>
                        <td className="p-2">
                          {ready ? (
                            <span className="inline-flex items-center rounded border border-green-300 bg-green-100 px-1.5 py-0.5 text-[10px] font-semibold text-green-800 dark:bg-green-950 dark:text-green-300">
                              Ready
                            </span>
                          ) : (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className="inline-flex cursor-help items-center rounded border border-amber-400 bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-300">
                                  Not ready
                                </span>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-xs">
                                <p className="font-semibold">
                                  {r.days_unsettled} scheduled day
                                  {r.days_unsettled === 1 ? "" : "s"} with no approved timecard:
                                </p>
                                <p>{(r.unsettled_dates || []).map(fmtDate).join(", ") || "—"}</p>
                                <p className="mt-1">
                                  Settle every scheduled day at this company before paying the period.
                                </p>
                              </TooltipContent>
                            </Tooltip>
                          )}
                          {r.ach_status && r.ach_status !== "approved" && (
                            <span className="ml-1 text-[10px] text-muted-foreground">ACH {r.ach_status}</span>
                          )}
                        </td>
                        <td className="p-2 text-right">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!ready}
                            onClick={() => setDialogRow(r)}
                          >
                            Record payment
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </React.Fragment>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={13} className="p-6 text-center text-muted-foreground">
                    {rows.length === 0
                      ? "Nothing outstanding — every approved day and adjustment has been paid."
                      : "No rows match the current filters."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {activeRow && (
          <RecordPaymentDialog
            key={keyOf(activeRow)}
            row={activeRow}
            onClose={closeDialog}
            onRecorded={afterRecorded}
          />
        )}
      </div>
    </TooltipProvider>
  );
}

/* ─────────────────────────────── History ───────────────────────────────── */

function HistoryTab() {
  const qc = useQueryClient();
  const [llcFilter, setLlcFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [methodFilter, setMethodFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [voiding, setVoiding] = useState(null);
  const [editing, setEditing] = useState(null);
  const [correcting, setCorrecting] = useState(null);

  const q = useQuery({ queryKey: payoutKeys.history(), queryFn: () => getPaymentHistory() });
  const llcQ = useQuery({ queryKey: ["payments-llcs"], queryFn: getLlcs, staleTime: 5 * 60 * 1000 });

  const rows = q.data || [];
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (llcFilter !== "all" && r.llc_id !== llcFilter) return false;
      if (methodFilter !== "all" && r.method !== methodFilter) return false;
      if (typeFilter !== "all" && r.payment_type !== typeFilter) return false;
      if (term && !(r.worker || "").toLowerCase().includes(term)) return false;
      // Pay dates are DATE columns carried as 'YYYY-MM-DD', which compares
      // correctly as text. No Date object is built, so no UTC shift.
      if (from && (r.pay_date || "") < from) return false;
      if (to && (r.pay_date || "") > to) return false;
      return true;
    });
  }, [rows, llcFilter, methodFilter, typeFilter, search, from, to]);

  const total = filtered
    .filter((r) => r.status !== "voided")
    .reduce((s, r) => s + (Number(r.net_amount) || 0), 0);

  if (q.isLoading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading payment history…
      </div>
    );
  }
  if (q.error) {
    return (
      <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
        Failed to load payment history: {q.error.message || String(q.error)}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label className="text-xs">Company</Label>
          <Select value={llcFilter} onValueChange={setLlcFilter}>
            <SelectTrigger className="w-[200px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All companies</SelectItem>
              {(llcQ.data || []).map((l) => (
                <SelectItem key={l.llc_id} value={l.llc_id}>{llcShortName(l)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs">Worker</Label>
          <Input
            className="w-[180px]"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search a name…"
          />
        </div>
        <div>
          <Label className="text-xs">Method</Label>
          <Select value={methodFilter} onValueChange={setMethodFilter}>
            <SelectTrigger className="w-[170px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All methods</SelectItem>
              {PAYMENT_METHODS.map((m) => (
                <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs">Type</Label>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-[190px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              {PAYMENT_TYPES.map((t) => (
                <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs">Paid from</Label>
          <Input type="date" className="w-[150px]" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <Label className="text-xs">to</Label>
          <Input type="date" className="w-[150px]" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>

      <div className="text-sm text-muted-foreground">
        {filtered.length} payment{filtered.length === 1 ? "" : "s"} ·{" "}
        <span className="font-semibold text-foreground">{money(total)}</span> (voided rows excluded)
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-muted/60 text-left">
              <th className="p-2">Pay date</th>
              <th className="p-2">Worker</th>
              <th className="p-2">Company</th>
              <th className="p-2">Period</th>
              <th className="p-2">Method + reference</th>
              <th className="p-2">Type</th>
              <th className="p-2 text-right">Net</th>
              <th className="p-2">Source</th>
              <th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => {
              const voided = r.status === "voided";
              return (
                <tr key={r.id} className={`border-t border-border ${voided ? "text-muted-foreground" : ""}`}>
                  <td className="p-2 whitespace-nowrap">{fmtDate(r.pay_date)}</td>
                  <td className="p-2 font-medium">{r.worker}</td>
                  <td className="p-2">{r.llcName}</td>
                  <td className="p-2 whitespace-nowrap">{fmtPeriod(r.period_start, r.period_end)}</td>
                  <td className="p-2">
                    {methodLabel(r.method)}
                    {r.reference && <span className="ml-1 text-muted-foreground">{r.reference}</span>}
                  </td>
                  <td className="p-2">
                    {paymentTypeLabel(r.payment_type)}
                    {!r.taxable_1099 && (
                      <span className="ml-1 rounded border border-border px-1 text-[10px]">not 1099</span>
                    )}
                  </td>
                  <td className={`p-2 text-right tabular-nums ${voided ? "line-through" : "font-medium"}`}>
                    {money(r.net_amount)}
                  </td>
                  <td className="p-2 text-xs text-muted-foreground">{r.source}</td>
                  <td className="p-2 text-right">
                    {voided ? (
                      <span className="text-xs font-medium">Voided</span>
                    ) : (
                      <>
                        {canOfferEdit(r) && (
                          <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>
                            <Pencil className="mr-1 h-3.5 w-3.5" /> Edit
                          </Button>
                        )}
                        {canOfferCorrect(r) && (
                          <Button size="sm" variant="ghost" onClick={() => setCorrecting(r)}>
                            <PlusCircle className="mr-1 h-3.5 w-3.5" /> Correct amount
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => setVoiding(r)}>
                          <Ban className="mr-1 h-3.5 w-3.5" /> Void
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={9} className="p-6 text-center text-muted-foreground">
                  {rows.length === 0 ? "No payments recorded yet." : "No payments match the current filters."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {editing && (
        <EditContractorPaymentDialog
          payment={editing}
          onClose={() => setEditing(null)}
          // Method / number / date changed: refresh the payout lists and the Check Register.
          onDone={() => invalidateAfterPaymentEdit(qc)}
        />
      )}

      {correcting && (
        <CorrectContractorPaymentDialog
          payment={correcting}
          onClose={() => setCorrecting(null)}
          // Amount, days, check and notes all changed: refresh the payout lists and the Check Register.
          onDone={() => invalidateAfterPaymentEdit(qc)}
        />
      )}

      {voiding && (
        <VoidContractorPaymentDialog
          payment={voiding}
          onClose={() => setVoiding(null)}
          // A void puts the days back on the owed lists — every one of them.
          onDone={() => invalidatePayoutQueries(qc)}
        />
      )}
    </div>
  );
}
