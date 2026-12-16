import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  fetchCompanyPaymentMethods, fetchPayOptions, removeCompanyPaymentMethod, saveCompanyPaymentMethod,
} from "@/lib/placementPayoutsApi";
import {
  COMPANY_PAY_METHODS, companyPayMethodLabel, groupMethodsByLlc, paymentMethodBlocker,
} from "@/lib/placementPaymentMethods";

const selectCls = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
const EMPTY = { id: null, llcId: "", method: "zelle", details: "", note: "" };

/**
 * How an outside placement company is paid, per paying LLC. Reference only.
 * editable: the saved-terms dialog (add / edit / remove).
 * Read-only (Pay dialog): selectedLlc is listed first and marked.
 */
export function CompanyPaymentMethods({ company, editable = false, selectedLlc = null }) {
  const qc = useQueryClient();
  const key = ["placement-company-pay-methods", (company || "").trim().toLowerCase()];
  const q = useQuery({ queryKey: key, queryFn: () => fetchCompanyPaymentMethods(company), enabled: !!company, retry: false });
  const optsQ = useQuery({ queryKey: ["placement-pay-options"], queryFn: fetchPayOptions, enabled: editable, staleTime: 60_000 });
  const [form, setForm] = useState(null);
  const [error, setError] = useState(null);

  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const saveM = useMutation({
    mutationFn: () => saveCompanyPaymentMethod({ company, ...form }),
    onSuccess: () => { setForm(null); setError(null); refresh(); },
    onError: (e) => setError(e?.message || String(e)),
  });
  const removeM = useMutation({
    mutationFn: (id) => removeCompanyPaymentMethod(id),
    onSuccess: () => { setError(null); refresh(); },
    onError: (e) => setError(e?.message || String(e)),
  });

  if (q.error?.missing) return null; // migration not applied yet
  const groups = groupMethodsByLlc(q.data || [], selectedLlc);
  const blocker = form ? paymentMethodBlocker(form) : null;
  const methodDef = COMPANY_PAY_METHODS.find((m) => m.value === form?.method);

  return (
    <div className="space-y-2 rounded-md border px-3 py-2" data-testid="company-pay-methods">
      <div className="text-xs font-semibold">How to pay {company}, by paying company</div>
      {q.isLoading && <div className="text-xs text-muted-foreground">Loading…</div>}
      {!q.isLoading && groups.length === 0 && (
        <div className="text-xs text-muted-foreground">Nothing saved yet{editable ? "." : ". Add it under “Edit saved terms”."}</div>
      )}
      {groups.map((g) => (
        <div key={g.llc_id} className={`text-xs ${g.selected ? "rounded bg-emerald-50 px-2 py-1" : ""}`} data-testid="company-pay-methods-llc">
          <div className="font-medium">{g.llc_name} ({g.llc_id}){g.selected ? " · paying now" : ""}</div>
          <ul className="ml-3 list-disc">
            {g.methods.map((m) => (
              <li key={m.id}>
                <span className="font-medium">{companyPayMethodLabel(m.method)}</span>
                {m.details ? `: ${m.details}` : ""}
                {m.note ? <span className="text-muted-foreground"> ({m.note})</span> : null}
                {editable && (
                  <>
                    {" "}
                    <button type="button" className="text-sky-700 underline" onClick={() => setForm({ id: m.id, llcId: m.llc_id, method: m.method, details: m.details || "", note: m.note || "" })}>Edit</button>
                    {" "}
                    <button type="button" className="text-red-700 underline" disabled={removeM.isPending} onClick={() => removeM.mutate(m.id)}>Remove</button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {selectedLlc && !editable && groups.length > 0 && !groups.some((g) => g.selected) && (
        <div className="text-xs text-amber-800">Nothing saved for the company you are paying from.</div>
      )}

      {editable && !form && (
        <Button type="button" size="sm" variant="outline" onClick={() => setForm({ ...EMPTY })}>Add a payment method</Button>
      )}
      {editable && form && (
        <div className="space-y-2 border-t pt-2">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Paying company</Label>
              <select className={selectCls} value={form.llcId} onChange={(e) => setForm((f) => ({ ...f, llcId: e.target.value }))}>
                <option value="">Choose…</option>
                {(optsQ.data?.llcs || []).map((l) => <option key={l.llc_id} value={l.llc_id}>{l.name} ({l.llc_id})</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Method</Label>
              <select className={selectCls} value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}>
                {COMPANY_PAY_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">{methodDef?.detailsLabel || "Details"}{methodDef?.needsDetails ? " — required" : ""}</Label>
            <Input value={form.details} maxLength={500} onChange={(e) => setForm((f) => ({ ...f, details: e.target.value }))} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Note (optional)</Label>
            <Input value={form.note} maxLength={500} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
          </div>
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={!!blocker || saveM.isPending} title={blocker || ""} onClick={() => saveM.mutate()}>
              {saveM.isPending ? "Saving…" : form.id ? "Save change" : "Save method"}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setForm(null); setError(null); }}>Cancel</Button>
            {blocker && <span className="self-center text-xs text-muted-foreground">{blocker}</span>}
          </div>
        </div>
      )}
      {error && <div className="text-xs text-red-700" role="alert">{error}</div>}
    </div>
  );
}
