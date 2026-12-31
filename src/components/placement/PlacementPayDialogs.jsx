import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertTriangle, Info } from "lucide-react";
import { todayLA } from "@/lib/dateLA";
import { CompanyPaymentMethods } from "@/components/placement/CompanyPaymentMethods";
import {
  createCompanyVendor, fetchPayOptions, recordPlacementPayout, searchPlacementVendors, setCompanyVendor,
} from "@/lib/placementPayoutsApi";
import { defaultBankId, homeLine, mechanismLabel, methodNeedsReference, payMethodLabel, payMethodsFor, payerMismatch, suggestedPayerLlc } from "@/lib/placementPayouts";

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const selectCls = "h-10 w-full rounded-md border border-input bg-background px-2 text-sm";

/**
 * Pay ONE placement line or outside-company row. Two steps, both through
 * record_placement_payout: a dry-run preview (writes nothing), then Confirm.
 * The amount is never typed here: the database takes it from the row. Any change
 * to an input clears the preview, so Confirm always matches what was shown.
 *
 * target: { kind: 'line' | 'company_item', id, payee, amount, mechanism, home }
 * home (company rows): { facility_id, label, llc_id, llc_name } - the home the resident
 * moved into; its company is pre-selected as the payer (a different choice only warns).
 * A bank account is pre-selected only when the chosen company has exactly one active one.
 */
