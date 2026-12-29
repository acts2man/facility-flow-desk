// Rate form dialog: asks each choice on the Rate Disclosure & Change Addendum so the form generates filled in.
// Used by the lead admission packet card and the resident Admission Packet generator. Nothing is saved; the
// answers only fill the document. Rules: src/lib/rateFormDialog.js (which uses the edge function's own checks).
import React, { useEffect, useMemo, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { AlertTriangle } from "lucide-react";
import {
  TYPE_OPTIONS,
  CORRECTED_OPTIONS,
  BASIS_OPTIONS,
  reasonOptions,
  emptyRateForm,
  INITIAL_REASON,
  toRateFormPayload,
  rateFormErrors,
  suggestedTotal,
  toggleIn,
} from "@/lib/rateFormDialog";

function Section({ title, children }) {
  return (
    <div className="space-y-2 border-t pt-3 first:border-t-0 first:pt-0">
      <p className="text-sm font-semibold text-gray-800">{title}</p>
      {children}
    </div>
  );
}

function CheckRow({ checked, onChange, children }) {
  return (
    <label className="flex items-start gap-2 text-sm cursor-pointer">
      <Checkbox className="mt-0.5" checked={checked} onCheckedChange={onChange} />
      <span>{children}</span>
    </label>
  );
}

function PerToggle({ value, onChange }) {
  return (
    <div className="inline-flex rounded-md border overflow-hidden text-xs">
      {["day", "month"].map((p) => (
        <button
          type="button"
          key={p}
          onClick={() => onChange(p)}
          className={`px-2 py-1 ${value === p ? "bg-primary text-primary-foreground" : "bg-white text-gray-700"}`}
        >
          per {p}
        </button>
      ))}
    </div>
  );
}

function Amount({ label, amount, per, onAmount, onPer }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Label className="text-xs w-36">{label}</Label>
      <span className="text-sm text-gray-500">$</span>
      <Input className="w-32 h-8" inputMode="decimal" value={amount} onChange={(e) => onAmount(e.target.value)} placeholder="0.00" />
      <PerToggle value={per} onChange={onPer} />
    </div>
  );
}

