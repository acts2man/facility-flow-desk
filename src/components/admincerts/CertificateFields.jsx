import React from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import { STAGES } from "@/lib/adminCertificates";

export const emptyCertForm = () => ({
  cert_number: "", stage: "not_started", blocked_reason: "", issued_date: "", expiration_date: "", expiration_option: "",
  application_submitted_date: "", exam_fee_paid: false, application_fee_paid: false, certificate_file_url: "", notes: "",
});

export const certToForm = (c) => ({
  cert_number: c?.cert_number || "", stage: c?.stage || "not_started", blocked_reason: c?.blocked_reason || "",
  issued_date: c?.issued_date || "", expiration_date: c?.expiration_date || "", expiration_option: c?.expiration_option || "",
  application_submitted_date: c?.application_submitted_date || "",
  exam_fee_paid: !!c?.exam_fee_paid, application_fee_paid: !!c?.application_fee_paid,
  certificate_file_url: c?.certificate_file_url || "", notes: c?.notes || "",
});

function Field({ label, error, children, htmlFor }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

/** The certificate inputs, shared by "Add person" (optional first certificate) and the certificate dialog. */
export default function CertificateFields({ form, setForm, errors = {} }) {
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Certificate number" htmlFor="cert-number">
        <Input id="cert-number" value={form.cert_number} onChange={set("cert_number")} />
      </Field>
      <Field label="Stage" error={errors.stage}>
        <Select value={form.stage} onValueChange={(v) => setForm({ ...form, stage: v })}>
          <SelectTrigger aria-label="Stage"><SelectValue /></SelectTrigger>
          <SelectContent>{STAGES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      {form.stage === "blocked" && (
        <div className="sm:col-span-2">
          <Field label="Why it is blocked" htmlFor="cert-blocked">
            <Input id="cert-blocked" value={form.blocked_reason} onChange={set("blocked_reason")} />
          </Field>
        </div>
      )}
      <Field label="Issued date" error={errors.issued_date}>
        <ValidatedDateInput value={form.issued_date} onChange={set("issued_date")} aria-label="Issued date" />
      </Field>
      <Field label="Expiration date" error={errors.expiration_date}>
        <ValidatedDateInput value={form.expiration_date} onChange={set("expiration_date")} aria-label="Expiration date" />
      </Field>
      <Field label="Expiration option" htmlFor="cert-option">
        <Input id="cert-option" value={form.expiration_option} onChange={set("expiration_option")} />
      </Field>
      <Field label="Application submitted" error={errors.application_submitted_date}>
        <ValidatedDateInput value={form.application_submitted_date} onChange={set("application_submitted_date")} aria-label="Application submitted date" />
      </Field>
      <div className="flex items-center gap-4 sm:col-span-2">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={form.exam_fee_paid} onCheckedChange={(v) => setForm({ ...form, exam_fee_paid: v === true })} aria-label="Exam fee paid" /> Exam fee paid
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={form.application_fee_paid} onCheckedChange={(v) => setForm({ ...form, application_fee_paid: v === true })} aria-label="Application fee paid" /> Application fee paid
        </label>
      </div>
      <div className="sm:col-span-2">
        <Field label="Certificate file link" htmlFor="cert-file">
          <Input id="cert-file" value={form.certificate_file_url} onChange={set("certificate_file_url")} placeholder="Link to the scanned certificate" />
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="Notes" htmlFor="cert-notes">
          <Textarea id="cert-notes" rows={3} value={form.notes} onChange={set("notes")} />
        </Field>
      </div>
    </div>
  );
}
