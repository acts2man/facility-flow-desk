import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { ArrowLeftRight, Download, Loader2, CheckCircle2, XCircle, Plus, Truck, Pencil } from "lucide-react";
import { confirmIntercompanyTransfer, cancelIntercompanyTransfer, markIntercompanyTransferInTransit } from "@/lib/intercompanyTransfer";
import { invoiceBalanceCap, isTransferOverCap } from "@/lib/intercompanyTransferCap";
import { exportCSV } from "@/lib/reportExporters";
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
const refCell = "text-xs text-muted-foreground break-words max-w-[150px]";
const reasonCell = "text-xs text-muted-foreground max-w-[220px] truncate";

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
  // Balance-drift block — set when a pre-confirm re-fetch shows the ICT amount
  // now exceeds the target invoice's current balance. Blocking (no proceed).
  const [driftBlock, setDriftBlock] = useState(null); // { ict, amount, balance, number }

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
    queryFn: () => base44.entities.Resident.list("last_name", 1000),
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

  const pending = useMemo(() => transfers.filter(t => t.status === "pending"), [transfers]);
  const inTransit = useMemo(() => transfers.filter(t => t.status === "in_transit"), [transfers]);
  const confirmed = useMemo(() => transfers.filter(t => t.status === "confirmed"), [transfers]);
  const canceled = useMemo(() => transfers.filter(t => t.status === "canceled"), [transfers]);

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
      // through and let the service-side guard decide.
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

  const markMutation = useMutation({
    mutationFn: ({ ict, startedDate, expectedHit }) =>
      markIntercompanyTransferInTransit({ ict, transferStartedDate: startedDate, newExpectedBy: expectedHit }),
    onSuccess: (res, { ict }) => {
      invalidateAll(ict.resident_id);
      setMarkTarget(null);
      setStartedDate("");
      setExpectedHit("");
      toast({
        title: res?.noop ? "No change" : "Transfer started",
        description: res?.noop
          ? "This transfer was not pending — nothing was updated."
          : "Marked in transit; the expected-to-hit date now drives the follow-up and the invoice's collections hold.",
      });
    },
    onError: (err) => toast({ title: "Mark failed", description: err.message, variant: "destructive" }),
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
                <Table className={compactCols}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>From → To</TableHead>
                      <TableHead>Resident</TableHead>
                      <TableHead>Amount</TableHead>
                      <TableHead>Expected By</TableHead>
                      <TableHead>Reference</TableHead>
                      <TableHead>Created by</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pending.map(t => {
                      const busy = (confirmMutation.isPending && confirmMutation.variables?.id === t.id) ||
                        (cancelMutation.isPending && cancelMutation.variables?.ict?.id === t.id) ||
                        (markMutation.isPending && markMutation.variables?.ict?.id === t.id);
                      return (
                        <TableRow key={t.id}>
                          <TableCell className="text-sm whitespace-nowrap">
                            <span className="font-medium">{llcWithAccount(t.from_llc_id, t.from_bank_account_id)}</span>
                            <span className="text-muted-foreground"> → </span>
                            <span className="font-medium">{llcWithAccount(t.to_llc_id, t.to_bank_account_id)}</span>
                          </TableCell>
                          <TableCell className="text-sm">{residentName(t.resident_id)}</TableCell>
                          <TableCell className="text-sm font-semibold">{fmt(t.amount)}</TableCell>
                          <TableCell className="text-sm">{fmtDate(t.expected_by)}</TableCell>
                          <TableCell className={refCell} title={t.reference || ""}>{t.reference || "—"}</TableCell>
                          <TableCell className="text-sm whitespace-nowrap">{createdByName(t.created_by_email)}</TableCell>
                          <TableCell className="text-right">
                            <PendingRowActions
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
            </CardContent>
          </Card>
        </TabsContent>

        {/* IN TRANSIT — started at the bank, awaiting landing. Confirm / Cancel */}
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
                      <TableHead>From → To</TableHead>
                      <TableHead>Resident</TableHead>
                      <TableHead>Amount</TableHead>
                      <TableHead>Started</TableHead>
                      <TableHead>Expected By</TableHead>
                      <TableHead>Reference</TableHead>
                      <TableHead>Created by</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {inTransit.map(t => {
                      const busy = (confirmMutation.isPending && confirmMutation.variables?.id === t.id) ||
                        (cancelMutation.isPending && cancelMutation.variables?.ict?.id === t.id);
                      return (
                        <TableRow key={t.id}>
                          <TableCell className="text-sm whitespace-nowrap">
                            <span className="font-medium">{llcWithAccount(t.from_llc_id, t.from_bank_account_id)}</span>
                            <span className="text-muted-foreground"> → </span>
                            <span className="font-medium">{llcWithAccount(t.to_llc_id, t.to_bank_account_id)}</span>
                          </TableCell>
                          <TableCell className="text-sm">{residentName(t.resident_id)}</TableCell>
                          <TableCell className="text-sm font-semibold">{fmt(t.amount)}</TableCell>
                          <TableCell className="text-sm">{fmtDate(t.transfer_started_date)}</TableCell>
                          <TableCell className="text-sm">{fmtDate(t.expected_by)}</TableCell>
                          <TableCell className={refCell} title={t.reference || ""}>{t.reference || "—"}</TableCell>
                          <TableCell className="text-sm whitespace-nowrap">{createdByName(t.created_by_email)}</TableCell>
                          <TableCell className="text-right">
                            <ConfirmCancelRowActions
                              busy={busy}
                              confirming={busy && confirmMutation.variables?.id === t.id}
                              onConfirm={() => confirmMutation.mutate(t)}
                              onCancel={() => { setCancelTarget(t); setCancelReason(""); }}
                            />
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
                      <TableHead>Confirmed</TableHead>
                      <TableHead>From → To</TableHead>
                      <TableHead>Resident</TableHead>
                      <TableHead>Amount</TableHead>
                      <TableHead>Reference</TableHead>
                      <TableHead>Confirmed By</TableHead>
                      <TableHead>Created by</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {confirmed.map(t => (
                      <TableRow key={t.id}>
                        <TableCell className="text-sm">{fmtDateTime(t.confirmed_at)}</TableCell>
                        <TableCell className="text-sm whitespace-nowrap">
                          <span className="font-medium">{llcWithAccount(t.from_llc_id, t.from_bank_account_id)}</span>
                          <span className="text-muted-foreground"> → </span>
                          <span className="font-medium">{llcWithAccount(t.to_llc_id, t.to_bank_account_id)}</span>
                        </TableCell>
                        <TableCell className="text-sm">{residentName(t.resident_id)}</TableCell>
                        <TableCell className="text-sm font-semibold">{fmt(t.amount)}</TableCell>
                        <TableCell className={refCell} title={t.reference || ""}>{t.reference || "—"}</TableCell>
                        <TableCell className="text-sm">{t.confirmed_by || "—"}</TableCell>
                        <TableCell className="text-sm whitespace-nowrap">{createdByName(t.created_by_email)}</TableCell>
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
                      <TableHead>Canceled</TableHead>
                      <TableHead>From → To</TableHead>
                      <TableHead>Resident</TableHead>
                      <TableHead>Amount</TableHead>
                      <TableHead>Reason</TableHead>
                      <TableHead>Created by</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {canceled.map(t => (
                      <TableRow key={t.id}>
                        <TableCell className="text-sm">{fmtDateTime(t.canceled_at)}</TableCell>
                        <TableCell className="text-sm whitespace-nowrap">{llcWithAccount(t.from_llc_id, t.from_bank_account_id)} → {llcWithAccount(t.to_llc_id, t.to_bank_account_id)}</TableCell>
                        <TableCell className="text-sm">{residentName(t.resident_id)}</TableCell>
                        <TableCell className="text-sm font-semibold">{fmt(t.amount)}</TableCell>
                        <TableCell className={reasonCell} title={t.cancel_reason || ""}>{t.cancel_reason || "—"}</TableCell>
                        <TableCell className="text-sm whitespace-nowrap">{createdByName(t.created_by_email)}</TableCell>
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
      <Dialog open={!!markTarget} onOpenChange={(o) => { if (!o) { setMarkTarget(null); setStartedDate(""); setExpectedHit(""); } }}>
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
            <div>
              <Label>Expected to hit account</Label>
              <Input type="date" value={expectedHit} onChange={e => setExpectedHit(e.target.value)} className="mt-1.5" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setMarkTarget(null); setStartedDate(""); setExpectedHit(""); }}>Back</Button>
            <Button
              className="bg-indigo-600 hover:bg-indigo-700 text-white"
              disabled={markMutation.isPending || !startedDate || !expectedHit}
              onClick={() => markMutation.mutate({ ict: markTarget, startedDate, expectedHit })}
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
          <p className="text-sm text-muted-foreground">
            Edit the transfer to lower the amount, or review the invoice's payment history to see why the balance dropped.
          </p>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDriftBlock(null)}>Close</Button>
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
function PendingRowActions({ busy, confirming, onConfirm, onMark, onEdit, onCancel }) {
  return (
    <div className="flex items-center justify-end gap-1 shrink-0">
      <ConfirmButton busy={busy} confirming={confirming} onConfirm={onConfirm} />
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
