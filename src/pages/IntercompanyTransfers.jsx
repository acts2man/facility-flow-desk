import { listAll } from "@/lib/paginatedFetch";
import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { ArrowLeftRight, Download, Loader2, CheckCircle2, XCircle, Plus, Truck, Pencil, Layers, ChevronDown, ChevronRight, Undo2, Hourglass, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import { confirmIntercompanyTransfer, cancelIntercompanyTransfer, markIntercompanyTransferInTransit, moveIntercompanyTransferBackToPending, setIntercompanyPayeeWait, splitAndMarkIntercompanyTransferInTransit } from "@/lib/intercompanyTransfer";
import { invoiceBalanceCap, isTransferOverCap } from "@/lib/intercompanyTransferCap";
import { exportCSV } from "@/lib/reportExporters";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ALL, filterByCompany, companyOptions, sortTransfers, nextSort, defaultSplitParts, splitProblem, DAILY_BANK_LIMIT } from "@/lib/intercompanyTransferList";
import { buildUserNameByEmail } from "@/lib/userDisplay";
import IntercompanyTransferDialog from "@/components/billing/IntercompanyTransferDialog";

const fmt = (n) => `$${Number(n || 0).toFixed(2)}`;
const fmtDate = (d) => { try { return d ? format(parseISO(d), "MMM d, yyyy") : "—"; } catch { return d || "—"; } };
const fmtDateTime = (d) => { try { return d ? format(parseISO(d), "MMM d, yyyy h:mm a") : "—"; } catch { return d || "—"; } };

// Layout helpers (#349 follow-up): keep the tables inside the container so the
// shadcn <Table> overflow-auto wrapper never has to scroll horizontally.
// Trim the cell padding a touch, let the Reference string wrap on its natural
// break points, and truncate free-text Reason with a hover tooltip.
const compactCols = "[&_th]:px-1.5 [&_td]:px-1.5";
const refCell = "text-xs text-muted-foreground break-words max-w-[180px]";
const reasonCell = "text-xs text-muted-foreground max-w-[220px] truncate";
// Wide free-text columns (Resident, Created by): let long names wrap instead of
// forcing the table wider than its card. Short values (Amount, Expected By,
// Started) stay nowrap — they never overflow and read better on one line.
const wrapCell = "text-sm break-words";
const nowrapCell = "text-sm whitespace-nowrap";

// From → To (#-ict-overflow): the single biggest space saver. Stack the two LLC
// names vertically — source, a ↓ on its own line, destination — and let each
// name wrap. Shared by all four tabs so every table gets the same narrow column.
// align-top on the row keeps the stacked cell lined up with its neighbors.
function FromToCell({ from, to }) {
  return (
    <div className="text-sm leading-tight max-w-[180px]">
      <div className="font-medium break-words">{from}</div>
      <div className="text-muted-foreground text-xs" aria-hidden="true">↓</div>
      <div className="font-medium break-words">{to}</div>
    </div>
  );
}

// Clickable column heading: click to sort, click again to flip.
function SortHead({ label, k, sort, onSort, className }) {
  const active = sort?.key === k;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead className={className} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort(k)} className="inline-flex items-center gap-1 hover:text-foreground">
        {label}
        <Icon className={`w-3 h-3 ${active ? "text-foreground" : "opacity-40"}`} />
      </button>
    </TableHead>
  );
}

// The From → To column: two sort buttons, one per side.
function FromToSortHead({ sort, onSort }) {
  return (
    <TableHead>
      <span className="inline-flex items-center gap-1">
        <SortButton label="From" k="from" sort={sort} onSort={onSort} />
        <span aria-hidden="true">→</span>
        <SortButton label="To" k="to" sort={sort} onSort={onSort} />
      </span>
    </TableHead>
  );
}
function SortButton({ label, k, sort, onSort }) {
  const active = sort?.key === k;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button type="button" onClick={() => onSort(k)} className="inline-flex items-center gap-1 hover:text-foreground">
      {label}
      <Icon className={`w-3 h-3 ${active ? "text-foreground" : "opacity-40"}`} />
    </button>
  );
}

