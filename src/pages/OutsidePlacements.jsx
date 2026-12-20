import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { format, parseISO } from "date-fns";
import {
  AlertTriangle, Building2, CheckCircle2, Download, FileSignature, FileText, History, Loader2, Plus, RefreshCw,
  Send, Upload,
} from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import {
  FEE_PLANS, FEE_PLAN_KEYS, PAYMENT_METHODS, CONTRACT_STATUS_LABEL, PLACEMENT_STATUS_LABEL, BILL_STATE_LABEL,
  EARLY_DEPARTURE_PCT, money, parseAmount, previewBills, billState, billTotals, partnerAddress, explainError,
} from "@/lib/outsidePlacements";
import {
  fetchOverview, fetchHistory, uploadDoc, openDoc, savePartner, setContract, createPlacement, updatePlacement,
  replanPlacement, earlyDeparture, cancelPlacement, markBillSent, recordPayment, voidPayment, voidBill, setLegacy, fetchForLead,
} from "@/lib/outsidePlacementsApi";
import { buildBillPdf, buildReceiptPdf } from "@/lib/outsidePlacementPdf";

// ── Outside Placements (/outside-placements) ───────────────────────────────────────────────────────────────────────
// Placement places a resident at a facility that is NOT one of our homes; Sacramento Senior Placement LLC bills that
// facility a one-time placement fee.
//   Partners    — the outside facility or company: name, address, phone, contacts, and the signed placement contract.
//   Placements  — one per resident placed: fee, how it is paid (Pay in full, 70/30, Hospice), the resident agreement.
//                 Saving one makes every bill at once, with due and late dates from the move-in date.
//   Bills       — download the bill PDF, mark it sent, record payments. A bill past its late date gets an accountant
//                 task by itself every morning (the collections chase); paying it closes the task.
// We do not track the resident after the fee is paid. ACCESS: Layout refuses roles outside canViewOutsidePlacements();
// every database function re-checks, and money actions also need can_manage_outside_placement_money().

const fmtDate = (d) => {
  if (!d) return "";
  try { return format(parseISO(String(d)), "MMM d, yyyy"); } catch { return String(d); }
};
const fmtWhen = (d) => {
  if (!d) return "";
  try { return format(new Date(d), "MMM d, yyyy h:mm a"); } catch { return String(d); }
};

const STATE_CLASS = {
  late: "bg-red-100 text-red-800 border-red-200",
  due: "bg-amber-100 text-amber-800 border-amber-200",
  part_paid: "bg-sky-100 text-sky-800 border-sky-200",
  not_due: "bg-slate-100 text-slate-700 border-slate-200",
  paid: "bg-emerald-100 text-emerald-800 border-emerald-200",
  void: "bg-slate-100 text-slate-400 border-slate-200 line-through",
};