function RateBlock({ title, block, variant, showTotal, onChange }) {
  const set = (k) => (v) => onChange({ ...block, [k]: v });
  const suggested = suggestedTotal(block, variant);
  const totalLabel = variant === "private_pay" ? "Total monthly rate" : "Total monthly cost";
  return (
    <div className="space-y-2 rounded-md border p-2">
      <p className="text-xs font-medium text-gray-600">{title}</p>
      <Amount label="Resident's portion" amount={block.resident_amount} per={block.resident_per} onAmount={set("resident_amount")} onPer={set("resident_per")} />
      {variant === "program_funded" && (
        <>
          <Amount label="Program portion" amount={block.program_amount} per={block.program_per} onAmount={set("program_amount")} onPer={set("program_per")} />
          <div className="flex flex-wrap items-center gap-2">
            <Label className="text-xs w-36">Funding source</Label>
            <Input className="h-8 flex-1 min-w-[10rem]" value={block.funding_source} onChange={(e) => set("funding_source")(e.target.value)} placeholder="e.g. MasterCare Wrap" />
          </div>
        </>
      )}
      {showTotal && (
        <div className="flex flex-wrap items-center gap-2">
          <Label className="text-xs w-36">{totalLabel}</Label>
          <span className="text-sm text-gray-500">$</span>
          <Input className="w-32 h-8" inputMode="decimal" value={block.total} onChange={(e) => set("total")(e.target.value)} placeholder={suggested || "0.00"} />
          <span className="text-[11px] text-muted-foreground">
            {suggested ? `Left blank, the form shows $${suggested}.` : "Type it when a portion is per day."}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * props: open, onOpenChange, variant ('private_pay' | 'program_funded'), defaults (see emptyRateForm),
 *        onSubmit(rateForm), onSkip() (generate the rate form blank), busy.
 */
export default function RateFormDialog({ open, onOpenChange, variant, defaults, onSubmit, onSkip, busy, rateOnFile }) {
  const [state, setState] = useState(() => emptyRateForm(defaults));
  const [showErrors, setShowErrors] = useState(false);
  const [useOnFile, setUseOnFile] = useState(false);
  // A fresh form each time it opens, from the current defaults.
  useEffect(() => {
    if (open) {
      setState(emptyRateForm(defaults));
      setShowErrors(false);
      setUseOnFile(false);
    }
  }, [open]);

  // Optional: fill the NEW rate from the billing profile; every amount stays editable. Unticking clears it again.
  function toggleOnFile() {
    const next = !useOnFile;
    setUseOnFile(next);
    setState((s) => ({
      ...s,
      new: next && rateOnFile?.available ? { ...rateOnFile.block } : { resident_amount: "", resident_per: "month", program_amount: "", program_per: "month", funding_source: "", total: "" },
    }));
  }

  const errors = useMemo(() => rateFormErrors(state, variant), [state, variant]);
  const set = (k) => (v) => setState((s) => ({ ...s, [k]: v }));
  const isProgram = variant === "program_funded";

  function submit() {
    if (errors.length) {
      setShowErrors(true);
      return;
    }
    onSubmit(toRateFormPayload(state, variant));
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Rate form ({isProgram ? "Program-Funded" : "Private Pay"})</DialogTitle>
          <DialogDescription>
            Your answers tick the boxes and fill the blanks on the Rate Disclosure & Change Addendum. They are not saved
            anywhere else.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <Section title="Type of addendum">
            {TYPE_OPTIONS.map((t) => (
              <label key={t.value} className="flex items-start gap-2 text-sm cursor-pointer">
                <input
                  type="radio"
                  name="rate-form-type"
                  className="mt-1"
                  checked={state.type === t.value}
                  onChange={() => setState((s) => {
                    const rest = s.reasons.filter((r) => r !== INITIAL_REASON);
                    const reasons = t.value === "initial" ? (rest.length ? s.reasons : [INITIAL_REASON]) : rest;
                    return { ...s, type: t.value, reasons, include_previous: t.value !== "initial" ? true : s.include_previous };
                  })}
                />
                <span><span className="font-medium">{t.label}</span> <span className="text-muted-foreground">({t.hint})</span></span>
              </label>
            ))}
            {state.type === "correction" && (
              <div className="ml-6 space-y-2">
                <p className="text-xs text-muted-foreground">Document being corrected</p>
                {CORRECTED_OPTIONS.map((o) => (
                  <CheckRow key={o.value} checked={state.corrected_documents.includes(o.value)} onChange={() => set("corrected_documents")(toggleIn(state.corrected_documents, o.value))}>
                    {o.label}
                  </CheckRow>
                ))}
                <div className="flex items-center gap-2">
                  <Label className="text-xs w-24">Dated</Label>
                  <Input type="date" className="h-8 w-44" value={state.corrected_dated} onChange={(e) => set("corrected_dated")(e.target.value)} />
                </div>
                <div>
                  <Label className="text-xs">Nature of the error being corrected</Label>
                  <Textarea rows={2} value={state.correction_nature} onChange={(e) => set("correction_nature")(e.target.value)} className="mt-1" />
                </div>
              </div>
            )}
          </Section>

          <Section title="Resident information">
            <div className="flex flex-wrap items-center gap-2">
              <Label className="text-xs w-44">Responsible party (if any)</Label>
              <Input className="h-8 flex-1 min-w-[12rem]" value={state.responsible_party} onChange={(e) => set("responsible_party")(e.target.value)} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Label className="text-xs w-44">Original admission date</Label>
              <Input type="date" className="h-8 w-44" value={state.original_admission_date} onChange={(e) => set("original_admission_date")(e.target.value)} />
            </div>
          </Section>

          <Section title="Reason (tick all that apply)">
            {reasonOptions(variant).map((r) => (
              <CheckRow key={r.value} checked={state.reasons.includes(r.value)} onChange={() => set("reasons")(toggleIn(state.reasons, r.value))}>
                {r.label}
              </CheckRow>
            ))}
            {state.reasons.includes("other") && (
              <Input className="h-8 ml-6" placeholder="Other reason" value={state.reason_other} onChange={(e) => set("reason_other")(e.target.value)} />
            )}
          </Section>

          <Section title="Effective date">
            <Input type="date" className="h-8 w-44" value={state.effective_date} onChange={(e) => set("effective_date")(e.target.value)} />
          </Section>

          <Section title="Rates">
            <CheckRow checked={state.include_previous} onChange={() => set("include_previous")(!state.include_previous)}>
              Fill in the previous rate too
            </CheckRow>
            {state.include_previous && (
              <RateBlock title="Previous rate" block={state.previous} variant={variant} showTotal={!isProgram} onChange={set("previous")} />
            )}
            {rateOnFile && (
              <div>
                <CheckRow checked={useOnFile} onChange={toggleOnFile}>Use the rate on file (from the billing profile)</CheckRow>
                {useOnFile && <p className="text-[11px] text-muted-foreground ml-6">{rateOnFile.note}</p>}
                {!rateOnFile.available && !useOnFile && <p className="text-[11px] text-muted-foreground ml-6">{rateOnFile.note}</p>}
              </div>
            )}
            <RateBlock title="New / corrected rate (required)" block={state.new} variant={variant} showTotal onChange={set("new")} />
          </Section>

          {isProgram && (
            <Section title="Basis for new rate">
              {BASIS_OPTIONS.map((b) => (
                <CheckRow key={b.value} checked={state.basis.includes(b.value)} onChange={() => set("basis")(toggleIn(state.basis, b.value))}>
                  {b.label}
                </CheckRow>
              ))}
              {state.basis.includes("authorization_letter") && (
                <div className="flex items-center gap-2 ml-6">
                  <Label className="text-xs w-24">Letter dated</Label>
                  <Input type="date" className="h-8 w-44" value={state.basis_letter_date} onChange={(e) => set("basis_letter_date")(e.target.value)} />
                </div>
              )}
              {state.basis.includes("other") && (
                <Input className="h-8 ml-6" placeholder="Other basis" value={state.basis_other} onChange={(e) => set("basis_other")(e.target.value)} />
              )}
            </Section>
          )}

          {showErrors && errors.length > 0 && (
            <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2 space-y-1">
              {errors.map((e) => (
                <p key={e} className="flex items-start gap-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />{e}</p>
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="ghost" onClick={onSkip} disabled={busy}>Generate it blank instead</Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
            <Button onClick={submit} disabled={busy}>Fill in and generate</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