export default function IntercompanyTransfers() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [newOpen, setNewOpen] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState("");
  const [markTarget, setMarkTarget] = useState(null);
  const [startedDate, setStartedDate] = useState("");
  const [expectedHit, setExpectedHit] = useState("");
  // "More than one deposit": the parts the transfer is sent in ([] = one deposit).
  const [splitParts, setSplitParts] = useState([]);
  // Balance-drift block — set when a pre-confirm re-fetch shows the ICT amount
  // now exceeds the target invoice's current balance. Blocking (no proceed).
  const [driftBlock, setDriftBlock] = useState(null); // { ict, amount, balance, number }
  // Partial-failure message from a group confirm (which line stopped the loop).
  const [groupConfirmError, setGroupConfirmError] = useState(null);
  // Company filter (applies to every tab) and one sort per tab.
  const [fromFilter, setFromFilter] = useState(ALL);
  const [toFilter, setToFilter] = useState(ALL);
  const [sorts, setSorts] = useState({});
  const onSortFor = (tab) => (key) => setSorts(s => ({ ...s, [tab]: nextSort(s[tab], key) }));

  const { data: transfers = [], isLoading } = useQuery({
    queryKey: ["intercompany-transfers"],
    queryFn: () => base44.entities.IntercompanyTransfer.list("-created_at", 500),
    staleTime: 15000,
  });

  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "all"],
    queryFn: () => base44.entities.LLC.list("name", 200),
    staleTime: 60000,
  });
  // Structured reason categories — resolve reason_id → label for the export.
  const { data: reasons = [] } = useQuery({
    queryKey: ["intercompany-reasons"],
    queryFn: () => base44.entities.IntercompanyReason.list("sort_order", 200),
    staleTime: 60000,
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "ict-names"],
    queryFn: () => listAll("Resident", "last_name"),
    staleTime: 60000,
  });
  // Bank accounts — resolve a transfer's stored account id → last-4 for display.
  // Fetch ALL rows (not just active) so an account that has since been
  // deactivated still resolves on a historical transfer. Batched map, no per-row
  // queries.
  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts", "all"],
    queryFn: () => base44.entities.BankAccount.list("account_name", 500),
    staleTime: 60000,
  });
  // User (backed by user_profile) — resolve created_by_email → display name.
  // Bare list() with no sort: the "-created_date" ordering rejects on
  // user_profile (see userDisplay.js). Matches SecurityDashboard / the report.
  const { data: users = [] } = useQuery({
    queryKey: ["users", "ict"],
    queryFn: () => base44.entities.User.list(),
    staleTime: 60000,
  });

  const llcName = useMemo(() => {
    const m = {};
    for (const l of llcs) m[l.llc_id] = l.name || l.llc_id;
    return (code) => m[code] || code || "—";
  }, [llcs]);
  const residentName = useMemo(() => {
    const m = {};
    for (const r of residents) m[r.id] = `${r.first_name || ""} ${r.last_name || ""}`.trim() || r.id;
    return (id) => m[id] || "—";
  }, [residents]);
  const createdByName = useMemo(() => buildUserNameByEmail(users), [users]);
  // id → last_four (text). last_four is populated on every bank_account row.
  const bankLast4 = useMemo(() => {
    const m = {};
    for (const a of bankAccounts) m[a.id] = a.last_four || "";
    return (id) => (id ? (m[id] || "") : "");
  }, [bankAccounts]);
  // LLC name, with " (…last4)" appended when the transfer carries a bank account
  // id (legacy null ids render the LLC name alone).
  const llcWithAccount = (llcCode, bankAccountId) => {
    const name = llcName(llcCode);
    const l4 = bankLast4(bankAccountId);
    return l4 ? `${name} (…${l4})` : name;
  };
  const reasonLabel = useMemo(() => {
    const m = {};
    for (const r of reasons) m[r.id] = r.label || r.id;
    return (id) => (id ? (m[id] || "Uncategorized") : "Uncategorized");
  }, [reasons]);

  const companies = useMemo(() => companyOptions(transfers, llcName), [transfers, llcName]);
  const shown = useMemo(() => filterByCompany(transfers, { from: fromFilter, to: toFilter }),
    [transfers, fromFilter, toFilter]);
  const filtering = fromFilter !== ALL || toFilter !== ALL;
  // What each sortable column sorts by (the text shown, or the raw date / amount).
  const sortValue = (t, key) => {
    switch (key) {
      case "from": return llcName(t.from_llc_id);
      case "to": return llcName(t.to_llc_id);
      case "resident": return t.resident_id ? residentName(t.resident_id) : "";
      case "amount": return t.amount;
      case "expected": return t.expected_by;
      case "started": return t.transfer_started_date;
      case "reference": return t.reference;
      case "created_by": return t.created_by_email ? createdByName(t.created_by_email) : "";
      case "confirmed_at": return t.confirmed_at;
      case "confirmed_by": return t.confirmed_by;
      case "canceled_at": return t.canceled_at;
      case "cancel_reason": return t.cancel_reason;
      default: return "";
    }
  };
  const byStatus = (st) => shown.filter(t => t.status === st);
  const pending = byStatus("pending");
  const inTransit = sortTransfers(byStatus("in_transit"), sorts.in_transit, sortValue);
  const confirmed = sortTransfers(byStatus("confirmed"), sorts.confirmed, sortValue);
  const canceled = sortTransfers(byStatus("canceled"), sorts.canceled, sortValue);
  const sumOf = (rows) => rows.reduce((a, t) => a + Number(t.amount || 0), 0);

  // Group pending transfers by check_group_id. A non-null shared id collapses its
  // lines into ONE group (rendered as a card with a one-click "Confirm group");
  // null-id transfers render as individual rows EXACTLY as before (no regression).
  // Group order follows first appearance; lines keep list order (newest-first).
  const pendingGroups = useMemo(() => {
    const byGid = new Map();
    const singles = [];
    for (const t of pending) {
      if (t.check_group_id) {
        if (!byGid.has(t.check_group_id)) byGid.set(t.check_group_id, { gid: t.check_group_id, lines: [] });
        byGid.get(t.check_group_id).lines.push(t);
      } else {
        singles.push(t);
      }
    }
    return { groups: [...byGid.values()], singles: sortTransfers(singles, sorts.pending, sortValue) };
  }, [pending, sorts.pending, llcName, residentName, createdByName]);

  // Invoice numbers for the grouped lines only (bounded, usually a handful) —
  // the transfer row carries invoice_id, not the human number. Per-id filter is
  // the adapter-safe read; Promise.all keeps it to one query hook.
  const groupedInvoiceIds = useMemo(() => {
    const s = new Set();
    for (const g of pendingGroups.groups) for (const t of g.lines) if (t.invoice_id) s.add(t.invoice_id);
    return [...s].sort();
  }, [pendingGroups]);
  const { data: groupInvoices = [] } = useQuery({
    queryKey: ["ict-group-invoice-numbers", groupedInvoiceIds.join(",")],
    queryFn: async () => {
      const rows = await Promise.all(groupedInvoiceIds.map(id => base44.entities.AccountingInvoice.filter({ id })));
      return rows.flat().filter(Boolean);
    },
    enabled: groupedInvoiceIds.length > 0,
    staleTime: 30000,
  });
  const invoiceNumberById = useMemo(() => {
    const m = {};
    for (const inv of groupInvoices) m[inv.id] = inv.number;
    return (id) => (id ? (m[id] || null) : null);
  }, [groupInvoices]);

  const invalidateAll = (residentId) => {
    qc.invalidateQueries({ queryKey: ["intercompany-transfers"] });
    qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
    qc.invalidateQueries({ queryKey: ["payment-history", residentId] });
    qc.invalidateQueries({ queryKey: ["collection-cases", "all"] });
    qc.invalidateQueries({ queryKey: ["collection-cases"] });
  };

  const confirmMutation = useMutation({
    mutationFn: async (ict) => {
      // Pre-confirm balance-drift check: re-fetch the target invoice and block if
      // the ICT amount now exceeds its current balance (surface a blocking dialog
      // rather than posting an over-cap payment). If the re-fetch fails, fall
      // through and let the service-side guard decide. A transfer with no
      // invoice (cash transfer only) has nothing to re-check.
      if (!ict.invoice_id) return confirmIntercompanyTransfer({ ict });
      try {
        const rows = await base44.entities.AccountingInvoice.filter({ id: ict.invoice_id });
        const inv = rows?.[0];
        const cap = invoiceBalanceCap(inv);
        if (cap != null && isTransferOverCap(ict.amount, inv)) {
          setDriftBlock({ ict, amount: Number(ict.amount), balance: cap, number: inv.number });
          return { drift: true };
        }
      } catch {
        // Re-fetch failed — fall through to confirm; the service guard re-checks.
      }
      return confirmIntercompanyTransfer({ ict });
    },
    onSuccess: (res, ict) => {
      if (res?.drift) return; // Blocked by the drift dialog — no confirm ran, no toast.
      invalidateAll(ict.resident_id);
      toast({
        title: res?.alreadyConfirmed ? "Already confirmed" : "Transfer confirmed",
        description: res?.alreadyConfirmed
          ? "This transfer was already confirmed — no payment was posted."
          : res?.cashOnly
            ? `${fmt(ict.amount)} transfer confirmed. It has no invoice, so no payment was posted.`
            : `${fmt(ict.amount)} applied to the target invoice; collections hold cleared.`,
      });
    },
    // Covers the race window where drift happens between the UI check and the
    // service call: the service-side guard throws and we show it as a toast.
    onError: (err) => toast({ title: "Confirm failed", description: err.message, variant: "destructive" }),
  });

  const cancelMutation = useMutation({
    mutationFn: ({ ict, reason }) => cancelIntercompanyTransfer({ ict, cancelReason: reason }),
    onSuccess: (res, { ict }) => {
      invalidateAll(ict.resident_id);
      setCancelTarget(null);
      setCancelReason("");
      toast({
        title: res?.noop ? "No change" : "Transfer canceled",
        description: res?.noop ? "This transfer was not pending." : "Collections hold cleared; the invoice re-enters collections.",
      });
    },
    onError: (err) => toast({ title: "Cancel failed", description: err.message, variant: "destructive" }),
  });

  const backToPendingMutation = useMutation({
    mutationFn: (ict) => moveIntercompanyTransferBackToPending({ ict }),
    onSuccess: (res, ict) => {
      invalidateAll(ict.resident_id);
      toast({
        title: res?.noop ? "No change" : "Moved back to pending",
        description: res?.noop
          ? "This transfer was not in transit."
          : "The send task is open again. Press Transfer once the money is sent at the bank.",
      });
    },
    onError: (err) => toast({ title: "Could not move it back", description: err.message, variant: "destructive" }),
  });

  const payeeWaitMutation = useMutation({
    mutationFn: ({ ict, waiting }) => setIntercompanyPayeeWait({ ict, waiting }),
    onSuccess: (res, { ict, waiting }) => {
      invalidateAll(ict.resident_id);
      toast({
        title: !waiting ? "No longer waiting for payee" : res?.already ? "Already waiting for payee" : "Waiting for payee",
        description: !waiting
          ? "The transfer is an ordinary pending transfer again."
          : res?.warning
            ? res.warning
            : `Accounting has a task to send it${res?.due ? `, due ${fmtDate(res.due)}` : ""}.`,
      });
    },
    onError: (err) => toast({ title: "Could not change it", description: err.message, variant: "destructive" }),
  });

  const markMutation = useMutation({
    mutationFn: ({ ict, startedDate, expectedHit, parts }) =>
      parts && parts.length > 1
        ? splitAndMarkIntercompanyTransferInTransit({ ict, transferStartedDate: startedDate, parts })
        : markIntercompanyTransferInTransit({ ict, transferStartedDate: startedDate, newExpectedBy: expectedHit }),
    onSuccess: (res, { ict }) => {
      invalidateAll(ict.resident_id);
      setMarkTarget(null);
      setStartedDate("");
      setExpectedHit("");
      setSplitParts([]);
      if (res?.count) {
        toast({ title: "Transfer started", description: `Marked in transit as ${res.count} deposits, each with its own expected date.` });
        return;
      }
      toast({
        title: res?.noop ? "No change" : "Transfer started",
        description: res?.noop
          ? "This transfer was not pending — nothing was updated."
          : "Marked in transit; the expected-to-hit date now drives the follow-up and the invoice's collections hold.",
      });
    },
    onError: (err) => toast({ title: "Mark failed", description: err.message, variant: "destructive" }),
  });

  // The invoice was already paid in full by an earlier payment (e.g. a check
  // posted to this invoice but deposited into the other company's bank), so the
  // transfer only moves cash. Confirms it with NO payment, so the money is not
  // counted twice. Offered only from the drift dialog when the balance is $0.
  const cashOnlyMutation = useMutation({
    mutationFn: (ict) => confirmIntercompanyTransfer({ ict, cashOnlyAlreadyPaid: true }),
    onSuccess: (res, ict) => {
      setDriftBlock(null);
      invalidateAll(ict.resident_id);
      toast({
        title: res?.alreadyConfirmed ? "Already confirmed" : "Transfer confirmed",
        description: res?.alreadyConfirmed
          ? "This transfer was already confirmed. No payment was posted."
          : `${fmt(ict.amount)} recorded as arrived. Invoice #${res?.alreadyPaidInvoice || ""} was already paid, so no payment was posted.`,
      });
    },
    onError: (err) => toast({ title: "Confirm failed", description: err.message, variant: "destructive" }),
  });

  // Confirm every line in a group sequentially, REUSING the shipped per-line
  // confirmIntercompanyTransfer (which stamps the shared check_group_id onto each
  // payment and runs the service-side balance-drift guard). NOT atomic — on the
  // first failure we STOP and report which lines confirmed vs which failed;
  // confirmed lines stay confirmed, the rest remain pending. No new confirm RPC.
  const confirmGroupMutation = useMutation({
    mutationFn: async (group) => {
      const label = (t) => `${residentName(t.resident_id)} (${fmt(t.amount)})`;
      const confirmed = [];
      for (const t of group.lines) {
        // Defensive: skip a line already confirmed (e.g. re-running after a fix).
        if (t.status === "confirmed" || t.confirmed_payment_id) { confirmed.push(t); continue; }
        try {
          await confirmIntercompanyTransfer({ ict: t });
          confirmed.push(t);
        } catch (err) {
          const e = new Error(
            `Confirmed ${confirmed.length} of ${group.lines.length}: ${confirmed.map(label).join(", ") || "none"}. `
            + `STOPPED on ${label(t)}: ${err?.message || "unknown error"}. `
            + `Remaining lines were NOT confirmed. Confirmed lines stay confirmed — fix or cancel the failed line, then Confirm group again.`
          );
          throw e;
        }
      }
      return { group, confirmedCount: confirmed.length };
    },
    onMutate: () => setGroupConfirmError(null),
    onSuccess: (res, group) => {
      [...new Set(group.lines.map(t => t.resident_id))].forEach(rid => invalidateAll(rid));
      toast({
        title: "Group confirmed",
        description: `${res.confirmedCount} transfer${res.confirmedCount === 1 ? "" : "s"} confirmed; the payments share one group id for single-card reconciliation.`,
      });
    },
    onError: (err, group) => {
      // Some lines may have confirmed before the stop — refresh every resident.
      [...new Set((group?.lines || []).map(t => t.resident_id))].forEach(rid => invalidateAll(rid));
      setGroupConfirmError(err.message);
      toast({ title: "Group confirm stopped", description: err.message, variant: "destructive" });
    },
  });

  const handleExport = () => {
    exportCSV({
      filename: `intercompany-transfers-confirmed-${format(new Date(), "yyyy-MM-dd")}`,
      headers: ["Confirmed At", "From LLC", "To LLC", "Resident", "Amount", "Reference", "Reason Category", "Reason", "Confirmed By", "Matched By", "Payment ID", "Transfer ID"],
      rows: confirmed.map(t => [
        fmtDateTime(t.confirmed_at), llcName(t.from_llc_id), llcName(t.to_llc_id),
        residentName(t.resident_id), Number(t.amount || 0).toFixed(2), t.reference || "",
        reasonLabel(t.reason_id), t.reason || "", t.confirmed_by || "", t.matched_by || "", t.confirmed_payment_id || "", t.id,
      ]),
    });
  };

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2">
            <ArrowLeftRight className="w-6 h-6 text-indigo-600" /> Intercompany Transfers
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Cross-LLC payments applied to an existing invoice. Confirmed transfers are the year-end intercompany audit trail.
          </p>
        </div>
        <Button onClick={() => setNewOpen(true)} className="bg-indigo-600 hover:bg-indigo-700 text-white">
          <Plus className="w-4 h-4 mr-1.5" /> New Intercompany Transfer
        </Button>
      </div>

      {/* Company filter: narrows every tab, so one company's transfers can be done together. */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">From company</Label>
          <Select value={fromFilter} onValueChange={setFromFilter}>
            <SelectTrigger className="w-64 h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All companies</SelectItem>
              {companies.from.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">To company</Label>
          <Select value={toFilter} onValueChange={setToFilter}>
            <SelectTrigger className="w-64 h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All companies</SelectItem>
              {companies.to.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {filtering && (
          <Button variant="ghost" size="sm" className="h-9" onClick={() => { setFromFilter(ALL); setToFilter(ALL); }}>
            Clear
          </Button>
        )}
        {filtering && (
          <p className="text-xs text-muted-foreground pb-2">
            Pending {fmt(sumOf(pending))} · In transit {fmt(sumOf(inTransit))}
          </p>
        )}
      </div>

      <Tabs defaultValue="pending">
        <TabsList>
          <TabsTrigger value="pending">Pending ({pending.length})</TabsTrigger>
          <TabsTrigger value="in_transit">In Transit ({inTransit.length})</TabsTrigger>
          <TabsTrigger value="confirmed">Confirmed ({confirmed.length})</TabsTrigger>
          <TabsTrigger value="canceled">Canceled ({canceled.length})</TabsTrigger>
        </TabsList>

        {/* PENDING — worklist with Confirm / Cancel */}
        <TabsContent value="pending" className="mt-4">
          <Card>
            <CardHeader><CardTitle className="text-base">Pending Transfers</CardTitle></CardHeader>
            <CardContent>
              {isLoading ? (
                <p className="text-sm text-muted-foreground py-6 text-center">Loading…</p>
              ) : pending.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No pending transfers.</p>
              ) : (
                <div className="space-y-4">
                  {/* Partial group-confirm result (which line stopped the loop). */}
                  {groupConfirmError && (
                    <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 flex items-start justify-between gap-3">
                      <div>
                        <p className="font-medium">Group confirm stopped — remaining lines were not confirmed.</p>
                        <p className="text-xs mt-0.5">{groupConfirmError}</p>
                      </div>
                      <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" onClick={() => setGroupConfirmError(null)}>
                        <XCircle className="w-4 h-4" />
                      </Button>
                    </div>
                  )}

                  {/* Grouped transfers (shared check_group_id) → one card each. */}
                  {pendingGroups.groups.length > 0 && (
                    <div className="space-y-3">
                      {pendingGroups.groups.map(g => (
                        <PendingGroupCard
                          key={g.gid}
                          group={g}
                          llcWithAccount={llcWithAccount}
                          residentName={residentName}
                          invoiceNumber={invoiceNumberById}
                          confirming={confirmGroupMutation.isPending && confirmGroupMutation.variables?.gid === g.gid}
                          onConfirmGroup={(grp) => confirmGroupMutation.mutate(grp)}
                          onCancelLine={(t) => { setCancelTarget(t); setCancelReason(""); }}
                          cancelBusyId={cancelMutation.isPending ? cancelMutation.variables?.ict?.id : null}
                        />
                      ))}
                    </div>
                  )}

                  {/* Ungrouped transfers (check_group_id null) — individual rows, unchanged. */}
                  {pendingGroups.singles.length > 0 && (
                    <Table className={compactCols}>
                      <TableHeader>
                        <TableRow>
                          <FromToSortHead sort={sorts.pending} onSort={onSortFor("pending")} />
                          <SortHead label="Resident" k="resident" sort={sorts.pending} onSort={onSortFor("pending")} />
                          <SortHead label="Amount" k="amount" sort={sorts.pending} onSort={onSortFor("pending")} />
                          <SortHead label="Expected By" k="expected" sort={sorts.pending} onSort={onSortFor("pending")} />
                          <SortHead label="Reference" k="reference" sort={sorts.pending} onSort={onSortFor("pending")} />
                          <SortHead label="Created by" k="created_by" sort={sorts.pending} onSort={onSortFor("pending")} />
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pendingGroups.singles.map(t => {
                          const busy = (confirmMutation.isPending && confirmMutation.variables?.id === t.id) ||
                            (cancelMutation.isPending && cancelMutation.variables?.ict?.id === t.id) ||
                            (markMutation.isPending && markMutation.variables?.ict?.id === t.id) ||
                            (payeeWaitMutation.isPending && payeeWaitMutation.variables?.ict?.id === t.id);
                          return (
                            <TableRow key={t.id} className="align-top">
                              <TableCell>
                                <FromToCell
                                  from={llcWithAccount(t.from_llc_id, t.from_bank_account_id)}
                                  to={llcWithAccount(t.to_llc_id, t.to_bank_account_id)}
                                />
                              </TableCell>
                              <TableCell className={wrapCell}>{residentName(t.resident_id)}</TableCell>
                              <TableCell className="text-sm font-semibold whitespace-nowrap">{fmt(t.amount)}</TableCell>
                              <TableCell className={nowrapCell}>{fmtDate(t.expected_by)}</TableCell>
                              <TableCell className={refCell} title={t.reference || ""}>
                                {t.waiting_for_payee_at && (
                                  <span className="mb-1 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
                                    <Hourglass className="w-3 h-3" /> Waiting for payee since {fmtDate(t.waiting_for_payee_at)}
                                  </span>
                                )}
                                <div>{t.reference || "—"}</div>
                              </TableCell>
                              <TableCell className={wrapCell}>{createdByName(t.created_by_email)}</TableCell>
                              <TableCell className="text-right">
                                <PendingRowActions
                                  waiting={!!t.waiting_for_payee_at}
                                  onPayeeWait={() => payeeWaitMutation.mutate({ ict: t, waiting: !t.waiting_for_payee_at })}
                                  busy={busy}
                                  confirming={busy && confirmMutation.variables?.id === t.id}
                                  onConfirm={() => confirmMutation.mutate(t)}
                                  onMark={() => {
                                    setMarkTarget(t);
                                    setStartedDate(format(new Date(), "yyyy-MM-dd"));
                                    setExpectedHit(t.expected_by || "");
                                  }}
                                  onEdit={() => setEditTarget(t)}
                                  onCancel={() => { setCancelTarget(t); setCancelReason(""); }}
                                />
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* IN TRANSIT — started at the bank, awaiting landing. Back to pending / Confirm / Cancel */}
        <TabsContent value="in_transit" className="mt-4">
          <Card>
            <CardHeader><CardTitle className="text-base">In-Transit Transfers</CardTitle></CardHeader>
            <CardContent>
              {isLoading ? (
                <p className="text-sm text-muted-foreground py-6 text-center">Loading…</p>
              ) : inTransit.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No in-transit transfers.</p>
              ) : (
                <Table className={compactCols}>
                  <TableHeader>
                    <TableRow>
                      <FromToSortHead sort={sorts.in_transit} onSort={onSortFor("in_transit")} />
                      <SortHead label="Resident" k="resident" sort={sorts.in_transit} onSort={onSortFor("in_transit")} />
                      <SortHead label="Amount" k="amount" sort={sorts.in_transit} onSort={onSortFor("in_transit")} />
                      <SortHead label="Started" k="started" sort={sorts.in_transit} onSort={onSortFor("in_transit")} />
                      <SortHead label="Expected By" k="expected" sort={sorts.in_transit} onSort={onSortFor("in_transit")} />
                      <SortHead label="Reference" k="reference" sort={sorts.in_transit} onSort={onSortFor("in_transit")} />
                      <SortHead label="Created by" k="created_by" sort={sorts.in_transit} onSort={onSortFor("in_transit")} />
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {inTransit.map(t => {
                      const busy = (confirmMutation.isPending && confirmMutation.variables?.id === t.id) ||
                        (cancelMutation.isPending && cancelMutation.variables?.ict?.id === t.id) ||
                        (backToPendingMutation.isPending && backToPendingMutation.variables?.id === t.id);
                      return (
                        <TableRow key={t.id} className="align-top">
                          <TableCell>
                            <FromToCell
                              from={llcWithAccount(t.from_llc_id, t.from_bank_account_id)}
                              to={llcWithAccount(t.to_llc_id, t.to_bank_account_id)}
                            />
                          </TableCell>
                          <TableCell className={wrapCell}>{residentName(t.resident_id)}</TableCell>
                          <TableCell className="text-sm font-semibold whitespace-nowrap">{fmt(t.amount)}</TableCell>
                          <TableCell className={nowrapCell}>{fmtDate(t.transfer_started_date)}</TableCell>
                          <TableCell className={nowrapCell}>{fmtDate(t.expected_by)}</TableCell>
                          <TableCell className={refCell} title={t.reference || ""}>{t.reference || "—"}</TableCell>
                          <TableCell className={wrapCell}>{createdByName(t.created_by_email)}</TableCell>
                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 gap-1 text-xs text-muted-foreground"
                                disabled={busy}
                                title="Not sent at the bank yet: move it back to Pending"
                                onClick={() => backToPendingMutation.mutate(t)}
                              >
                                <Undo2 className="w-3.5 h-3.5" /> Back to pending
                              </Button>
                              <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
                              <ConfirmCancelRowActions
                                busy={busy}
                                confirming={busy && confirmMutation.variables?.id === t.id}
                                onConfirm={() => confirmMutation.mutate(t)}
                                onCancel={() => { setCancelTarget(t); setCancelReason(""); }}
                              />
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* CONFIRMED — exportable audit trail */}
        <TabsContent value="confirmed" className="mt-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Confirmed Transfers</CardTitle>
              <Button size="sm" variant="outline" onClick={handleExport} disabled={confirmed.length === 0}>
                <Download className="w-3.5 h-3.5 mr-1.5" /> Export CSV
              </Button>
            </CardHeader>
            <CardContent>
              {confirmed.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No confirmed transfers yet.</p>
              ) : (
                <Table className={compactCols}>
                  <TableHeader>
                    <TableRow>
                      <SortHead label="Confirmed" k="confirmed_at" sort={sorts.confirmed} onSort={onSortFor("confirmed")} />
                      <FromToSortHead sort={sorts.confirmed} onSort={onSortFor("confirmed")} />
                      <SortHead label="Resident" k="resident" sort={sorts.confirmed} onSort={onSortFor("confirmed")} />
                      <SortHead label="Amount" k="amount" sort={sorts.confirmed} onSort={onSortFor("confirmed")} />
                      <SortHead label="Reference" k="reference" sort={sorts.confirmed} onSort={onSortFor("confirmed")} />
                      <SortHead label="Confirmed By" k="confirmed_by" sort={sorts.confirmed} onSort={onSortFor("confirmed")} />
                      <SortHead label="Created by" k="created_by" sort={sorts.confirmed} onSort={onSortFor("confirmed")} />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {confirmed.map(t => (
                      <TableRow key={t.id} className="align-top">
                        <TableCell className={nowrapCell}>{fmtDateTime(t.confirmed_at)}</TableCell>
                        <TableCell>
                          <FromToCell
                            from={llcWithAccount(t.from_llc_id, t.from_bank_account_id)}
                            to={llcWithAccount(t.to_llc_id, t.to_bank_account_id)}
                          />
                        </TableCell>
                        <TableCell className={wrapCell}>{residentName(t.resident_id)}</TableCell>
                        <TableCell className="text-sm font-semibold whitespace-nowrap">{fmt(t.amount)}</TableCell>
                        <TableCell className={refCell} title={t.reference || ""}>{t.reference || "—"}</TableCell>
                        <TableCell className={wrapCell}>{t.confirmed_by || "—"}</TableCell>
                        <TableCell className={wrapCell}>{createdByName(t.created_by_email)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* CANCELED */}
        <TabsContent value="canceled" className="mt-4">
          <Card>
            <CardHeader><CardTitle className="text-base">Canceled Transfers</CardTitle></CardHeader>
            <CardContent>
              {canceled.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">No canceled transfers.</p>
              ) : (
                <Table className={compactCols}>
                  <TableHeader>
                    <TableRow>
                      <SortHead label="Canceled" k="canceled_at" sort={sorts.canceled} onSort={onSortFor("canceled")} />
                      <FromToSortHead sort={sorts.canceled} onSort={onSortFor("canceled")} />
                      <SortHead label="Resident" k="resident" sort={sorts.canceled} onSort={onSortFor("canceled")} />
                      <SortHead label="Amount" k="amount" sort={sorts.canceled} onSort={onSortFor("canceled")} />
                      <SortHead label="Reason" k="cancel_reason" sort={sorts.canceled} onSort={onSortFor("canceled")} />
                      <SortHead label="Created by" k="created_by" sort={sorts.canceled} onSort={onSortFor("canceled")} />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {canceled.map(t => (
                      <TableRow key={t.id} className="align-top">
                        <TableCell className={nowrapCell}>{fmtDateTime(t.canceled_at)}</TableCell>
                        <TableCell>
                          <FromToCell
                            from={llcWithAccount(t.from_llc_id, t.from_bank_account_id)}
                            to={llcWithAccount(t.to_llc_id, t.to_bank_account_id)}
                          />
                        </TableCell>
                        <TableCell className={wrapCell}>{residentName(t.resident_id)}</TableCell>
                        <TableCell className="text-sm font-semibold whitespace-nowrap">{fmt(t.amount)}</TableCell>
                        <TableCell className={reasonCell} title={t.cancel_reason || ""}>{t.cancel_reason || "—"}</TableCell>
                        <TableCell className={wrapCell}>{createdByName(t.created_by_email)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <IntercompanyTransferDialog open={newOpen} onOpenChange={setNewOpen} />

      {/* Edit an existing pending transfer (resident locked) */}
      <IntercompanyTransferDialog
        open={!!editTarget}
        onOpenChange={(o) => { if (!o) setEditTarget(null); }}
        editTarget={editTarget}
      />

      {/* Cancel reason prompt */}
      <Dialog open={!!cancelTarget} onOpenChange={(o) => { if (!o) { setCancelTarget(null); setCancelReason(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Cancel intercompany transfer</DialogTitle>
            <DialogDescription>
              This clears the collections hold so the invoice re-enters collections. No payment is created.
            </DialogDescription>
          </DialogHeader>
          <div>
            <Label>Reason (optional)</Label>
            <Textarea value={cancelReason} onChange={e => setCancelReason(e.target.value)} className="mt-1.5 h-20" placeholder="Why is this transfer being abandoned?" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setCancelTarget(null); setCancelReason(""); }}>Back</Button>
            <Button
              className="bg-red-600 hover:bg-red-700 text-white"
              disabled={cancelMutation.isPending}
              onClick={() => cancelMutation.mutate({ ict: cancelTarget, reason: cancelReason })}
            >
              {cancelMutation.isPending ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Canceling…</> : "Cancel Transfer"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mark-transferred prompt */}
      <Dialog open={!!markTarget} onOpenChange={(o) => { if (!o) { setMarkTarget(null); setStartedDate(""); setExpectedHit(""); setSplitParts([]); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Mark transfer started</DialogTitle>
            <DialogDescription>
              Record that you've started the bank transfer. The expected-to-hit date replaces the original estimate and updates the follow-up and the invoice's collections hold.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Date transfer started</Label>
              <Input type="date" value={startedDate} onChange={e => setStartedDate(e.target.value)} className="mt-1.5" />
            </div>
            {splitParts.length === 0 ? (
              <div>
                <Label>Expected to hit account</Label>
                <Input type="date" value={expectedHit} onChange={e => setExpectedHit(e.target.value)} className="mt-1.5" />
              </div>
            ) : (
              <div className="space-y-2">
                <Label>Deposits (must add up to {fmt(markTarget?.amount)})</Label>
                {splitParts.map((p, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground w-5">{i + 1}.</span>
                    <Input
                      type="number" step="0.01" min="0" className="w-32" value={p.amount}
                      onChange={e => setSplitParts(ps => ps.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))}
                    />
                    <Input
                      type="date" className="flex-1" value={p.expected}
                      onChange={e => setSplitParts(ps => ps.map((x, j) => (j === i ? { ...x, expected: e.target.value } : x)))}
                    />
                    <Button
                      variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground" title="Remove this deposit"
                      disabled={splitParts.length <= 2}
                      onClick={() => setSplitParts(ps => ps.filter((_, j) => j !== i))}
                    >
                      <XCircle className="w-4 h-4" />
                    </Button>
                  </div>
                ))}
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setSplitParts(ps => [...ps, { amount: "", expected: "" }])}>
                  <Plus className="w-3.5 h-3.5 mr-1" /> Add a deposit
                </Button>
                {splitProblem(markTarget?.amount, splitParts) && (
                  <p className="text-xs text-amber-700">{splitProblem(markTarget?.amount, splitParts)}</p>
                )}
              </div>
            )}
            <label className="flex items-start gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={splitParts.length > 0}
                onChange={e => setSplitParts(e.target.checked
                  ? defaultSplitParts(markTarget?.amount, expectedHit || startedDate)
                  : [])}
              />
              <span>
                Sent in more than one deposit
                <span className="block text-xs text-muted-foreground">
                  For a bank limit (Wells Fargo allows {fmt(DAILY_BANK_LIMIT)} a day). Each deposit becomes its own in-transit row and is confirmed on its own.
                </span>
              </span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setMarkTarget(null); setStartedDate(""); setExpectedHit(""); setSplitParts([]); }}>Back</Button>
            <Button
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
              disabled={markMutation.isPending || !startedDate
                || (splitParts.length === 0 ? !expectedHit : !!splitProblem(markTarget?.amount, splitParts))}
              onClick={() => markMutation.mutate({ ict: markTarget, startedDate, expectedHit, parts: splitParts })}
            >
              {markMutation.isPending ? <><Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />Saving…</> : "Mark Transferred"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Balance-drift block — the target invoice's balance changed after this
          transfer was created, so the ICT amount now exceeds it. Hard block:
          no proceed-anyway. The operator must lower the amount (Edit) or review
          the invoice's payment history before confirming. */}
      <Dialog open={!!driftBlock} onOpenChange={(o) => { if (!o) setDriftBlock(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Can't confirm — invoice balance changed</DialogTitle>
            <DialogDescription>
              The target invoice's balance changed after this transfer was created, so the transfer amount now exceeds what the invoice still owes. Confirming would overpay the invoice, so it's blocked.
            </DialogDescription>
          </DialogHeader>
          <div className="text-sm space-y-2 rounded-md border p-3">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Transfer amount</span>
              <span className="font-semibold">{fmt(driftBlock?.amount)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">
                Invoice {driftBlock?.number ? `#${driftBlock.number}` : ""} balance now
              </span>
              <span className="font-semibold">{fmt(driftBlock?.balance)}</span>
            </div>
          </div>
          {Number(driftBlock?.balance) <= 0.005 ? (
            <p className="text-sm text-muted-foreground">
              This invoice is already paid in full. If that payment is the same money this transfer is moving (for example a check that was deposited into the other company's bank), choose <span className="font-medium">Record arrival only</span>: the transfer is confirmed and no second payment is posted.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Edit the transfer to lower the amount, or review the invoice's payment history to see why the balance dropped.
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDriftBlock(null)}>Close</Button>
            {Number(driftBlock?.balance) <= 0.005 && (
              <Button
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
                disabled={cashOnlyMutation.isPending}
                onClick={() => { const ict = driftBlock?.ict; if (ict) cashOnlyMutation.mutate(ict); }}
              >
                {cashOnlyMutation.isPending ? "Recording…" : "Record arrival only"}
              </Button>
            )}
            <Button
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
              onClick={() => { const ict = driftBlock?.ict; setDriftBlock(null); if (ict) setEditTarget(ict); }}
            >
              <Pencil className="w-3.5 h-3.5 mr-1.5" /> Edit Transfer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Compact row actions (#352 follow-up) ──────────────────────────────────────
// #352 collapsed everything to ghost icons to stop the Actions column
// overflowing (~430px of labels off-canvas). Icon-only proved too cryptic for
// the two primary actions, so those two get short labels back — Confirm and
// Transfer only (~150px, well under the ~430px that triggered the scrollbar).
// Edit and Cancel stay icon-only with title-attr tooltips, and the divider
// keeps the destructive Cancel apart. onClick logic is unchanged — presentation
// only.

function ConfirmButton({ busy, confirming, onConfirm }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 px-2 gap-1 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
      title="Confirm transfer"
      disabled={busy}
      onClick={onConfirm}
    >
      {confirming ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
      Confirm
    </Button>
  );
}

function CancelIconButton({ busy, onCancel }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-7 w-7 text-muted-foreground hover:text-destructive"
      title="Cancel transfer"
      disabled={busy}
      onClick={onCancel}
    >
      <XCircle className="w-3.5 h-3.5" />
    </Button>
  );
}

// Pending rows: Confirm · Transfer · Edit | Cancel
function PendingRowActions({ busy, confirming, onConfirm, onMark, onEdit, onCancel, waiting, onPayeeWait }) {
  return (
    <div className="flex items-center justify-end gap-1 shrink-0">
      <ConfirmButton busy={busy} confirming={confirming} onConfirm={onConfirm} />
      {onPayeeWait && (
        <Button
          variant="ghost"
          size="icon"
          className={waiting ? "h-7 w-7 text-amber-600 hover:text-amber-700 bg-amber-50" : "h-7 w-7 text-muted-foreground hover:text-foreground"}
          title={waiting
            ? "Waiting for payee. Click to take the mark off."
            : "Waiting for payee: the receiving account still has to be added at the bank. Gives accounting a task due in 3 business days."}
          disabled={busy}
          onClick={onPayeeWait}
        >
          <Hourglass className="w-3.5 h-3.5" />
        </Button>
      )}
      <Button
        variant="outline"
        size="sm"
        className="h-7 px-2 gap-1 text-indigo-600 border-indigo-200 hover:text-indigo-700 hover:bg-indigo-50"
        title="Mark transferred (in transit)"
        disabled={busy}
        onClick={onMark}
      >
        <Truck className="w-3.5 h-3.5" />
        Transfer
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-muted-foreground hover:text-foreground"
        title="Edit transfer"
        disabled={busy}
        onClick={onEdit}
      >
        <Pencil className="w-3.5 h-3.5" />
      </Button>
      <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
      <CancelIconButton busy={busy} onCancel={onCancel} />
    </div>
  );
}

// In-transit rows: Confirm | Cancel
function ConfirmCancelRowActions({ busy, confirming, onConfirm, onCancel }) {
  return (
    <div className="flex items-center justify-end gap-1 shrink-0">
      <ConfirmButton busy={busy} confirming={confirming} onConfirm={onConfirm} />
      <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
      <CancelIconButton busy={busy} onCancel={onCancel} />
    </div>
  );
}

// ── Grouped pending card (Part B) ─────────────────────────────────────────────
// One physical check → several pending ICTs sharing a check_group_id. This card
// summarizes the group (shared reference, from→to, total, count), expands to its
// lines, and offers a one-click "Confirm group" that loops each line through the
// SAME per-line confirm mutation as an individual row (partial-failure aware,
// handled by the parent). Each expanded line keeps a per-line cancel so the
// operator can drop a bad line before confirming.
function PendingGroupCard({ group, llcWithAccount, residentName, invoiceNumber, confirming, onConfirmGroup, onCancelLine, cancelBusyId }) {
  const [open, setOpen] = useState(false);
  const first = group.lines[0] || {};
  const total = group.lines.reduce((s, t) => s + Number(t.amount || 0), 0);
  const n = group.lines.length;
  return (
    <Card>
      <CardContent className="p-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-indigo-600 shrink-0" />
              <span className="text-sm font-medium truncate">{first.reference || "Check group"}</span>
              <Badge variant="secondary" className="shrink-0">{n} invoice{n === 1 ? "" : "s"}</Badge>
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              <span className="font-medium text-foreground">{llcWithAccount(first.from_llc_id, first.from_bank_account_id)}</span>
              <span> → </span>
              <span className="font-medium text-foreground">{llcWithAccount(first.to_llc_id, first.to_bank_account_id)}</span>
              <span> · {fmt(total)}</span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="ghost" size="sm" className="h-8 px-2 gap-1 text-muted-foreground" onClick={() => setOpen(o => !o)}>
              {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              {open ? "Hide" : "Show"} {n}
            </Button>
            <Button
              className="h-8 bg-indigo-600 hover:bg-indigo-700 text-white"
              disabled={confirming}
              onClick={() => onConfirmGroup(group)}
            >
              {confirming ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />}
              Confirm group ({n})
            </Button>
          </div>
        </div>

        {open && (
          <div className="mt-3 border-t pt-3 space-y-1.5">
            {group.lines.map(t => {
              const num = invoiceNumber(t.invoice_id);
              return (
                <div key={t.id} className="flex items-center justify-between gap-2">
                  <div className="min-w-0 text-sm">
                    <span className="font-medium">{residentName(t.resident_id)}</span>
                    <span className="text-muted-foreground"> · #{num || "—"}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-semibold">{fmt(t.amount)}</span>
                    <Button
                      variant="ghost" size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      title="Cancel this line (releases its invoice hold)"
                      disabled={confirming || cancelBusyId === t.id}
                      onClick={() => onCancelLine(t)}
                    >
                      <XCircle className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
