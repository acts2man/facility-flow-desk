import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { Plus, Wrench } from "lucide-react";
import PayrollAccessGuard from "@/components/PayrollAccessGuard";
import { MaintenanceDialog, saveMaintenanceRecord, useMaintenanceVendors } from "@/components/carehome/operations/MaintenanceLogTab";
import { SelectField } from "@/components/carehome/operations/opsUi";
import { facilityLabel, listFacilitiesForPicker, listVendorsForPicker } from "@/lib/facilityOperationsData";
import {
  fetchMaintenancePayoutQueue, markMaintenancePaid, reopenMaintenancePaid, setMaintenanceVendorPayMethod,
} from "@/lib/maintenancePayoutsApi";
import { PAY_METHODS, groupQueue, markPaidBlocker, payMethodLabel } from "@/lib/maintenancePayouts";
import { todayLA } from "@/lib/dateLA";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const fmtDay = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");
const QUERY_KEY = ["maintenance-payout-queue"];

// ── Maintenance Payouts ─────────────────────────────────────────────────────
// Every vendor job with a bill that is not paid yet: rows of a home's maintenance log (Operations > Maintenance) with
// an amount, and bills made from vendor work orders ("Vendor finished: send bill"). Marking one paid RECORDS a payment
// made outside the CRM (Zelle, check, ...) and closes its "Pay vendor" task; it writes no check, bank or 1099 row.
// Doubly gated like the rest of the Payroll group: PAYROLL_PATHS + this guard, and every function re-checks
// can_run_payout() on an active login in Postgres (migration 20261231063700).
export default function MaintenancePayouts() {
  return (
    <PayrollAccessGuard>
      <MaintenancePayoutsContent />
    </PayrollAccessGuard>
  );
}

