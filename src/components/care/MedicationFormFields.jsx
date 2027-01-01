import React from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MedicationExtraFields } from "@/components/care/MedicationExtraFields";
import { MED_EXTRA_DEFAULTS } from "@/lib/medicationFields";

export const EMPTY_MED = { medication_name: "", dosage: "", frequency: "", route: "oral", prescribing_physician: "", start_date: "", end_date: "", status: "active", ...MED_EXTRA_DEFAULTS };

/** The boxes a medication must have before it can be saved. */
export const medFormReady = (f) => !!(f.medication_name && f.dosage && f.frequency && f.route && f.start_date);

// Shared medication form fields — used by the Add, Edit and add-from-a-bottle dialogs so the
// field set never drifts. `showStatus` adds the active/discontinued selector
// (Edit only; new meds default to active).
export default function MedicationFormFields({ form, setForm, showStatus = false }) {
  const f = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  return (
    <div className="space-y-3">
      <div>
        <Label>Medication Name *</Label>
        <Input value={form.medication_name} onChange={f("medication_name")} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div><Label>Dosage *</Label><Input value={form.dosage} onChange={f("dosage")} placeholder="e.g. 10mg" /></div>
        <div><Label>Frequency *</Label><Input value={form.frequency} onChange={f("frequency")} placeholder="e.g. Twice daily" /></div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>Route *</Label>
          <Select value={form.route} onValueChange={v => setForm({ ...form, route: v })}>
            <SelectTrigger><SelectValue placeholder="Choose…" /></SelectTrigger>
            <SelectContent>
              {["oral","injection","topical","inhaled","sublingual","rectal","transdermal","other"].map(r => (
                <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div><Label>Prescribing Physician</Label><Input value={form.prescribing_physician} onChange={f("prescribing_physician")} placeholder="Dr. name" /></div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div><Label>Start Date *</Label><Input type="date" value={form.start_date} onChange={f("start_date")} /></div>
        <div><Label>End Date</Label><Input type="date" value={form.end_date} onChange={f("end_date")} /></div>
      </div>
      <MedicationExtraFields form={form} setForm={setForm} />
      {showStatus && (
        <div>
          <Label>Status</Label>
          <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="discontinued">Discontinued</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}
