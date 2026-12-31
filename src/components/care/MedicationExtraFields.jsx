// Form block and row display for the optional prescription / pharmacy / administration fields (migration 20270103170000).
// Lives in its own file so MARTab.jsx only needs one-line hooks (it is also edited by the overseer portal and medication access work).
import React, { useId } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MED_INSTRUCTIONS_MAX, MED_SCALE_MAX, CHANGE_STATUSES, CHANGE_STATUS_LABELS, WEEKDAYS, medFieldsErrors, medDetailRows } from "@/lib/medicationFields";

/** Controlled by the same { form, setForm } pair MedicationFormFields already uses. */
export function MedicationExtraFields({ form, setForm }) {
  const uid = useId();
  const id = (name) => `${uid}-${name}`;
  const set = (patch) => setForm({ ...form, ...patch });
  const text = (field) => (e) => set({ [field]: e.target.value });
  const times = Array.isArray(form.administration_times) ? form.administration_times : [];
  const errors = medFieldsErrors(form);
  const instructions = form.instructions || "";
  const days = Array.isArray(form.days_of_week) ? form.days_of_week : [];

  return (
    <div className="border-t pt-3 space-y-3" data-testid="med-extra-fields">
      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Prescription &amp; administration (optional)</p>
      <div className="max-h-[35vh] overflow-y-auto pr-1 space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div><Label htmlFor={id("rx")}>Rx Number</Label><Input id={id("rx")} value={form.prescription_number || ""} onChange={text("prescription_number")} /></div>
          <div>
            <Label htmlFor={id("refills")}>Refills</Label>
            <Input id={id("refills")} type="number" min="0" step="1" inputMode="numeric" value={form.refills ?? ""} onChange={text("refills")} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><Label htmlFor={id("pharmacy")}>Pharmacy</Label><Input id={id("pharmacy")} value={form.pharmacy || ""} onChange={text("pharmacy")} /></div>
          <div><Label htmlFor={id("quantity")}>Quantity</Label><Input id={id("quantity")} value={form.quantity || ""} onChange={text("quantity")} placeholder="e.g. 30 tablets" /></div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><Label htmlFor={id("filled")}>Date Filled</Label><Input id={id("filled")} type="date" value={form.date_filled || ""} onChange={text("date_filled")} /></div>
          <div><Label htmlFor={id("expires")}>Expiration Date</Label><Input id={id("expires")} type="date" value={form.expiration_date || ""} onChange={text("expiration_date")} /></div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><Label htmlFor={id("bottlestart")}>Date this bottle was started</Label><Input id={id("bottlestart")} type="date" value={form.bottle_start_date || ""} onChange={text("bottle_start_date")} /></div>
          <div>
            <Label htmlFor={id("supply")}>Days of supply</Label>
            <Input id={id("supply")} type="number" min="1" step="1" inputMode="numeric" value={form.days_supply ?? ""} onChange={text("days_supply")} placeholder="e.g. 90" />
          </div>
        </div>
        <p className="text-xs text-muted-foreground -mt-1">A refill replaces the fill and expiration dates; only the current ones are kept.</p>
        <div>
          <Label htmlFor={id("custody")}>Control / Custody</Label>
          <Input id={id("custody")} value={form.control_custody || ""} onChange={text("control_custody")} placeholder="e.g. Locked box, count sheet" />
        </div>
        <div>
          <Label>Administration Times</Label>
          <div className="space-y-2 mt-1">
            {times.map((t, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  type="time"
                  aria-label={`Administration time ${i + 1}`}
                  value={t || ""}
                  onChange={(e) => set({ administration_times: times.map((x, j) => (j === i ? e.target.value : x)) })}
                />
                <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label={`Remove time ${i + 1}`} onClick={() => set({ administration_times: times.filter((_, j) => j !== i) })}>
                  <X className="w-3.5 h-3.5" />
                </Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => set({ administration_times: [...times, ""] })}>
              <Plus className="w-3 h-3 mr-1" />Add time
            </Button>
          </div>
        </div>
        <div>
          <Label htmlFor={id("instr")}>Instructions</Label>
          <Textarea id={id("instr")} rows={3} value={instructions} onChange={text("instructions")} />
          <p className="text-xs text-muted-foreground mt-1">{instructions.length}/{MED_INSTRUCTIONS_MAX}</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor={id("status")}>Status on discharge list</Label>
            <select id={id("status")} className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm" value={form.change_status || ""} onChange={text("change_status")}>
              <option value="">Not from a discharge list</option>
              {CHANGE_STATUSES.map((c) => <option key={c} value={c}>{CHANGE_STATUS_LABELS[c]}</option>)}
            </select>
          </div>
          <div><Label htmlFor={id("duration")}>Duration / refill by</Label><Input id={id("duration")} value={form.duration_note || ""} onChange={text("duration_note")} placeholder="e.g. 21 days, refill by primary doctor" /></div>
        </div>
        <div>
          <Label>Only on these days (leave all off for every day)</Label>
          <div className="flex flex-wrap gap-3 mt-1">
            {WEEKDAYS.map((d) => (
              <label key={d.n} className="flex items-center gap-1 text-sm cursor-pointer">
                <input type="checkbox" className="h-4 w-4" aria-label={d.long} checked={days.includes(d.n)}
                  onChange={(e) => set({ days_of_week: e.target.checked ? [...days, d.n] : days.filter((x) => x !== d.n) })} />
                {d.short}
              </label>
            ))}
          </div>
        </div>
        <div>
          <Label htmlFor={id("scale-meals")}>Sliding scale with meals</Label>
          <Textarea id={id("scale-meals")} rows={3} value={form.sliding_scale_meals || ""} onChange={text("sliding_scale_meals")} placeholder="e.g. 151-200 = 1 unit ..." />
          <p className="text-xs text-muted-foreground mt-1">{(form.sliding_scale_meals || "").length}/{MED_SCALE_MAX}</p>
        </div>
        <div>
          <Label htmlFor={id("scale-bed")}>Sliding scale at bedtime (its own scale)</Label>
          <Textarea id={id("scale-bed")} rows={3} value={form.sliding_scale_bedtime || ""} onChange={text("sliding_scale_bedtime")} />
          <p className="text-xs text-muted-foreground mt-1">{(form.sliding_scale_bedtime || "").length}/{MED_SCALE_MAX}</p>
        </div>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" className="h-4 w-4" checked={form.is_supply === true} onChange={(e) => set({ is_supply: e.target.checked })} />
          This is a supply (test strips, pen needles), not a drug
        </label>
        <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-2">
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" className="h-4 w-4" checked={form.needs_clarification === true} onChange={(e) => set({ needs_clarification: e.target.checked })} />
            Needs a call to the prescriber or pharmacy (the line contradicts itself or is unclear)
          </label>
          {form.needs_clarification === true && (
            <div><Label htmlFor={id("clar")}>What to ask</Label><Input id={id("clar")} value={form.clarification_note || ""} onChange={text("clarification_note")} placeholder="e.g. Dose says half a tablet, directions say one tablet" /></div>
          )}
        </div>
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" className="h-4 w-4" checked={form.prn === true} onChange={(e) => set({ prn: e.target.checked })} />
            PRN (give only as needed)
          </label>
          {form.prn === true && (
            <div><Label htmlFor={id("prnwhy")}>PRN Indication</Label><Input id={id("prnwhy")} value={form.prn_indication || ""} onChange={text("prn_indication")} placeholder="e.g. Breakthrough pain" /></div>
          )}
        </div>
      </div>
      {errors.length > 0 && <p role="alert" className="text-xs text-destructive">{errors.join(" ")}</p>}
    </div>
  );
}

/** The new fields in the medication row. Renders nothing for an old row (all NULL). */
export function MedicationExtraDetails({ med }) {
  const rows = medDetailRows(med);
  if (rows.length === 0) return null;
  const flagged = med && med.needs_clarification === true;
  return (
    <dl className={`text-xs text-muted-foreground mb-3 space-y-0.5 ${flagged ? "rounded-md border border-amber-300 bg-amber-50 p-2" : ""}`} data-testid="med-extra-details">
      {rows.map((r) => (
        <div key={r.label} className="flex gap-1.5">
          <dt className="font-medium text-foreground/70 shrink-0">{r.label}:</dt>
          <dd className="min-w-0 break-words">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