export function PayDialog({ target, onClose, onPaid }) {
  const open = !!target;
  const optionsQ = useQuery({ queryKey: ["placement-pay-options"], queryFn: fetchPayOptions, enabled: open, staleTime: 60_000 });
  const opts = optionsQ.data || null;
  const isLine = target?.kind === "line";
  const methods = payMethodsFor(target);

  const [llc, setLlc] = useState(() => suggestedPayerLlc(target));
  const [bank, setBank] = useState("");
  const [method, setMethod] = useState("ach");
  const [payDate, setPayDate] = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [preview, setPreview] = useState(null);
  const [previewKey, setPreviewKey] = useState("");
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!target) return;
    setLlc(suggestedPayerLlc(target, opts?.pay_llc || "LLC-0014")); setBank(""); setMethod("ach"); setPayDate(todayLA());
    setReference(""); setNotes(""); setPreview(null); setPreviewKey(""); setError(null);
  }, [target?.kind, target?.id, opts?.pay_llc]);

  const banks = useMemo(() => (opts?.banks || []).filter((b) => b.llc_id === llc), [opts, llc]);
  useEffect(() => {
    const only = defaultBankId(banks);
    if (only) setBank(only);
    else if (!banks.some((b) => b.id === bank)) setBank("");
  }, [banks, bank]);

  const inputKey = JSON.stringify([llc, bank, method, payDate, reference.trim(), notes.trim()]);
  const fresh = !!preview && previewKey === inputKey;
  const ready = !!llc && !!bank && !!payDate && !!method && (!methodNeedsReference(method) || reference.trim() !== "");
  const args = (dryRun) => ({ kind: target.kind, id: target.id, llcId: llc, payDate, method, reference, bankAccountId: bank, notes, dryRun });

  const previewM = useMutation({
    mutationFn: () => recordPlacementPayout(args(true)),
    onSuccess: (r) => {
      if (r?.ok) { setPreview(r); setPreviewKey(inputKey); setError(null); }
      else { setPreview(null); setError(r?.error || "This payment can't be recorded."); }
    },
    onError: (e) => { setPreview(null); setError(e?.message || String(e)); },
  });
  const payM = useMutation({
    mutationFn: () => recordPlacementPayout(args(false)),
    onSuccess: (r) => {
      if (r?.ok) onPaid?.(r);
      else { setPreview(null); setError(r?.error || "The payment could not be recorded."); }
    },
    onError: (e) => { setPreview(null); setError(/42501|not authorized/i.test(e?.message || e?.code || "") ? "Only the payout team can record placement payouts." : e?.message || String(e)); },
  });
  const busy = previewM.isPending || payM.isPending;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v && !busy) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto" data-testid="pay-dialog">
        <DialogHeader><DialogTitle>Pay {target?.payee}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">
          {target ? `${USD.format(Number(target.amount || 0))} — the amount is set by the placement and can't be changed here. ` : ""}
          {mechanismLabel(target?.mechanism)}.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label className="text-xs">Paid from</Label>
            <select className={selectCls} value={llc} disabled={isLine} onChange={(e) => setLlc(e.target.value)} data-testid="pay-llc">
              {!llc && <option value="">Choose the paying company…</option>}
              {(opts?.llcs || []).map((l) => <option key={l.llc_id} value={l.llc_id}>{l.name} ({l.llc_id})</option>)}
              {!opts && llc && <option value={llc}>{llc}</option>}
            </select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Bank account</Label>
            <select className={selectCls} value={bank} onChange={(e) => setBank(e.target.value)} data-testid="pay-bank">
              <option value="">{banks.length ? "Choose…" : "No active account"}</option>
              {banks.map((b) => <option key={b.id} value={b.id}>{b.bank_name} …{b.last_four}{b.account_name ? ` · ${String(b.account_name).trim()}` : ""}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Method</Label>
            <select className={selectCls} value={method} onChange={(e) => setMethod(e.target.value)} data-testid="pay-method">
              {methods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Payment date</Label>
            <Input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label className="text-xs">{method === "check" ? "Check number — required" : "Reference / confirmation # (optional)"}</Label>
            <Input value={reference} onChange={(e) => setReference(e.target.value)} />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label className="text-xs">Note (optional)</Label>
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </div>

        {!isLine && target && (
          <div className="rounded-md border px-3 py-2 text-xs" data-testid="pay-home">
            <span className="text-muted-foreground">Resident's home: </span><b>{homeLine(target.home)}</b>
            <span className="text-muted-foreground"> — {target.home?.llc_id ? "this company is pre-selected as the payer and the cost is booked to this home." : "the cost will not be booked to a home; choose the paying company yourself."}</span>
          </div>
        )}
        {target?.homeCheckWarning && (
          <div className="flex gap-2 text-xs text-red-800 rounded border border-red-200 bg-red-50 p-2" data-testid="pay-home-check-warning">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{target.homeCheckWarning}
          </div>
        )}
        {!isLine && target?.company && <CompanyPaymentMethods company={target.company} selectedLlc={llc} />}
        {!preview && payerMismatch(target, llc) && (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex gap-2" data-testid="pay-payer-warning">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              {payerMismatch(target, llc).homeLabel} belongs to {payerMismatch(target, llc).homeLlcName} ({payerMismatch(target, llc).homeLlc}), but you are paying from a different company. You can still continue.
            </span>
          </div>
        )}

        {error && (
          <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 flex gap-2" role="alert" data-testid="pay-error">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /><span>{error}</span>
          </div>
        )}

        {preview && (
          <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm space-y-1" data-testid="pay-preview">
            <div className="font-semibold">{fresh ? "Preview — nothing has been recorded yet" : "Preview is out of date — preview again"}</div>
            <dl className="grid grid-cols-[8rem_1fr] gap-x-2 gap-y-0.5 text-xs">
              <dt className="text-muted-foreground">Payee</dt><dd>{preview.payee_name}</dd>
              <dt className="text-muted-foreground">Amount</dt><dd className="font-medium">{USD.format(Number(preview.amount))}</dd>
              <dt className="text-muted-foreground">Paying company</dt><dd>{preview.llc_name} ({preview.llc_id})</dd>
              {preview.kind === "company_item" && (
                <><dt className="text-muted-foreground">Home (cost)</dt>
                  <dd data-testid="pay-preview-home">{preview.home ? `${preview.home.label} · ${preview.home.llc_name} (${preview.home.llc_id})` : "No home found: not booked to a home"}</dd></>
              )}
              <dt className="text-muted-foreground">Bank</dt><dd>{preview.bank_name} …{preview.bank_last_four}</dd>
              <dt className="text-muted-foreground">Method</dt><dd>{payMethodLabel(preview.method)}{preview.reference ? ` · ${preview.reference}` : ""}</dd>
              <dt className="text-muted-foreground">Date</dt><dd>{preview.pay_date}</dd>
              <dt className="text-muted-foreground">Category</dt><dd>{preview.category_code} {preview.category_name}</dd>
              <dt className="text-muted-foreground">Records</dt>
              <dd>{(preview.writes || []).map((w) => (w === "check_register" ? "Check Register entry" : "Payment (1099 ledger)")).join(" + ")}</dd>
              <dt className="text-muted-foreground">Memo</dt><dd>{preview.memo}</dd>
            </dl>
            {(preview.warnings || []).map((w, i) => (
              <div key={i} className="flex gap-2 text-xs text-amber-800" data-testid="pay-warning"><AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />{w}</div>
            ))}
            {(preview.info || []).map((w, i) => (
              <div key={i} className="flex gap-2 text-xs text-sky-800"><Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />{w}</div>
            ))}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="outline" disabled={!ready || busy} onClick={() => previewM.mutate()} data-testid="pay-preview-btn">
            {previewM.isPending ? "Checking…" : "Preview payment"}
          </Button>
          <Button disabled={!fresh || busy} onClick={() => payM.mutate()} data-testid="pay-confirm-btn">
            {payM.isPending ? "Recording…" : "Confirm and record payment"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Choose (or create) the vendor an outside company is paid through. Creating
 * takes a NAME only: no tax ID, W-9 or address is entered here (those go on
 * /vendors), so the first payment shows a "No W-9 on file" warning.
 */
export function VendorDialog({ state, currentName, onClose, onDone, onError }) {
  const company = state?.company;
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  useEffect(() => { if (company) { setQ(""); setName(company); } }, [company]);
  const searchQ = useQuery({
    queryKey: ["placement-vendor-search", q.trim()],
    queryFn: () => searchPlacementVendors(q.trim()),
    enabled: !!company && q.trim().length >= 2,
  });
  const chooseM = useMutation({ mutationFn: (id) => setCompanyVendor(company, id), onSuccess: onDone, onError });
  const createM = useMutation({ mutationFn: () => createCompanyVendor(company, name.trim()), onSuccess: onDone, onError });
  const results = searchQ.data || [];
  return (
    <Dialog open={!!state} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-md" data-testid="vendor-dialog">
        <DialogHeader><DialogTitle>Vendor for {company}</DialogTitle></DialogHeader>
        {currentName && <p className="text-xs text-muted-foreground">Currently: {currentName}</p>}
        <div className="space-y-1">
          <Label className="text-xs">Find an existing vendor</Label>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type at least 2 letters" />
          {q.trim().length >= 2 && (
            <ul className="mt-1 divide-y rounded-md border text-sm" data-testid="vendor-results">
              {results.length === 0 && <li className="px-2 py-1.5 text-xs text-muted-foreground">{searchQ.isFetching ? "Searching…" : "No vendor with that name."}</li>}
              {results.map((v) => (
                <li key={v.id} className="px-2 py-1.5 flex items-center gap-2">
                  <span className="flex-1">{v.name}{v.has_w9 ? "" : <span className="text-xs text-amber-700"> · no W-9</span>}</span>
                  <Button size="sm" disabled={chooseM.isPending} onClick={() => chooseM.mutate(v.id)}>Use this vendor</Button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="space-y-1 border-t pt-3">
          <Label className="text-xs">Or create a new vendor (name only)</Label>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          <p className="text-xs text-muted-foreground">
            No tax ID, W-9 or address is entered here. Add them on Vendors before year-end; until then a payment shows a "No W-9 on file" warning.
          </p>
          <Button size="sm" variant="outline" disabled={createM.isPending || name.trim().length < 2} onClick={() => createM.mutate()} data-testid="vendor-create-btn">
            {createM.isPending ? "Creating…" : "Create vendor from this name"}
          </Button>
        </div>
        <DialogFooter><Button variant="ghost" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