function MaintenancePayoutsContent() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showPaid, setShowPaid] = useState(false);
  const [payTarget, setPayTarget] = useState(null);
  const [reopenTarget, setReopenTarget] = useState(null);
  const [adding, setAdding] = useState(false);

  const queueQ = useQuery({ queryKey: [...QUERY_KEY, showPaid ? 60 : 0], queryFn: () => fetchMaintenancePayoutQueue(showPaid ? 60 : 0) });
  const { data: maintVendors = [] } = useMaintenanceVendors();
  const { groups, total, count, paid } = useMemo(() => groupQueue(queueQ.data || []), [queueQ.data]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: QUERY_KEY });
    qc.invalidateQueries({ queryKey: ["facility-ops", "maintenance"] });
  };
  const onError = (err) => toast({ title: "Could not save", description: err?.message || String(err), variant: "destructive" });

  const vendorMethodM = useMutation({
    mutationFn: ({ id, method }) => setMaintenanceVendorPayMethod(id, method),
    onSuccess: () => { toast({ title: "Saved" }); qc.invalidateQueries({ queryKey: ["maintenance-vendor-pick-list"] }); refresh(); },
    onError,
  });

  return (
    <div className="p-4 md:p-6 space-y-5 max-w-5xl" data-testid="maintenance-payouts">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold flex items-center gap-2"><Wrench className="w-5 h-5 text-amber-700" />Maintenance Payouts</h1>
          <p className="text-sm text-muted-foreground max-w-2xl">
            Pest control, HVAC, appliance and other vendor bills that are not paid yet, from every home. Pay the vendor the way
            they are paid (Zelle, check, ...), then press Mark paid. The CRM records it; it does not send money.
          </p>
        </div>
        <Button onClick={() => setAdding(true)}><Plus className="w-4 h-4 mr-1" />Add a maintenance bill</Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Not paid yet" value={USD.format(total)} />
        <Stat label="Bills waiting" value={String(count)} />
        <Stat label="Vendors waiting" value={String(groups.length)} />
      </div>

      {queueQ.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {queueQ.error && <p className="text-sm text-destructive">Could not load the queue: {queueQ.error.message}</p>}
      {!queueQ.isLoading && !queueQ.error && groups.length === 0 && (
        <Card><CardContent className="py-6 text-sm text-muted-foreground">Nothing is waiting to be paid.</CardContent></Card>
      )}

      {groups.map((g) => (
        <Card key={g.vendor}>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex flex-wrap items-center gap-2">
              {g.vendor}
              <span className="text-sm font-normal text-muted-foreground">{USD.format(g.total)} · {g.items.length} bill{g.items.length === 1 ? "" : "s"}</span>
              {g.payment_note && <Badge variant="outline" className="font-normal">{g.payment_note}</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {g.items.map((i) => <QueueRow key={`${i.kind}-${i.id}`} item={i} onPay={() => setPayTarget(i)} />)}
          </CardContent>
        </Card>
      ))}

      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => setShowPaid((v) => !v)}>
          {showPaid ? "Hide paid" : "Show what was paid in the last 60 days"}
        </Button>
      </div>
      {showPaid && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Paid in the last 60 days</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {paid.length === 0 && <p className="text-sm text-muted-foreground">None.</p>}
            {paid.map((i) => (
              <div key={`${i.kind}-${i.id}`} className="flex flex-wrap items-center justify-between gap-2 border rounded-md p-2 text-sm">
                <div>
                  <div className="font-medium">{i.vendor} · {USD.format(Number(i.amount) || 0)}</div>
                  <div className="text-xs text-muted-foreground">
                    {i.home} · {i.category || "Maintenance"}{i.what ? ` · ${i.what}` : ""} · Paid {payMethodLabel(i.pay_method) || "—"} {fmtDay(i.pay_date)}{i.pay_reference ? ` (${i.pay_reference})` : ""}
                  </div>
                </div>
                <Button variant="ghost" size="sm" onClick={() => setReopenTarget(i)}>Undo paid</Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">How each vendor gets paid</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <p className="text-xs text-muted-foreground">This fills in Mark paid and the maintenance log. You can still pick a different way each time.</p>
          {maintVendors.map((v) => (
            <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div>
                <span className="font-medium">{v.name}</span>
                {v.specialty && <span className="text-muted-foreground"> · {v.specialty}</span>}
                {v.payment_note && <span className="text-muted-foreground"> · {v.payment_note}</span>}
              </div>
              <Select value={v.pay_method || "__none__"} onValueChange={(m) => vendorMethodM.mutate({ id: v.id, method: m === "__none__" ? null : m })}>
                <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Not set</SelectItem>
                  {PAY_METHODS.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">New vendors are added from the Repairs list ("Who's fixing this?").</p>
        </CardContent>
      </Card>

      {payTarget && <MarkPaidDialog item={payTarget} onClose={() => setPayTarget(null)} onDone={refresh} />}
      {reopenTarget && <ReopenDialog item={reopenTarget} onClose={() => setReopenTarget(null)} onDone={refresh} />}
      {adding && <AddBillDialog maintVendors={maintVendors} onClose={() => setAdding(false)} onDone={refresh} />}
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <Card><CardContent className="py-3"><div className="text-xs text-muted-foreground">{label}</div><div className="text-lg font-semibold">{value}</div></CardContent></Card>
  );
}

function QueueRow({ item, onPay }) {
  const logLink = item.kind === "log" && item.facility_id
    ? `/care-home?facility_id=${item.facility_id}` : null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border rounded-md p-2 text-sm">
      <div className="min-w-0">
        <div className="font-medium">{USD.format(Number(item.amount) || 0)} · {item.home || "No home"}</div>
        <div className="text-xs text-muted-foreground">
          {item.category || "Maintenance"}{item.what ? ` · ${item.what}` : ""}{item.invoice_number ? ` · Invoice ${item.invoice_number}` : ""} · {fmtDay(item.date)}
          {" · "}Pays by {payMethodLabel(item.pay_method) || item.pay_method_typed || "not set"}
        </div>
        {logLink && <Link to={logLink} className="text-xs text-primary underline">Open the home (Operations, Maintenance)</Link>}
        {item.kind === "bill" && <Link to="/tasks" className="text-xs text-primary underline">From a vendor work order</Link>}
      </div>
      <Button size="sm" onClick={onPay}>Mark paid</Button>
    </div>
  );
}

function MarkPaidDialog({ item, onClose, onDone }) {
  const { toast } = useToast();
  const today = todayLA();
  const [method, setMethod] = useState(item.pay_method && PAY_METHODS.some((m) => m.value === item.pay_method) ? item.pay_method : "");
  const [payDate, setPayDate] = useState(today);
  const [reference, setReference] = useState("");
  const blocker = markPaidBlocker({ method, payDate, reference, today });
  const m = useMutation({
    mutationFn: () => markMaintenancePaid({ kind: item.kind, id: item.id, method, payDate, reference }),
    onSuccess: () => { toast({ title: "Marked paid", description: `${item.vendor} ${USD.format(Number(item.amount) || 0)}` }); onDone(); onClose(); },
    onError: (err) => toast({ title: "Not saved", description: err?.message || String(err), variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Mark paid: {item.vendor} {USD.format(Number(item.amount) || 0)}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {item.payment_note && <p className="text-sm rounded-md bg-amber-50 border border-amber-200 p-2">{item.payment_note}</p>}
          <SelectField label="How it was paid" value={method} onChange={setMethod} options={PAY_METHODS} placeholder="Pick one" />
          <div className="space-y-1">
            <Label>Date paid</Label>
            <Input type="date" value={payDate} max={today} onChange={(e) => setPayDate(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label>{method === "check" ? "Check number" : "Confirmation number (optional)"}</Label>
            <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} />
          </div>
          <p className="text-xs text-muted-foreground">This records the payment you made. The CRM does not send money. Its Pay vendor task is closed.</p>
          {blocker && <p className="text-xs text-muted-foreground">{blocker}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!!blocker || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Mark paid"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReopenDialog({ item, onClose, onDone }) {
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => reopenMaintenancePaid({ kind: item.kind, id: item.id, reason }),
    onSuccess: () => { toast({ title: "Back on the not-paid list" }); onDone(); onClose(); },
    onError: (err) => toast({ title: "Not saved", description: err?.message || String(err), variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>Undo paid: {item.vendor} {USD.format(Number(item.amount) || 0)}</DialogTitle></DialogHeader>
        <div className="space-y-1">
          <Label>Why</Label>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={3} />
          <p className="text-xs text-muted-foreground">The reason is kept on the record.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!reason.trim() || m.isPending} onClick={() => m.mutate()}>Undo paid</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddBillDialog({ maintVendors, onClose, onDone }) {
  const { toast } = useToast();
  const [facilityId, setFacilityId] = useState("");
  const { data: homes = [] } = useQuery({ queryKey: ["facility-ops", "facility-picker"], queryFn: listFacilitiesForPicker, staleTime: 5 * 60 * 1000 });
  const { data: vendors = [] } = useQuery({ queryKey: ["facility-ops", "vendor-picker"], queryFn: listVendorsForPicker, staleTime: 5 * 60 * 1000 });
  const row = useMemo(() => ({ status: "completed" }), []);
  const m = useMutation({
    mutationFn: ({ values, invoiceFiles, proofFiles }) => saveMaintenanceRecord({ facilityId, values, invoiceFiles, proofFiles }),
    onSuccess: () => { toast({ title: "Maintenance bill added" }); onDone(); onClose(); },
    onError: (err) => { onDone(); toast({ title: "Save problem", description: err?.message || String(err), variant: "destructive" }); },
  });
  const picker = (
    <SelectField label="Home" className="sm:col-span-2" value={facilityId} onChange={setFacilityId}
                 options={homes.map((h) => ({ value: h.id, label: facilityLabel(h) }))} placeholder="Pick the home" />
  );
  return (
    <MaintenanceDialog
      row={row}
      vendors={vendors}
      maintVendors={maintVendors}
      homePicker={picker}
      onClose={onClose}
      saving={m.isPending}
      onSave={(values, invoiceFiles, proofFiles) => {
        if (!facilityId) { toast({ title: "Pick the home first", variant: "destructive" }); return; }
        m.mutate({ values, invoiceFiles, proofFiles });
      }}
    />
  );
}
