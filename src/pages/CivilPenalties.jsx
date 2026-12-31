import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { Gavel, RefreshCw, Upload } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/use-toast";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import PenaltyFileLinks from "@/components/carehome/PenaltyFileLinks";
import { todayLA } from "@/lib/dateLA";
import { PENALTY_STATUS_LABEL } from "@/lib/facilityVisits";
import { listCivilPenalties, markCivilPenaltyPaid, attachPenaltyFiles } from "@/lib/facilityVisitsApi";

// ── Civil Penalties (/civil-penalties) ─────────────────────────────────────────────────────────────────────────────
// Every civil penalty recorded on a licensing visit (care home > Licensing & Ombudsman Visits). The overseer gets a task
// to watch the mail for the invoice (due 30 days after the visit); when she marks it done the penalty is Ready to pay and
// accounting gets a task. Mark paid here records the payment (date + how it was paid) and closes that task.
// A record only: nothing here writes a payment, check or bank row.
// ACCESS: Layout refuses roles outside canPayCivilPenalties(); civil_penalty_list() / civil_penalty_mark_paid() re-check
// public.can_pay_civil_penalties() (accounting_manager, office_manager, executive_director, app_manager, primary or backup).

const fmt = (d) => { try { return d ? format(parseISO(String(d).slice(0, 10)), "MMM d, yyyy") : ""; } catch { return String(d); } };
const money = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const TABS = [
  { key: "ready_to_pay", label: "Ready to pay" },
  { key: "awaiting_invoice", label: "Waiting for the invoice" },
  { key: "paid", label: "Paid" },
  { key: "cancelled", label: "Taken off" },
];
const STATUS_CLS = {
  ready_to_pay: "bg-orange-100 text-orange-800", awaiting_invoice: "bg-sky-100 text-sky-800",
  paid: "bg-green-100 text-green-800", cancelled: "bg-slate-100 text-slate-600",
};

function MarkPaidDialog({ penalty, onClose, onSaved }) {
  const [paidOn, setPaidOn] = useState(todayLA());
  const [note, setNote] = useState("");
  const [receipts, setReceipts] = useState([]);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      if (receipts.length) {
        const up = await attachPenaltyFiles({ facilityId: penalty.facility_id, penaltyId: penalty.id, kind: "receipt", files: receipts });
        if (up.failed.length) {
          toast({ title: `${up.failed.length} receipt file(s) did not upload.`, description: up.failed.map(f => `${f.name}: ${f.message}`).join("; "), variant: "destructive" });
        }
      }
      await markCivilPenaltyPaid({ penaltyId: penalty.id, paidOn, note });
      toast({ title: "Marked paid. The accounting task is closed." });
      onSaved();
    } catch (e) {
      toast({ title: e?.message || "Could not mark it paid.", variant: "destructive" });
    } finally { setSaving(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Mark paid: {penalty.home_label} {money(penalty.amount)}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <label className="block text-sm">Date paid
            <Input type="date" value={paidOn} max={todayLA()} onChange={(e) => setPaidOn(e.target.value)} />
          </label>
          <label className="block text-sm">How it was paid (for example the check number)
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Check #1234 mailed to CCLD" />
          </label>
          <div className="text-sm">
            <label className="inline-flex items-center gap-1 rounded-md border bg-white px-3 h-8 cursor-pointer hover:bg-slate-50">
              <Upload className="w-4 h-4" /> Add receipt (optional)
              <input type="file" multiple accept="image/*,application/pdf" className="hidden"
                onChange={(e) => { const list = Array.from(e.target.files || []); e.target.value = ""; setReceipts(r => [...r, ...list]); }} />
            </label>
            {receipts.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{receipts.map(f => f.name).join(", ")}</p>}
          </div>
          <p className="text-xs text-muted-foreground">This records the payment only. Write the check or payment in the usual place.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={saving || note.trim().length < 3 || !paidOn}>{saving ? "Saving..." : "Mark paid"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function CivilPenalties() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const focusId = params.get("id");
  const query = useQuery({ queryKey: ["civil-penalties"], queryFn: listCivilPenalties });
  const rows = query.data || [];
  const focused = focusId ? rows.find(r => r.id === focusId) : null;
  const [tab, setTab] = useState(null);
  const activeTab = tab || focused?.status || "ready_to_pay";
  const [paying, setPaying] = useState(null);
  const counts = useMemo(() => Object.fromEntries(TABS.map(t => [t.key, rows.filter(r => r.status === t.key).length])), [rows]);
  const shown = rows.filter(r => r.status === activeTab);
  const refresh = () => qc.invalidateQueries({ queryKey: ["civil-penalties"] });
  const today = todayLA();

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader title="Civil Penalties"
        description="Civil penalties from licensing visits. Pay each one once its invoice has come in the mail.">
        <Button variant="outline" size="sm" onClick={refresh} disabled={query.isFetching}>
          <RefreshCw className={`w-4 h-4 mr-1 ${query.isFetching ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </PageHeader>

      <div className="flex flex-wrap gap-2">
        {TABS.map(t => (
          <Button key={t.key} size="sm" variant={activeTab === t.key ? "default" : "outline"}
            onClick={() => { setTab(t.key); if (focusId) setParams({}); }}>
            {t.label} ({counts[t.key] || 0})
          </Button>
        ))}
      </div>

      {query.isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
      {query.error && <p className="text-sm text-red-600">Could not load civil penalties: {query.error.message}</p>}
      {!query.isLoading && !query.error && shown.length === 0 && (
        <p className="text-sm text-muted-foreground">Nothing here.</p>
      )}

      <div className="space-y-3">
        {shown.map(p => {
          const late = p.status !== "paid" && p.status !== "cancelled" && p.due_date && p.due_date < today;
          return (
            <div key={p.id} className={`rounded-lg border bg-white p-3 space-y-2 ${p.id === focusId ? "ring-2 ring-orange-300" : ""}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Gavel className="w-4 h-4 text-slate-500" />
                  <span className="font-semibold">{p.home_label}</span>
                  <span className="text-sm text-muted-foreground">{p.company_name || "Company not set"}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{money(p.amount)}</span>
                  <Badge className={STATUS_CLS[p.status] || ""}>{PENALTY_STATUS_LABEL[p.status] || p.status}</Badge>
                </div>
              </div>
              <div className="text-sm grid gap-1 sm:grid-cols-3">
                <span>Visit: {fmt(p.visit_date)}</span>
                <span className={late ? "text-red-600 font-medium" : ""}>Due: {fmt(p.due_date)}{late ? " (past due)" : ""}</span>
                {p.status === "paid" && <span>Paid {fmt(p.paid_on)}{p.paid_by_name ? ` by ${p.paid_by_name}` : ""}: {p.paid_note}</span>}
                {p.status === "awaiting_invoice" && <span>The home's overseer is watching the mail for the invoice.</span>}
              </div>
              {p.notes && <p className="text-sm text-muted-foreground">{p.notes}</p>}
              <PenaltyFileLinks files={p.files || []} />
              {(p.status === "ready_to_pay" || p.status === "awaiting_invoice") && (
                <div className="flex justify-end">
                  <Button size="sm" variant={p.status === "ready_to_pay" ? "default" : "outline"} onClick={() => setPaying(p)}>Mark paid</Button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {paying && (
        <MarkPaidDialog penalty={paying} onClose={() => setPaying(null)}
          onSaved={() => { setPaying(null); refresh(); qc.invalidateQueries({ queryKey: ["tasks"] }); }} />
      )}
    </div>
  );
}