function useRun(qc) {
  const [busy, setBusy] = useState(false);
  const run = async (fn, okText) => {
    setBusy(true);
    try {
      const r = await fn();
      if (okText) toast({ title: okText });
      await qc.invalidateQueries({ queryKey: ["outside-placements"] });
      return r;
    } catch (e) {
      toast({ title: "Not saved", description: explainError(e), variant: "destructive" });
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

function Field({ label, children, hint }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs font-semibold text-slate-600">{label}</Label>
      {children}
      {hint ? <p className="text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

// ── Partner add / edit ──────────────────────────────────────────────────────────────────────────────────────────
const PARTNER_FIELDS = [
  ["name", "Name"], ["license_number", "License #"], ["address_line", "Street address"], ["city", "City"],
  ["state", "State"], ["zip", "ZIP"], ["phone", "Phone"], ["email", "Email"], ["billing_email", "Billing email (bills go here)"],
  ["contact_name", "Contact name"], ["contact_title", "Contact title"], ["contact_phone", "Contact phone"],
  ["contact_email", "Contact email"],
];

function PartnerDialog({ open, onClose, partner, run, busy }) {
  const [form, setForm] = useState({});
  React.useEffect(() => {
    if (open) setForm(partner ? { ...partner } : { kind: "facility", state: "CA" });
  }, [open, partner]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const save = async () => {
    const id = await run(() => savePartner(form), partner ? "Partner saved" : "Partner added");
    if (id) onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{partner ? "Edit placement partner" : "Add placement partner"}</DialogTitle></DialogHeader>
        <div className="flex gap-2 text-sm">
          {[["facility", "Facility"], ["company", "Company (owns several facilities)"]].map(([v, l]) => (
            <Button key={v} type="button" size="sm" variant={form.kind === v ? "default" : "outline"}
              onClick={() => setForm((f) => ({ ...f, kind: v }))}>{l}</Button>
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {PARTNER_FIELDS.map(([k, l]) => (
            <Field key={k} label={l}><Input value={form[k] || ""} onChange={set(k)} /></Field>
          ))}
        </div>
        <Field label="Notes"><Textarea rows={2} value={form.notes || ""} onChange={set("notes")} /></Field>
        {partner ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.is_active !== false}
              onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))} />
            Active (uncheck to stop new placements here)
          </label>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !String(form.name || "").trim()} onClick={save}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Contract: sent / signed ─────────────────────────────────────────────────────────────────────────────────────
function ContractDialog({ open, onClose, partner, run, busy }) {
  const [mode, setMode] = useState("signed");
  const [file, setFile] = useState(null);
  const [signedOn, setSignedOn] = useState("");
  const [reference, setReference] = useState("");
  React.useEffect(() => {
    if (open) { setMode(partner?.contract_status === "none" ? "sent" : "signed"); setFile(null); setSignedOn(""); setReference(partner?.contract_reference || ""); }
  }, [open, partner]);
  if (!partner) return null;
  const save = async () => {
    const ok = await run(async () => {
      if (mode === "sent") return setContract({ partnerId: partner.id, action: "sent", reference });
      const path = await uploadDoc(partner.id, "contract", file);
      return setContract({ partnerId: partner.id, action: "signed", signedOn, path, reference });
    }, mode === "sent" ? "Marked as sent for signature" : "Signed contract saved");
    if (ok !== undefined) onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Placement contract - {partner.name}</DialogTitle></DialogHeader>
        <div className="flex gap-2">
          <Button size="sm" variant={mode === "sent" ? "default" : "outline"} onClick={() => setMode("sent")}>
            <Send className="w-4 h-4 mr-1" /> Sent for signature
          </Button>
          <Button size="sm" variant={mode === "signed" ? "default" : "outline"} onClick={() => setMode("signed")}>
            <FileSignature className="w-4 h-4 mr-1" /> Upload signed copy
          </Button>
        </div>
        {mode === "sent" ? (
          <p className="text-sm text-slate-600">
            Send the Placement Services Agreement from PandaDoc as you do today, then mark it sent here. When it comes
            back signed, download the signed PDF from PandaDoc and upload it here. Placements can be added once it is signed.
          </p>
        ) : (
          <>
            <Field label="Signed contract (PDF or photo)">
              <Input type="file" accept=".pdf,image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            </Field>
            <Field label="Date signed"><Input type="date" max={todayLA()} value={signedOn} onChange={(e) => setSignedOn(e.target.value)} /></Field>
          </>
        )}
        <Field label="PandaDoc document name or link (optional)">
          <Input value={reference} onChange={(e) => setReference(e.target.value)} />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || (mode === "signed" && (!file || !signedOn))} onClick={save}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── New one-time placement ──────────────────────────────────────────────────────────────────────────────────────
function BillPreview({ bills }) {
  if (!bills?.length) return null;
  return (
    <div className="rounded-md border bg-slate-50 p-3 text-sm space-y-1">
      <p className="font-semibold text-slate-700">Bills that will be created now</p>
      {bills.map((b) => (
        <div key={b.installment_no} className="flex justify-between gap-3">
          <span>Bill {b.installment_no} ({b.pct}%) - due {fmtDate(b.due_date)}, late after {fmtDate(b.late_after)}</span>
          <span className="font-medium">{money(b.amount)}</span>
        </div>
      ))}
    </div>
  );
}

function PlacementDialog({ open, onClose, partners, run, busy, canMoney, fromLead, onSaved }) {
  // A partner can take a placement with a signed contract, or when it is marked a legacy partnership.
  const signed = partners.filter((p) => (p.contract_status === "signed" || p.legacy_agreement) && p.is_active);
  const [f, setF] = useState({});
  const [file, setFile] = useState(null);
  React.useEffect(() => {
    if (open) {
      setF({
        fee_plan: "split_70_30", partner_id: signed.length === 1 ? signed[0].id : "",
        ...(fromLead ? { lead_id: fromLead.id, resident_name: fromLead.name || "", move_in_date: fromLead.expected_move_in_date || "" } : {}),
      });
      setFile(null);
    }
  }, [open, fromLead]);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const rate = parseAmount(f.monthly_rate);
  const fee = canMoney ? (parseAmount(f.fee_amount) ?? rate) : rate;
  const preview = previewBills(fee, f.fee_plan, f.move_in_date);
  const ready = f.partner_id && String(f.resident_name || "").trim() && f.move_in_date && rate && fee && f.fee_plan;
  const save = async () => {
    const r = await run(async () => {
      const payload = { ...f, monthly_rate: rate, fee_amount: fee };
      if (!canMoney) delete payload.fee_amount;
      await createPlacement(payload, true); // the database's own checks first; nothing is written
      if (file) {
        payload.agreement_document_path = await uploadDoc(f.partner_id, "agreement", file);
      }
      return createPlacement(payload, false);
    }, fromLead ? "Placement added, bills created and the lead moved to Placed" : "Placement added and bills created");
    if (r) { onSaved?.(f.lead_id); onClose(); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>New one-time placement</DialogTitle></DialogHeader>
        {fromLead ? (
          <p className="text-sm rounded-md bg-sky-50 border border-sky-200 p-2">
            From the lead card of <b>{fromLead.name}</b>{fromLead.assigned_agent ? <> (Senior Advisor: {fromLead.assigned_agent})</> : null}.
            Saving moves the lead to Placed. No agent payout is created for outside placements yet.
          </p>
        ) : null}
        {signed.length === 0 ? (
          <p className="text-sm text-amber-700">No partner has a signed contract or is marked a legacy partnership yet. Add the partner first.</p>
        ) : null}
        <Field label="Placement partner (signed contract or legacy partnership)">
          <select className="w-full h-9 rounded-md border px-2 text-sm" value={f.partner_id || ""} onChange={set("partner_id")}>
            <option value="">Choose...</option>
            {signed.map((p) => <option key={p.id} value={p.id}>{p.name}{p.contract_status !== "signed" ? " (legacy partnership)" : ""}</option>)}
          </select>
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Resident full name"><Input value={f.resident_name || ""} onChange={set("resident_name")} /></Field>
          <Field label="Move-in date"><Input type="date" value={f.move_in_date || ""} onChange={set("move_in_date")} /></Field>
          <Field label="Monthly rate at move-in" hint="Include levels of care and add-ons.">
            <Input inputMode="decimal" placeholder="$0.00" value={f.monthly_rate || ""} onChange={set("monthly_rate")} />
          </Field>
          {canMoney ? (
            <Field label="Placement fee" hint="Leave blank to use 100% of the monthly rate (the standard agreement).">
              <Input inputMode="decimal" placeholder={rate ? money(rate) : "$0.00"} value={f.fee_amount || ""} onChange={set("fee_amount")} />
            </Field>
          ) : (
            <Field label="Placement fee" hint="100% of the monthly rate (the standard agreement). Accounting can change it.">
              <Input disabled value={rate ? money(rate) : ""} />
            </Field>
          )}
        </div>
        <Field label="How the fee is paid">
          <div className="space-y-2">
            {FEE_PLAN_KEYS.map((k) => (
              <label key={k} className="flex items-start gap-2 text-sm cursor-pointer">
                <input type="radio" name="fee_plan" className="mt-1" checked={f.fee_plan === k}
                  onChange={() => setF((x) => ({ ...x, fee_plan: k }))} />
                <span><span className="font-medium">{FEE_PLANS[k].label}</span> - {FEE_PLANS[k].help}</span>
              </label>
            ))}
          </div>
        </Field>
        <BillPreview bills={preview} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Resident fee agreement (optional, PDF or photo)">
            <Input type="file" accept=".pdf,image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </Field>
          <Field label="Agreement signed on (optional)">
            <Input type="date" max={todayLA()} value={f.agreement_signed_on || ""} onChange={set("agreement_signed_on")} />
          </Field>
        </div>
        <Field label="Notes (optional)"><Textarea rows={2} value={f.notes || ""} onChange={set("notes")} /></Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !ready} onClick={save}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Save and create bills
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Record payment ──────────────────────────────────────────────────────────────────────────────────────────────
function PaymentDialog({ open, onClose, bill, run, busy, onReceipt }) {
  const [f, setF] = useState({});
  React.useEffect(() => {
    if (open && bill) setF({ amount: String(bill.balance), paid_on: todayLA(), method: "check" });
  }, [open, bill]);
  if (!bill) return null;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const amount = parseAmount(f.amount);
  const save = async () => {
    const args = { billId: bill.id, amount, paidOn: f.paid_on, method: f.method, reference: f.reference, notes: f.notes };
    const r = await run(async () => {
      await recordPayment({ ...args, dryRun: true });
      return recordPayment({ ...args, dryRun: false });
    }, "Payment recorded");
    if (r) { onClose(); onReceipt?.(r.id); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Record payment - {bill.number}</DialogTitle></DialogHeader>
        <p className="text-sm text-slate-600">Balance on this bill: <b>{money(bill.balance)}</b></p>
        <Field label="Amount received"><Input inputMode="decimal" value={f.amount || ""} onChange={set("amount")} /></Field>
        <Field label="Date received"><Input type="date" max={todayLA()} value={f.paid_on || ""} onChange={set("paid_on")} /></Field>
        <Field label="How it was paid">
          <select className="w-full h-9 rounded-md border px-2 text-sm" value={f.method || ""} onChange={set("method")}>
            {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </Field>
        <Field label={f.method === "check" ? "Check number" : "Reference (optional)"}>
          <Input value={f.reference || ""} onChange={set("reference")} />
        </Field>
        <Field label="Notes (optional)"><Input value={f.notes || ""} onChange={set("notes")} /></Field>
        {amount && amount > Number(bill.balance) ? <p className="text-sm text-red-700">That is more than the balance.</p> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !amount || amount > Number(bill.balance) || !f.paid_on || (f.method === "check" && !String(f.reference || "").trim())} onClick={save}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null} Record payment
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Early departure (first 30 days) ─────────────────────────────────────────────────────────────────────────────
function EarlyDepartureDialog({ open, onClose, placement, run, busy }) {
  const [departure, setDeparture] = useState("");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState(null);
  React.useEffect(() => { if (open) { setDeparture(""); setNote(""); setPreview(null); } }, [open]);
  if (!placement) return null;
  const check = async () => {
    const r = await run(() => earlyDeparture({ id: placement.id, departure, note, dryRun: true }));
    if (r) setPreview(r);
  };
  const save = async () => {
    const r = await run(() => earlyDeparture({ id: placement.id, departure, note, dryRun: false }), "Early departure recorded");
    if (r) onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Left in the first 30 days - {placement.resident_name}</DialogTitle></DialogHeader>
        <p className="text-sm text-slate-600">
          Under the agreement the facility then owes {EARLY_DEPARTURE_PCT}% of the fee instead of the full fee. Unpaid
          bills are voided and one new bill is made for what is still owed.
        </p>
        <Field label="Date the resident left">
          <Input type="date" max={todayLA()} value={departure} onChange={(e) => { setDeparture(e.target.value); setPreview(null); }} />
        </Field>
        <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {preview ? (
          <div className="rounded-md border bg-slate-50 p-3 text-sm space-y-1">
            <div className="flex justify-between"><span>Now owed in total</span><b>{money(preview.owed_total)}</b></div>
            <div className="flex justify-between"><span>Already paid</span><span>{money(preview.already_paid)}</span></div>
            <div className="flex justify-between"><span>New bill</span><b>{money(preview.new_bill)}</b></div>
            {Number(preview.overpaid) > 0 ? (
              <p className="text-amber-700">They have paid {money(preview.overpaid)} more than is now owed. Refund it outside the CRM.</p>
            ) : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {preview ? (
            <Button disabled={busy} onClick={save}>Confirm</Button>
          ) : (
            <Button disabled={busy || !departure} onClick={check}>Check</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Change the fee or plan ──────────────────────────────────────────────────────────────────────────────────────
function ReplanDialog({ open, onClose, placement, run, busy }) {
  const [f, setF] = useState({});
  React.useEffect(() => {
    if (open && placement) setF({ move_in_date: placement.move_in_date, monthly_rate: String(placement.monthly_rate), fee_amount: String(placement.fee_amount), fee_plan: placement.fee_plan, reason: "" });
  }, [open, placement]);
  if (!placement) return null;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const rate = parseAmount(f.monthly_rate);
  const fee = parseAmount(f.fee_amount);
  const save = async () => {
    const args = { id: placement.id, moveIn: f.move_in_date, rate, fee, plan: f.fee_plan, reason: f.reason };
    const r = await run(async () => { await replanPlacement({ ...args, dryRun: true }); return replanPlacement({ ...args, dryRun: false }); }, "Fee changed and bills re-made");
    if (r) onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Change fee or plan - {placement.resident_name}</DialogTitle></DialogHeader>
        <p className="text-sm text-slate-600">Only possible before any payment. The open bills are voided and new ones made.</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Move-in date"><Input type="date" value={f.move_in_date || ""} onChange={set("move_in_date")} /></Field>
          <Field label="Monthly rate"><Input value={f.monthly_rate || ""} onChange={set("monthly_rate")} /></Field>
          <Field label="Placement fee"><Input value={f.fee_amount || ""} onChange={set("fee_amount")} /></Field>
          <Field label="Plan">
            <select className="w-full h-9 rounded-md border px-2 text-sm" value={f.fee_plan || ""} onChange={set("fee_plan")}>
              {FEE_PLAN_KEYS.map((k) => <option key={k} value={k}>{FEE_PLANS[k].label}</option>)}
            </select>
          </Field>
        </div>
        <BillPreview bills={previewBills(fee, f.fee_plan, f.move_in_date)} />
        <Field label="Why is it changing?"><Input value={f.reason || ""} onChange={set("reason")} /></Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !rate || !fee || !String(f.reason || "").trim()} onClick={save}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── One reason box for cancel / void ────────────────────────────────────────────────────────────────────────────
function ReasonDialog({ open, onClose, title, help, action, run, busy }) {
  const [reason, setReason] = useState("");
  React.useEffect(() => { if (open) setReason(""); }, [open]);
  const save = async () => {
    const r = await run(() => action(reason), "Saved");
    if (r !== undefined) onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        {help ? <p className="text-sm text-slate-600">{help}</p> : null}
        <Field label="Reason"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Back</Button>
          <Button variant="destructive" disabled={busy || !reason.trim()} onClick={save}>Confirm</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HistoryDialog({ id, onClose }) {
  const q = useQuery({ queryKey: ["outside-placements", "history", id], queryFn: () => fetchHistory(id), enabled: !!id });
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
        <DialogHeader><DialogTitle>History</DialogTitle></DialogHeader>
        {q.isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : null}
        <ul className="space-y-2 text-sm">
          {(q.data || []).map((e, i) => (
            <li key={i} className="border-b pb-1">
              <span className="font-medium">{String(e.action).replace(/_/g, " ")}</span> ({e.entity}) - {e.by}, {fmtWhen(e.at)}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────────────────────────────────────────
export default function OutsidePlacements() {
  const qc = useQueryClient();
  const { busy, run } = useRun(qc);
  const [params, setParams] = useSearchParams();
  const q = useQuery({ queryKey: ["outside-placements", "overview"], queryFn: fetchOverview });
  const [dlg, setDlg] = useState(null); // { kind, row }
  const [historyId, setHistoryId] = useState(null);
  const tab = params.get("tab") || (params.get("bill") ? "bills" : "placements");

  const d = q.data;
  const partnerById = useMemo(() => Object.fromEntries((d?.partners || []).map((p) => [p.id, p])), [d]);
  const placementById = useMemo(() => Object.fromEntries((d?.placements || []).map((p) => [p.id, p])), [d]);
  const billById = useMemo(() => Object.fromEntries((d?.bills || []).map((b) => [b.id, b])), [d]);
  const focusBill = params.get("bill");
  const canMoney = !!d?.me?.can_money;
  // Arriving from a lead card (?lead=<id>): open the new placement form filled in from the lead.
  const leadParam = params.get("lead");
  const leadQ = useQuery({ queryKey: ["outside-placements", "lead", leadParam], queryFn: () => fetchForLead(leadParam), enabled: !!leadParam });
  const fromLead = leadQ.data?.lead && !leadQ.data.placement && !leadQ.data.lead.converted && leadQ.data.lead.status !== "closed_lost" ? leadQ.data.lead : null;
  React.useEffect(() => {
    if (fromLead && d) setDlg({ kind: "placement", row: null });
  }, [fromLead?.id, !!d]);
  const clearLead = () => { const p = new URLSearchParams(params); p.delete("lead"); setParams(p, { replace: true }); };

  const downloadBill = (bill) => {
    const placement = placementById[bill.placement_id];
    const doc = buildBillPdf({ bill, placement, partner: partnerById[placement?.partner_id], company: d.company, allBills: d.bills });
    doc.save(`${bill.number}.pdf`);
  };
  const downloadReceipt = (paymentId, fresh) => {
    const data = fresh || d;
    const payment = data.payments.find((p) => p.id === paymentId);
    if (!payment) return;
    const bill = data.bills.find((b) => b.id === payment.bill_id);
    const placement = data.placements.find((p) => p.id === bill?.placement_id);
    const partner = data.partners.find((p) => p.id === placement?.partner_id);
    buildReceiptPdf({ payment, bill, placement, partner, company: data.company }).save(`Receipt ${bill?.number || ""}.pdf`);
  };
  const open = (kind, row = null) => setDlg({ kind, row });
  const close = () => { if (dlg?.kind === "placement" && leadParam) clearLead(); setDlg(null); };
  const doOpen = (path) => openDoc(path).catch((e) => toast({ title: "Could not open the file", description: explainError(e), variant: "destructive" }));

  if (q.isLoading) return <div className="p-8"><Loader2 className="w-6 h-6 animate-spin" /></div>;
  if (q.error) {
    return (
      <div className="p-6">
        <PageHeader title="Outside Placements" />
        <p className="text-red-700 text-sm">{explainError(q.error)}</p>
      </div>
    );
  }
  const totals = billTotals(d.bills);

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader title="Outside Placements" description={`One-time placement fees billed by ${d.company?.name || "Sacramento Senior Placement LLC"} to facilities that are not ours.`} />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => open("partner")}><Building2 className="w-4 h-4 mr-1" /> Add placement partner</Button>
        <Button variant="outline" onClick={() => open("placement")}><Plus className="w-4 h-4 mr-1" /> New one-time placement</Button>
        <Button variant="ghost" onClick={() => q.refetch()}><RefreshCw className="w-4 h-4" /></Button>
      </div>
      {!d.company?.has_stripe ? (
        <p className="text-xs text-slate-500">
          This company has no card payment account, so bills carry check instructions instead of a pay link.
        </p>
      ) : null}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[["Billed", totals.billed], ["Paid", totals.paid], ["Open", totals.open], [`Late (${totals.lateCount})`, totals.late]].map(([l, v]) => (
          <div key={l} className={`rounded-lg border p-3 ${l.startsWith("Late") && totals.lateCount ? "border-red-300 bg-red-50" : "bg-white"}`}>
            <p className="text-xs text-slate-500">{l}</p>
            <p className="text-lg font-semibold">{money(v)}</p>
          </div>
        ))}
      </div>

      {leadParam && leadQ.data?.placement ? (
        <p className="text-sm rounded-md bg-sky-50 border border-sky-200 p-2">
          This lead is already placed at {leadQ.data.placement.partner_name}.{" "}
          <button className="underline" onClick={clearLead}>Close</button>
        </p>
      ) : null}
      {leadParam && leadQ.data?.lead?.converted ? (
        <p className="text-sm rounded-md bg-amber-50 border border-amber-200 p-2">
          This lead was converted to a resident in one of our homes, so it cannot be placed outside.{" "}
          <button className="underline" onClick={clearLead}>Close</button>
        </p>
      ) : null}
      {leadParam && !leadQ.data?.lead?.converted && leadQ.data?.lead?.status === "closed_lost" ? (
        <p className="text-sm rounded-md bg-amber-50 border border-amber-200 p-2">
          This lead is Closed – Lost. Reopen it on the pipeline first.{" "}
          <button className="underline" onClick={clearLead}>Close</button>
        </p>
      ) : null}
      <Tabs value={tab} onValueChange={(v) => { const p = new URLSearchParams(params); p.set("tab", v); p.delete("bill"); setParams(p, { replace: true }); }}>
        <TabsList>
          <TabsTrigger value="placements">Placements ({d.placements.length})</TabsTrigger>
          <TabsTrigger value="bills">Bills ({d.bills.filter((b) => b.status === "open").length} open)</TabsTrigger>
          <TabsTrigger value="partners">Partners ({d.partners.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="partners" className="space-y-3">
          {d.partners.length === 0 ? <p className="text-sm text-slate-500">No placement partners yet.</p> : null}
          {d.partners.map((p) => (
            <div key={p.id} className="rounded-lg border bg-white p-4 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-semibold">{p.name}</p>
                <Badge variant="outline">{p.kind === "company" ? "Company" : "Facility"}</Badge>
                <Badge className={p.contract_status === "signed" ? "bg-emerald-100 text-emerald-800" : p.contract_status === "sent" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-700"}>
                  {CONTRACT_STATUS_LABEL[p.contract_status]}{p.contract_signed_on ? ` ${fmtDate(p.contract_signed_on)}` : ""}
                </Badge>
                {p.legacy_agreement ? <Badge className="bg-violet-100 text-violet-800">Legacy partnership</Badge> : null}
                {!p.is_active ? <Badge variant="outline">Inactive</Badge> : null}
              </div>
              {p.legacy_agreement && p.legacy_note ? <p className="text-xs text-slate-500">Legacy: {p.legacy_note}</p> : null}
              <p className="text-sm text-slate-600">{[partnerAddress(p), p.phone, p.billing_email || p.email].filter(Boolean).join("  ·  ")}</p>
              {p.contact_name ? <p className="text-sm text-slate-600">Contact: {[p.contact_name, p.contact_title, p.contact_phone, p.contact_email].filter(Boolean).join(", ")}</p> : null}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => open("partner", p)}>Edit</Button>
                <Button size="sm" variant="outline" onClick={() => open("contract", p)}><FileSignature className="w-4 h-4 mr-1" /> Contract</Button>
                {p.contract_document_path ? (
                  <Button size="sm" variant="outline" onClick={() => doOpen(p.contract_document_path)}><FileText className="w-4 h-4 mr-1" /> View signed contract</Button>
                ) : null}
                {canMoney && !p.legacy_agreement && p.contract_status !== "signed" ? (
                  <Button size="sm" variant="outline" onClick={() => open("legacyOn", p)}>Legacy partnership (no contract)</Button>
                ) : null}
                {canMoney && p.legacy_agreement ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => setLegacy(p.id, false, null), "No longer a legacy partnership")}>Remove legacy</Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => setHistoryId(p.id)}><History className="w-4 h-4" /></Button>
              </div>
            </div>
          ))}
        </TabsContent>

        <TabsContent value="placements" className="space-y-3">
          {d.placements.length === 0 ? <p className="text-sm text-slate-500">No outside placements yet.</p> : null}
          {d.placements.map((pl) => {
            const bills = d.bills.filter((b) => b.placement_id === pl.id);
            const t = billTotals(bills);
            const partner = partnerById[pl.partner_id];
            return (
              <div key={pl.id} className="rounded-lg border bg-white p-4 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold">{pl.resident_name}</p>
                  <span className="text-sm text-slate-600">at {partner?.name}</span>
                  <Badge variant="outline">{PLACEMENT_STATUS_LABEL[pl.status]}</Badge>
                  <Badge variant="outline">{FEE_PLANS[pl.fee_plan]?.label}</Badge>
                  {pl.lead_id ? <Link to={`/leads/${pl.lead_id}`} className="text-xs underline text-sky-700">Lead card</Link> : null}
                  {t.lateCount ? <Badge className="bg-red-100 text-red-800"><AlertTriangle className="w-3 h-3 mr-1" /> Late</Badge> : null}
                  {t.billed > 0 && t.open === 0 ? <Badge className="bg-emerald-100 text-emerald-800"><CheckCircle2 className="w-3 h-3 mr-1" /> Fee paid</Badge> : null}
                </div>
                <p className="text-sm text-slate-600">
                  Move-in {fmtDate(pl.move_in_date)}  ·  monthly rate {money(pl.monthly_rate)}  ·  fee {money(pl.fee_amount)}  ·
                  paid {money(t.paid)}  ·  open {money(t.open)}
                  {pl.departure_date ? `  ·  left ${fmtDate(pl.departure_date)}` : ""}
                </p>
                {pl.status_note ? <p className="text-xs text-slate-500">{pl.status_note}</p> : null}
                {Number(pl.early_departure_overpaid) > 0 ? (
                  <p className="text-xs text-amber-700">Paid {money(pl.early_departure_overpaid)} more than the 30% owed after the early departure. Refund it outside the CRM.</p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  {pl.agreement_document_path ? (
                    <Button size="sm" variant="outline" onClick={() => doOpen(pl.agreement_document_path)}><FileText className="w-4 h-4 mr-1" /> Resident agreement</Button>
                  ) : (
                    <label className="inline-flex">
                      <input type="file" className="hidden" accept=".pdf,image/png,image/jpeg,image/webp"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) run(async () => updatePlacement(pl.id, { agreement_document_path: await uploadDoc(pl.partner_id, "agreement", file) }), "Agreement uploaded");
                        }} />
                      <span className="inline-flex items-center rounded-md border px-3 h-8 text-sm cursor-pointer hover:bg-slate-50"><Upload className="w-4 h-4 mr-1" /> Upload resident agreement</span>
                    </label>
                  )}
                  <Button size="sm" variant="outline" onClick={() => { const p = new URLSearchParams(params); p.set("tab", "bills"); p.set("placement", pl.id); setParams(p); }}>Bills ({bills.length})</Button>
                  {canMoney && pl.status === "active" ? (
                    <>
                      <Button size="sm" variant="outline" onClick={() => open("early", pl)}>Left in first 30 days</Button>
                      {t.paid === 0 ? <Button size="sm" variant="outline" onClick={() => open("replan", pl)}>Change fee or plan</Button> : null}
                      {t.paid === 0 ? <Button size="sm" variant="outline" onClick={() => open("cancel", pl)}>Cancel placement</Button> : null}
                    </>
                  ) : null}
                  <Button size="sm" variant="ghost" onClick={() => setHistoryId(pl.id)}><History className="w-4 h-4" /></Button>
                </div>
              </div>
            );
          })}
        </TabsContent>

        <TabsContent value="bills" className="space-y-2">
          {params.get("placement") ? (
            <p className="text-sm">
              Showing bills for {placementById[params.get("placement")]?.resident_name}.{" "}
              <button className="underline" onClick={() => { const p = new URLSearchParams(params); p.delete("placement"); setParams(p); }}>Show all</button>
            </p>
          ) : null}
          {d.bills
            .filter((b) => !params.get("placement") || b.placement_id === params.get("placement"))
            .filter((b) => !focusBill || b.id === focusBill || params.get("placement"))
            .map((b) => {
              const pl = placementById[b.placement_id];
              const st = billState(b);
              const pays = d.payments.filter((p) => p.bill_id === b.id);
              return (
                <div key={b.id} className={`rounded-lg border bg-white p-3 space-y-2 ${b.id === focusBill ? "ring-2 ring-sky-400" : ""}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold">{b.number}</p>
                    <Badge className={STATE_CLASS[st]}>{BILL_STATE_LABEL[st]}</Badge>
                    <span className="text-sm text-slate-600">{pl?.resident_name} at {partnerById[pl?.partner_id]?.name}</span>
                  </div>
                  <p className="text-sm text-slate-600">
                    {b.label} ({b.pct}%)  ·  {money(b.amount)}  ·  due {fmtDate(b.due_date)}  ·  late after {fmtDate(b.late_after)}
                    {"  ·  "}balance <b>{money(b.balance)}</b>
                    {b.sent_at ? `  ·  sent ${fmtDate(b.sent_at)}${b.sent_to ? ` to ${b.sent_to}` : ""}` : "  ·  not sent yet"}
                  </p>
                  {pays.length ? (
                    <ul className="text-xs text-slate-600 space-y-1">
                      {pays.map((p) => (
                        <li key={p.id} className={p.voided_at ? "line-through text-slate-400" : ""}>
                          {money(p.amount)} on {fmtDate(p.paid_on)} by {p.method}{p.reference ? ` #${p.reference}` : ""}
                          {p.voided_at ? ` (voided: ${p.void_reason})` : ""}
                          {!p.voided_at ? (
                            <>
                              {" "}<button className="underline" onClick={() => downloadReceipt(p.id)}>receipt</button>
                              {canMoney ? <>{" "}<button className="underline text-red-700" onClick={() => open("voidPayment", p)}>void</button></> : null}
                            </>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {b.status !== "void" ? (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => downloadBill(b)}><Download className="w-4 h-4 mr-1" /> Bill PDF</Button>
                      {b.status === "open" ? (
                        <Button size="sm" variant="outline" disabled={busy}
                          onClick={() => run(() => markBillSent(b.id, partnerById[pl?.partner_id]?.billing_email || partnerById[pl?.partner_id]?.email), "Marked sent")}>
                          <Send className="w-4 h-4 mr-1" /> Mark sent
                        </Button>
                      ) : null}
                      {canMoney && b.status === "open" ? (
                        <Button size="sm" onClick={() => open("payment", b)}>Record payment</Button>
                      ) : null}
                      {canMoney && b.status === "open" && Number(b.amount_paid) === 0 ? (
                        <Button size="sm" variant="ghost" className="text-red-700" onClick={() => open("voidBill", b)}>Void bill</Button>
                      ) : null}
                    </div>
                  ) : <p className="text-xs text-slate-400">{b.void_reason}</p>}
                </div>
              );
            })}
        </TabsContent>
      </Tabs>

      <PartnerDialog open={dlg?.kind === "partner"} partner={dlg?.row} onClose={close} run={run} busy={busy} />
      <ContractDialog open={dlg?.kind === "contract"} partner={dlg?.row} onClose={close} run={run} busy={busy} />
      <PlacementDialog open={dlg?.kind === "placement"} partners={d.partners} canMoney={canMoney} onClose={close} run={run} busy={busy} fromLead={fromLead}
        onSaved={(leadId) => { if (leadId) { qc.invalidateQueries({ queryKey: ["lead", leadId] }); qc.invalidateQueries({ queryKey: ["leads"] }); qc.invalidateQueries({ queryKey: ["lead-events"] }); qc.invalidateQueries({ queryKey: ["outside-placements", "lead"] }); } }} />
      <ReasonDialog open={dlg?.kind === "legacyOn"} title={`Legacy partnership - ${dlg?.row?.name || ""}`}
        help="An older partner whose agreement is not on file. Placements can be added without a signed contract. Say briefly why (for example: old arrangement, terms unknown)."
        action={(r) => setLegacy(dlg.row.id, true, r)} onClose={close} run={run} busy={busy} />
      <PaymentDialog open={dlg?.kind === "payment"} bill={dlg?.row ? billById[dlg.row.id] : null} onClose={close} run={run} busy={busy}
        onReceipt={async (id) => { const fresh = await qc.fetchQuery({ queryKey: ["outside-placements", "overview"], queryFn: fetchOverview }); downloadReceipt(id, fresh); }} />
      <EarlyDepartureDialog open={dlg?.kind === "early"} placement={dlg?.row} onClose={close} run={run} busy={busy} />
      <ReplanDialog open={dlg?.kind === "replan"} placement={dlg?.row} onClose={close} run={run} busy={busy} />
      <ReasonDialog open={dlg?.kind === "cancel"} title="Cancel placement" help="All unpaid bills are voided."
        action={(r) => cancelPlacement(dlg.row.id, r)} onClose={close} run={run} busy={busy} />
      <ReasonDialog open={dlg?.kind === "voidBill"} title="Void bill" action={(r) => voidBill(dlg.row.id, r)} onClose={close} run={run} busy={busy} />
      <ReasonDialog open={dlg?.kind === "voidPayment"} title="Void payment" help="The amount goes back onto the bill's balance."
        action={(r) => voidPayment(dlg.row.id, r)} onClose={close} run={run} busy={busy} />
      <HistoryDialog id={historyId} onClose={() => setHistoryId(null)} />
    </div>
  );
}
