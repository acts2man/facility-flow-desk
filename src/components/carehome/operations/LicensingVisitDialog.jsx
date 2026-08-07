/**
 * Add / edit one CCLD licensing visit and its children in a single four-step
 * flow: visit header → allegations → deficiencies → penalties.
 *
 * Every child row carries a local `_key` for the whole life of the dialog. A
 * penalty raised in step 4 points at a deficiency from step 3 by that key, and
 * saveLicensingVisit() swaps the key for the real id once the deficiency insert
 * returns — which is why deficiencies are written before penalties.
 *
 * Rows deleted from an existing visit are collected in `removed` and deleted on
 * save; nothing is deleted while the user is still editing.
 *
 * Every dropdown here is built from OPTIONS in the data layer, which is a
 * transcription of each table's CHECK constraint — no invented values.
 */

import React, { useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";
import { FileText, Plus, Trash2, X } from "lucide-react";
import { optionList, saveLicensingVisit } from "@/lib/facilityOperationsData";
import {
  DOCUMENT_TYPES_BY_ENTITY, documentTypeOptions, formatFileSize, uploadFacilityDocuments,
} from "@/lib/facilityDocumentsData";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import {
  CheckboxField, DateField, Field, NumberField, SelectField, TextAreaField, TextField,
  fmtMoney,
} from "@/components/carehome/operations/opsUi";

const STEPS = [
  { id: 1, label: "Visit" },
  { id: 2, label: "Allegations" },
  { id: 3, label: "Deficiencies" },
  { id: 4, label: "Penalties" },
];

let keySeed = 0;
const nextKey = () => `draft-${++keySeed}`;

const BLANK_VISIT = {
  visit_date: "", visit_type: "complaint_investigation", form_type: "", announced: false,
  complaint_control_number: "", complaint_received_date: "", ccld_facility_number: "",
  facility_type_code: "", administrator_of_record: "", capacity_at_visit: "",
  census_at_visit: "", met_with: "", time_began: "", time_completed: "", lpa_name: "",
  lpa_phone: "", supervisor_name: "", supervisor_phone: "", regional_office: "",
  outcome: "", estimated_days_to_completion: "", narrative: "",
  facility_rep_signature_name: "", facility_rep_signature_date: "",
  internal_status: "open", next_action: "", next_action_due_date: "", notes: "",
};

const BLANK_ALLEGATION = { allegation_number: "", allegation_text: "", finding: "", finding_notes: "" };

const BLANK_DEFICIENCY = {
  deficiency_type: "type_b", section_cited: "", regulation_title: "", deficiency_text: "",
  poc_text: "", poc_due_date: "", is_repeat_violation: false, prior_citation_date: "",
  status: "open", date_poc_submitted: "", date_cleared: "", notes: "",
};

const BLANK_PENALTY = {
  penalty_basis: "failure_to_correct", section_cited: "", assessed_date: "",
  prior_report_date: "", rate_per_day: "", number_of_days: "", total_amount: "",
  daily_penalty_start_date: "", daily_penalty_end_date: "", is_continuation: false,
  continuation_first_assessed_date: "", paid: false, paid_date: "", payment_reference: "",
  appealed: false, appeal_outcome: "", deficiency_ref: "", notes: "",
};

export default function LicensingVisitDialog({ open, facilityId, visit, onClose, onSaved }) {
  const { toast } = useToast();
  const isNew = !visit?.id;

  const [step, setStep] = useState(1);
  const [form, setForm] = useState(BLANK_VISIT);
  const [allegations, setAllegations] = useState([]);
  const [deficiencies, setDeficiencies] = useState([]);
  const [penalties, setPenalties] = useState([]);
  const [removed, setRemoved] = useState({ allegations: [], deficiencies: [], penalties: [] });
  // A brand-new visit has no id to hang documents off yet, so files picked here
  // are held until saveLicensingVisit() returns the id and then uploaded against
  // it. An existing visit uploads straight away through <FacilityDocuments>.
  const [pendingFiles, setPendingFiles] = useState([]);
  const [pendingDocumentType, setPendingDocumentType] = useState("inspection_report");

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setForm({ ...BLANK_VISIT, ...(visit || {}) });
    setPendingFiles([]);
    setPendingDocumentType("inspection_report");
    setRemoved({ allegations: [], deficiencies: [], penalties: [] });
    setAllegations((visit?.allegations || []).map(a => ({ ...a, _key: nextKey() })));
    // Deficiencies get their keys first so penalties can reference them by the
    // SAME key an existing penalty already points at through deficiency_id.
    const defs = (visit?.deficiencies || []).map(d => ({ ...d, _key: nextKey() }));
    setDeficiencies(defs);
    const keyByDeficiencyId = new Map(defs.map(d => [d.id, d._key]));
    setPenalties((visit?.penalties || []).map(p => ({
      ...p,
      _key: nextKey(),
      deficiency_ref: p.deficiency_id ? (keyByDeficiencyId.get(p.deficiency_id) || "") : "",
    })));
  }, [open, visit]);

  const setField = (field) => (value) => setForm(f => ({ ...f, [field]: value }));

  const saveMutation = useMutation({
    mutationFn: async () => {
      // `document_urls` is NOT part of this payload — see FIELD_TYPES in
      // facilityOperationsData. Scans go to facility_document instead.
      const visitId = await saveLicensingVisit({
        facilityId,
        visitId: visit?.id,
        visit: form,
        allegations,
        deficiencies,
        penalties,
        removed,
      });

      // The visit is already saved at this point. A failed upload must not read
      // as a failed save, so it surfaces as its own warning and the dialog
      // still closes clean — the files can be re-added from the visit's
      // documents list.
      let uploadError = null;
      if (pendingFiles.length) {
        try {
          await uploadFacilityDocuments({
            facilityId,
            entityType: "licensing_visit",
            entityId: visitId,
            files: pendingFiles,
            documentType: pendingDocumentType || null,
            documentDate: form.visit_date || null,
          });
        } catch (err) {
          uploadError = err;
        }
      }
      return { visitId, uploadError };
    },
    onSuccess: ({ uploadError }) => {
      toast({ title: isNew ? "Visit recorded" : "Visit updated" });
      if (uploadError) {
        toast({
          title: "Visit saved, documents did not upload",
          description: `${uploadError.message} — add them again from the visit's documents list.`,
          variant: "destructive",
        });
      }
      onSaved?.();
    },
    onError: (err) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  // ── repeatable-row helpers ───────────────────────────────────────────────
  const addRow = (setter, blank) => setter(rows => [...rows, { ...blank, _key: nextKey() }]);

  const updateRowAt = (setter, key, field, value) =>
    setter(rows => rows.map(r => (r._key === key ? { ...r, [field]: value } : r)));

  const removeRowAt = (setter, collection, key) => {
    setter(rows => {
      const target = rows.find(r => r._key === key);
      if (target?.id) {
        setRemoved(prev => ({ ...prev, [collection]: [...prev[collection], target.id] }));
      }
      return rows.filter(r => r._key !== key);
    });
    // A penalty pointing at a deficiency that is being removed loses the link
    // rather than pointing at a row that will not exist after save.
    if (collection === "deficiencies") {
      setPenalties(rows => rows.map(p => (p.deficiency_ref === key ? { ...p, deficiency_ref: "" } : p)));
    }
  };

  const deficiencyOptions = useMemo(
    () => deficiencies.map((d, i) => ({
      value: d._key,
      label: d.section_cited ? `#${i + 1} · ${d.section_cited}` : `Deficiency #${i + 1}`,
    })),
    [deficiencies],
  );

  // Every NOT NULL column the four steps can leave blank. Checked here rather
  // than letting Postgres reject the insert half-way through the child writes.
  const problems = [];
  if (!form.visit_date) problems.push("Step 1: a visit date is required.");
  if (!form.visit_type) problems.push("Step 1: a visit type is required.");
  const blankAllegations = allegations
    .map((a, i) => (a.allegation_text?.trim() ? null : i + 1))
    .filter(Boolean);
  if (blankAllegations.length) {
    problems.push(`Step 2: allegation ${blankAllegations.join(", ")} needs its text.`);
  }
  const blankPenalties = penalties
    .map((p, i) => (p.penalty_basis ? null : i + 1))
    .filter(Boolean);
  if (blankPenalties.length) {
    problems.push(`Step 4: penalty ${blankPenalties.join(", ")} needs a basis.`);
  }
  const canSave = problems.length === 0;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-4xl max-h-[88vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isNew ? "Record licensing visit" : "Edit licensing visit"}</DialogTitle>
        </DialogHeader>

        {/* Step rail */}
        <div className="flex items-center gap-1 border-b border-border pb-2">
          {STEPS.map(s => (
            <button
              key={s.id}
              type="button"
              onClick={() => setStep(s.id)}
              className={`px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
                step === s.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
              }`}
            >
              {s.id}. {s.label}
              {s.id === 2 && allegations.length > 0 && ` (${allegations.length})`}
              {s.id === 3 && deficiencies.length > 0 && ` (${deficiencies.length})`}
              {s.id === 4 && penalties.length > 0 && ` (${penalties.length})`}
            </button>
          ))}
        </div>

        {step === 1 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <DateField label="Visit date *" value={form.visit_date} onChange={setField("visit_date")} />
            <SelectField label="Visit type *" value={form.visit_type} onChange={setField("visit_type")}
                         options={optionList("visit_type")} />
            <SelectField label="Form type" value={form.form_type} onChange={setField("form_type")}
                         options={optionList("visit_form_type")} allowEmpty />
            <SelectField label="Outcome" value={form.outcome} onChange={setField("outcome")}
                         options={optionList("visit_outcome")} allowEmpty />

            <div className="sm:col-span-2">
              <CheckboxField label="Announced visit" checked={form.announced} onChange={setField("announced")} />
            </div>

            <TextField label="Complaint control number" value={form.complaint_control_number}
                       onChange={setField("complaint_control_number")} />
            <DateField label="Complaint received" value={form.complaint_received_date}
                       onChange={setField("complaint_received_date")} />
            <TextField label="CCLD facility number" value={form.ccld_facility_number}
                       onChange={setField("ccld_facility_number")} />
            <TextField label="Facility type code" value={form.facility_type_code}
                       onChange={setField("facility_type_code")} placeholder="e.g. RCFE" />

            <TextField label="Administrator of record" value={form.administrator_of_record}
                       onChange={setField("administrator_of_record")}
                       hint="Checked against the active administrator association for this home." />
            <TextField label="Met with" value={form.met_with} onChange={setField("met_with")} />
            <NumberField label="Capacity at visit" step="1" value={form.capacity_at_visit}
                         onChange={setField("capacity_at_visit")} />
            <NumberField label="Census at visit" step="1" value={form.census_at_visit}
                         onChange={setField("census_at_visit")} />

            <Field label="Time began">
              <Input type="time" value={form.time_began || ""} onChange={(e) => setField("time_began")(e.target.value)} />
            </Field>
            <Field label="Time completed">
              <Input type="time" value={form.time_completed || ""} onChange={(e) => setField("time_completed")(e.target.value)} />
            </Field>

            <TextField label="LPA name" value={form.lpa_name} onChange={setField("lpa_name")} />
            <TextField label="LPA phone" value={form.lpa_phone} onChange={setField("lpa_phone")} />
            <TextField label="Supervisor name" value={form.supervisor_name} onChange={setField("supervisor_name")} />
            <TextField label="Supervisor phone" value={form.supervisor_phone} onChange={setField("supervisor_phone")} />
            <TextField label="Regional office" value={form.regional_office} onChange={setField("regional_office")} />
            <NumberField label="Estimated days to completion" step="1"
                         value={form.estimated_days_to_completion}
                         onChange={setField("estimated_days_to_completion")} />

            <TextAreaField label="Narrative" className="sm:col-span-2" rows={8}
                           value={form.narrative} onChange={setField("narrative")} />

            <TextField label="Facility rep signature name" value={form.facility_rep_signature_name}
                       onChange={setField("facility_rep_signature_name")} />
            <DateField label="Facility rep signature date" value={form.facility_rep_signature_date}
                       onChange={setField("facility_rep_signature_date")} />

            <SelectField label="Internal status" value={form.internal_status}
                         onChange={setField("internal_status")}
                         options={optionList("visit_internal_status")} />
            <TextField label="Next action" value={form.next_action} onChange={setField("next_action")} />
            <DateField label="Next action due" value={form.next_action_due_date}
                       onChange={setField("next_action_due_date")} />

            {isNew ? (
              <Field
                label="Documents"
                className="sm:col-span-2"
                hint="Scans of the LIC 809 / 9099 / 421FC forms, notices and correspondence. They upload once the visit is saved."
              >
                <div className="space-y-3">
                  <Input
                    type="file"
                    multiple
                    onChange={(e) => setPendingFiles(prev => [...prev, ...Array.from(e.target.files || [])])}
                  />
                  {pendingFiles.length > 0 && (
                    <>
                      <div className="flex flex-wrap gap-2">
                        {pendingFiles.map((file, i) => (
                          <div key={`${file.name}-${i}`}
                               className="flex items-center gap-1.5 border border-border rounded-md pl-2 pr-1 py-1">
                            <FileText className="w-3.5 h-3.5 text-muted-foreground" />
                            <span className="text-xs max-w-[180px] truncate">{file.name}</span>
                            <span className="text-[10px] text-muted-foreground">{formatFileSize(file.size)}</span>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-5 w-5"
                              title="Remove"
                              onClick={() => setPendingFiles(prev => prev.filter((_, idx) => idx !== i))}
                            >
                              <X className="w-3 h-3" />
                            </Button>
                          </div>
                        ))}
                      </div>
                      <SelectField
                        label="Document type for these files"
                        value={pendingDocumentType}
                        onChange={setPendingDocumentType}
                        options={documentTypeOptions(DOCUMENT_TYPES_BY_ENTITY.licensing_visit)}
                        allowEmpty
                        placeholder="Uncategorised"
                      />
                    </>
                  )}
                </div>
              </Field>
            ) : (
              <div className="sm:col-span-2">
                <FacilityDocuments
                  facilityId={facilityId}
                  entityType="licensing_visit"
                  entityId={visit.id}
                  title="Visit documents"
                />
              </div>
            )}

            <TextAreaField label="Internal notes" className="sm:col-span-2"
                           value={form.notes} onChange={setField("notes")} />
          </div>
        )}

        {step === 2 && (
          <RepeatableSection
            title="Allegations"
            emptyLabel="No allegations recorded for this visit."
            addLabel="Add allegation"
            rows={allegations}
            onAdd={() => addRow(setAllegations, BLANK_ALLEGATION)}
            onRemove={(key) => removeRowAt(setAllegations, "allegations", key)}
            renderRow={(row, index) => {
              const set = (field) => (value) => updateRowAt(setAllegations, row._key, field, value);
              return (
                <div className="grid gap-4 sm:grid-cols-2">
                  <NumberField label="Allegation number" step="1"
                               value={row.allegation_number ?? ""} onChange={set("allegation_number")}
                               placeholder={String(index + 1)} />
                  <SelectField label="Finding" value={row.finding} onChange={set("finding")}
                               options={optionList("allegation_finding")} allowEmpty />
                  <TextAreaField label="Allegation *" className="sm:col-span-2" rows={3}
                                 value={row.allegation_text} onChange={set("allegation_text")} />
                  <TextAreaField label="Finding notes" className="sm:col-span-2" rows={2}
                                 value={row.finding_notes} onChange={set("finding_notes")} />
                </div>
              );
            }}
          />
        )}

        {step === 3 && (
          <RepeatableSection
            title="Deficiencies"
            emptyLabel="No deficiencies cited at this visit."
            addLabel="Add deficiency"
            rows={deficiencies}
            onAdd={() => addRow(setDeficiencies, BLANK_DEFICIENCY)}
            onRemove={(key) => removeRowAt(setDeficiencies, "deficiencies", key)}
            renderRow={(row) => {
              const set = (field) => (value) => updateRowAt(setDeficiencies, row._key, field, value);
              return (
                <div className="grid gap-4 sm:grid-cols-2">
                  <SelectField label="Deficiency type" value={row.deficiency_type}
                               onChange={set("deficiency_type")}
                               options={optionList("deficiency_type")} allowEmpty />
                  <SelectField label="Status" value={row.status} onChange={set("status")}
                               options={optionList("deficiency_status")} />
                  <TextField label="Section cited" value={row.section_cited} onChange={set("section_cited")}
                             placeholder="e.g. 87411(a)" />
                  <TextField label="Regulation title" value={row.regulation_title}
                             onChange={set("regulation_title")} />
                  <TextAreaField label="Deficiency text" className="sm:col-span-2" rows={3}
                                 value={row.deficiency_text} onChange={set("deficiency_text")} />
                  <TextAreaField label="Plan of correction" className="sm:col-span-2" rows={3}
                                 value={row.poc_text} onChange={set("poc_text")} />
                  <DateField label="POC due date" value={row.poc_due_date} onChange={set("poc_due_date")} />
                  <DateField label="POC submitted" value={row.date_poc_submitted}
                             onChange={set("date_poc_submitted")} />
                  <DateField label="Date cleared" value={row.date_cleared} onChange={set("date_cleared")} />
                  <DateField label="Prior citation date" value={row.prior_citation_date}
                             onChange={set("prior_citation_date")} />
                  <div className="sm:col-span-2">
                    <CheckboxField label="Repeat violation" checked={row.is_repeat_violation}
                                   onChange={set("is_repeat_violation")} />
                  </div>
                  <TextAreaField label="Notes" className="sm:col-span-2" rows={2}
                                 value={row.notes} onChange={set("notes")} />
                </div>
              );
            }}
          />
        )}

        {step === 4 && (
          <RepeatableSection
            title="Penalties"
            emptyLabel="No civil penalties assessed at this visit."
            addLabel="Add penalty"
            rows={penalties}
            onAdd={() => addRow(setPenalties, BLANK_PENALTY)}
            onRemove={(key) => removeRowAt(setPenalties, "penalties", key)}
            renderRow={(row) => {
              const set = (field) => (value) => updateRowAt(setPenalties, row._key, field, value);
              const computed = (Number(row.rate_per_day) || 0) * (Number(row.number_of_days) || 0);
              return (
                <div className="grid gap-4 sm:grid-cols-2">
                  <SelectField label="Penalty basis" value={row.penalty_basis} onChange={set("penalty_basis")}
                               options={optionList("penalty_basis")} />
                  <SelectField
                    label="Linked deficiency"
                    value={row.deficiency_ref}
                    onChange={set("deficiency_ref")}
                    options={deficiencyOptions}
                    allowEmpty
                    placeholder={deficiencyOptions.length ? "Not linked" : "Add a deficiency in step 3 first"}
                  />
                  <TextField label="Section cited" value={row.section_cited} onChange={set("section_cited")} />
                  <DateField label="Assessed date" value={row.assessed_date} onChange={set("assessed_date")} />
                  <DateField label="Prior report date" value={row.prior_report_date}
                             onChange={set("prior_report_date")} />
                  <NumberField label="Rate per day" value={row.rate_per_day} onChange={set("rate_per_day")} />
                  <NumberField label="Number of days" step="1" value={row.number_of_days}
                               onChange={set("number_of_days")} />
                  <NumberField
                    label="Total amount"
                    value={row.total_amount}
                    onChange={set("total_amount")}
                    hint={computed > 0 ? `Rate × days = ${fmtMoney(computed)}` : undefined}
                  />
                  <DateField label="Daily penalty start" value={row.daily_penalty_start_date}
                             onChange={set("daily_penalty_start_date")} />
                  <DateField label="Daily penalty end" value={row.daily_penalty_end_date}
                             onChange={set("daily_penalty_end_date")} />

                  <div className="sm:col-span-2 grid gap-3 sm:grid-cols-2">
                    <CheckboxField label="Continuation of an earlier penalty" checked={row.is_continuation}
                                   onChange={set("is_continuation")} />
                    {row.is_continuation && (
                      <DateField label="First assessed" value={row.continuation_first_assessed_date}
                                 onChange={set("continuation_first_assessed_date")} />
                    )}
                    <CheckboxField label="Paid" checked={row.paid} onChange={set("paid")} />
                    {row.paid && (
                      <>
                        <DateField label="Paid date" value={row.paid_date} onChange={set("paid_date")} />
                        <TextField label="Payment reference" value={row.payment_reference}
                                   onChange={set("payment_reference")} />
                      </>
                    )}
                    <CheckboxField label="Appealed" checked={row.appealed} onChange={set("appealed")} />
                    {row.appealed && (
                      <TextField label="Appeal outcome" value={row.appeal_outcome}
                                 onChange={set("appeal_outcome")} />
                    )}
                  </div>

                  <TextAreaField label="Notes" className="sm:col-span-2" rows={2}
                                 value={row.notes} onChange={set("notes")} />
                </div>
              );
            }}
          />
        )}

        <DialogFooter className="gap-2 sm:justify-between">
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setStep(s => Math.max(1, s - 1))} disabled={step === 1}>
              Back
            </Button>
            <Button variant="outline" onClick={() => setStep(s => Math.min(4, s + 1))} disabled={step === 4}>
              Next
            </Button>
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose} disabled={saveMutation.isPending}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate()} disabled={!canSave || saveMutation.isPending || uploading}>
              {saveMutation.isPending ? "Saving…" : isNew ? "Save visit" : "Save changes"}
            </Button>
          </div>
        </DialogFooter>

        {!canSave && (
          <ul className="text-xs text-amber-600 -mt-2 space-y-0.5">
            {problems.map(p => <li key={p}>{p}</li>)}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RepeatableSection({ title, rows, onAdd, onRemove, renderRow, emptyLabel, addLabel }) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-semibold">{title}</h4>
        <Button size="sm" variant="outline" onClick={onAdd}>
          <Plus className="w-3.5 h-3.5 mr-1" /> {addLabel}
        </Button>
      </div>

      {rows.length === 0 ? (
        <div className="border border-dashed border-border rounded-lg py-10 text-center">
          <p className="text-sm text-muted-foreground">{emptyLabel}</p>
          <Button size="sm" className="mt-3" onClick={onAdd}>
            <Plus className="w-3.5 h-3.5 mr-1" /> {addLabel}
          </Button>
        </div>
      ) : (
        rows.map((row, index) => (
          <div key={row._key} className="border border-border rounded-lg p-3 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                #{index + 1}
              </span>
              <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive"
                      onClick={() => onRemove(row._key)} title="Remove">
                <Trash2 className="w-3.5 h-3.5" />
              </Button>
            </div>
            {renderRow(row, index)}
          </div>
        ))
      )}
    </div>
  );
}
