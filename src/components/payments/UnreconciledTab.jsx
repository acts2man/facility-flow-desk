import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, AlertTriangle, Search, Upload, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import RecordPaymentDialog from "@/components/payments/RecordPaymentDialog";
import RevertToApprovedDialog from "@/components/payments/RevertToApprovedDialog";
import ImportPaymentsCsvDialog from "@/components/payments/ImportPaymentsCsvDialog";
import { payoutKeys, invalidatePayoutQueries } from "@/lib/payoutQueries";
import { getUnbackedPaid, revertUnbackedPaid, getLlcs } from "@/lib/paymentsData";
import { llcShortName } from "@/lib/llcLabel";

const money = (v) =>
  `$${(Number(v) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-");
  return `${m}/${d}/${y}`;
};

const keyOf = (g) => `${g.staff_id}|${g.llc_id}|${g.period_start}`;

// The reason stamped on the timecards when the days are returned to approved
// purely so a located payment can be recorded against them. It is not an
// operator decision, so it does not ask for typed text — but it still has to
// say something true on the timecard, because every revert writes its reason.
const RECORD_REVERT_REASON =
  "Returned to approved so the payment found for this period could be recorded against these days (Payments · Unreconciled).";

/**
 * Unreconciled — paid days with no payment behind them.
 *
 * This is the backlog left by marking timecards 'paid' as a flag: the money was
 * never recorded, so the people are invisible to every screen that shows what
 * is owed, and the ledger cannot produce a 1099 for work that was really done.
 *
 * Two ways out of each row, and they are opposites:
 *   Record the payment    the money DID go out — find it in the bank statement
 *                         and record it, which backs the days properly.
 *   Revert to approved    it did NOT — the days go back to owed.
 *
 * WHY "Record the payment" REVERTS FIRST: record_contractor_payment settles the
 * approved days for a period, which is correct everywhere else in this screen
 * but means it would cover nothing at all for a row that is already sitting at
 * 'paid'. So the days are returned to approved and the dialog then settles them
 * for real. If the operator abandons the dialog the days stay approved — which
 * is the truthful state for days with no payment on record, and they simply
 * reappear on Outstanding.
 */
export default function UnreconciledTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [llcFilter, setLlcFilter] = useState("all");
  const [periodFilter, setPeriodFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [revertRow, setRevertRow] = useState(null);
  const [recordRow, setRecordRow] = useState(null);
  const [confirmRecord, setConfirmRecord] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const [importing, setImporting] = useState(false);

  const q = useQuery({ queryKey: payoutKeys.unbackedPaid(), queryFn: () => getUnbackedPaid() });
  const llcQ = useQuery({ queryKey: ["payments-llcs"], queryFn: getLlcs, staleTime: 5 * 60 * 1000 });

  const rows = q.data || [];

  const periods = useMemo(() => {
    const seen = new Map();
    rows.forEach((r) => {
      if (!seen.has(r.period_start)) seen.set(r.period_start, r);
    });
    return [...seen.values()].sort((a, b) => String(b.period_start).localeCompare(String(a.period_start)));
  }, [rows]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (llcFilter !== "all" && r.llc_id !== llcFilter) return false;
      if (periodFilter !== "all" && r.period_start !== periodFilter) return false;
      if (term && !(r.worker || "").toLowerCase().includes(term)) return false;
      return true;
    });
  }, [rows, llcFilter, periodFilter, search]);

  // Grouped by paying company and named in full, with a running total per
  // company — the whole point of the header row. One company being $50k deep
  // has to be obvious without adding anything up.
  const groups = useMemo(() => {
    const map = new Map();
    filtered.forEach((r) => {
      if (!map.has(r.llc_id)) {
        map.set(r.llc_id, { llcId: r.llc_id, name: r.llc_name || r.llc_id, list: [], total: 0, days: 0 });
      }
      const g = map.get(r.llc_id);
      g.list.push(r);
      g.total += Number(r.estimated) || 0;
      g.days += Number(r.days_count) || 0;
    });
    // Biggest exposure first, and largest row first inside each company: the
    // order the backlog gets worked in.
    return [...map.values()]
      .map((g) => ({ ...g, list: g.list.sort((a, b) => (Number(b.estimated) || 0) - (Number(a.estimated) || 0)) }))
      .sort((a, b) => b.total - a.total);
  }, [filtered]);

  const grandTotal = filtered.reduce((s, r) => s + (Number(r.estimated) || 0), 0);

  // For the writes that are NOT a payment (a revert to approved). Recording a
  // payment — from the dialog or the CSV import — refreshes the same root from
  // the mutation side (src/hooks/usePayoutMutations.js, ImportPaymentsCsvDialog).
  const refresh = () => invalidatePayoutQueries(qc);

  // Return the days to approved, then hand the group to RecordPaymentDialog,
  // which settles them for real against the payment being recorded.
  async function prepareAndRecord(group) {
    setPreparing(true);
    try {
      const res = await revertUnbackedPaid(group.timecard_ids, RECORD_REVERT_REASON, { dryRun: false });
      if (!res?.ok) {
        toast({
          variant: "destructive",
          title: "Could not prepare these days",
          description: res?.error || "The days could not be returned to approved.",
        });
        return;
      }
      setConfirmRecord(null);
      setRecordRow({
        staff_id: group.staff_id,
        worker: group.worker,
        llc_id: group.llc_id,
        llc_name: group.llc_name,
        period_start: group.period_start,
        period_end: group.period_end,
        gross: group.estimated,
        payment_method: group.payment_method,
      });
      refresh();
    } catch (e) {
      toast({ variant: "destructive", title: "Could not prepare these days", description: e?.message || String(e) });
    } finally {
      setPreparing(false);
    }
  }

  if (q.isLoading) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading paid days with no payment on record…
      </div>
    );
  }
  if (q.error) {
    return (
      <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
        Failed to load unreconciled days: {q.error.message || String(q.error)}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-semibold">These days say they were paid, but no payment was ever recorded.</div>
            <div className="mt-1">
              Nobody in this list shows as owed on any other screen, which is how a
              caregiver can go weeks without being paid and without anyone noticing.
              Find each payment in the bank statement and record it, or send the days
              back to approved because no payment was made.
            </div>
          </div>
        </div>
      </div>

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
          <Label className="text-xs">Pay period</Label>
          <Select value={periodFilter} onValueChange={setPeriodFilter}>
            <SelectTrigger className="w-[220px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All periods</SelectItem>
              {periods.map((p) => (
                <SelectItem key={p.period_start} value={p.period_start}>
                  {fmtDate(p.period_start)} – {fmtDate(p.period_end)}
                </SelectItem>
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
        <Button variant="outline" className="ml-auto" onClick={() => setImporting(true)}>
          <Upload className="mr-2 h-4 w-4" />
          Import payments from CSV
        </Button>
      </div>

      <div className="text-sm text-muted-foreground">
        {filtered.length} person-period{filtered.length === 1 ? "" : "s"} ·{" "}
        <span className="font-semibold text-foreground">{money(grandTotal)}</span> estimated,
        unaccounted for
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-muted/60 text-left">
              <th className="p-2">Worker</th>
              <th className="p-2">Period</th>
              <th className="p-2 text-right">Days</th>
              <th className="p-2 text-right">Rate</th>
              <th className="p-2 text-right">Estimated</th>
              <th className="p-2">Marked paid</th>
              <th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <React.Fragment key={g.llcId}>
                <tr className="bg-muted/40">
                  <td colSpan={5} className="p-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {g.name}
                  </td>
                  <td colSpan={2} className="p-2 text-right text-xs font-semibold text-foreground">
                    {money(g.total)} across {g.list.length} person-period{g.list.length === 1 ? "" : "s"}
                  </td>
                </tr>
                {g.list.map((r) => (
                  <tr key={keyOf(r)} className="border-t border-border hover:bg-muted/30">
                    <td className="p-2 font-medium">{r.worker}</td>
                    <td className="p-2 whitespace-nowrap">
                      {fmtDate(r.period_start)} – {fmtDate(r.period_end)}
                    </td>
                    <td className="p-2 text-right">{r.days_count}</td>
                    <td className="p-2 text-right">{r.rate ? money(r.rate) : "—"}</td>
                    <td className="p-2 text-right font-semibold">{money(r.estimated)}</td>
                    <td className="p-2 whitespace-nowrap text-muted-foreground">{fmtDate(r.marked_paid_on)}</td>
                    <td className="p-2">
                      <div className="flex justify-end gap-2">
                        <Button size="sm" onClick={() => setConfirmRecord(r)}>
                          Record the payment
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setRevertRow(r)}>
                          <Undo2 className="mr-1 h-3.5 w-3.5" />
                          Revert to approved
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </React.Fragment>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={7} className="p-6 text-center text-muted-foreground">
                  Nothing unreconciled here. Every paid day in this view has a payment behind it.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {confirmRecord && (
        <Dialog open onOpenChange={(open) => { if (!open) setConfirmRecord(null); }}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>Record the payment for {confirmRecord.worker}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3 text-sm">
              <p>
                These {confirmRecord.days_count} day
                {confirmRecord.days_count === 1 ? "" : "s"} at {confirmRecord.llc_name} will be
                returned to <strong>approved</strong> first, so the payment you record can
                actually settle them.
              </p>
              <p className="text-muted-foreground">
                The payment dialog opens next, prefilled. If you close it without recording
                anything, the days stay approved and show as owed — which is the truth for
                days with no payment on record.
              </p>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmRecord(null)} disabled={preparing}>
                Cancel
              </Button>
              <Button onClick={() => prepareAndRecord(confirmRecord)} disabled={preparing}>
                {preparing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Continue
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {recordRow && (
        <RecordPaymentDialog
          row={recordRow}
          onClose={() => setRecordRow(null)}
          // Already refetched by the mutation's onSuccess.
          onRecorded={() => setRecordRow(null)}
        />
      )}

      {revertRow && (
        <RevertToApprovedDialog
          group={revertRow}
          onClose={() => setRevertRow(null)}
          onDone={refresh}
        />
      )}

      {importing && (
        <ImportPaymentsCsvDialog
          groups={rows}
          onClose={() => setImporting(false)}
        />
      )}
    </div>
  );
}
