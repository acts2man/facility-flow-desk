import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import { useToast } from "@/components/ui/use-toast";
import {
  validatePerson, validateCertificate, parseAkaInput, akaToInput, loginMatchForStaff,
} from "@/lib/adminCertificates";
import {
  createPerson, updatePerson, createCertificate, listStaffOptions, findLoginsByEmail,
} from "@/lib/adminCertificatesData";
import { useInvalidateAdminCert, ADMIN_CERT_KEY } from "@/hooks/useAdminCertData";
import CertificateFields, { emptyCertForm } from "@/components/admincerts/CertificateFields";

const NONE = "none";
const staffName = (s) => `${s.last_name || ""}, ${s.first_name || ""}`.replace(/^, |, $/g, "").trim() || "Unnamed staff";
const loginName = (p) => [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.display_name || p?.email || "login";

function Field({ label, error, children, htmlFor }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

const emptyPerson = () => ({
  legal_name: "", display_name: "", aka: "", dob: "", contact_email: "", staff_id: null, user_profile_id: null, active: true,
});
const personToForm = (p) => ({
  legal_name: p.legal_name || "", display_name: p.display_name || "", aka: akaToInput(p.aka_names), dob: p.dob || "",
  contact_email: p.contact_email || "", staff_id: p.staff_id || null, user_profile_id: p.user_profile_id || null, active: p.active !== false,
});

/**
 * Add a person (optionally with a first certificate) or edit one. A person may be a staff row, a login, or just a name
 * (an applicant): only the legal name is required. Linking a CRM login is always the user's confirmation, never automatic.
 */
export default function PersonDialog({ open, onOpenChange, person, persons = [], onSaved }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const editing = !!person;
  const [form, setForm] = useState(emptyPerson());
  const [cert, setCert] = useState(emptyCertForm());
  const [withCert, setWithCert] = useState(false);
  const [errors, setErrors] = useState({});
  const [certErrors, setCertErrors] = useState({});
  const [offer, setOffer] = useState(null); // a login the user may confirm linking
  const [loginLabel, setLoginLabel] = useState("");

  useEffect(() => {
    if (!open) return;
    setForm(person ? personToForm(person) : emptyPerson());
    setCert(emptyCertForm()); setWithCert(false); setErrors({}); setCertErrors({}); setOffer(null); setLoginLabel("");
  }, [open, person?.id]);

  const { data: staff = [] } = useQuery({
    queryKey: [ADMIN_CERT_KEY, "staff-options"], queryFn: listStaffOptions, enabled: open, staleTime: 5 * 60 * 1000,
  });
  const linkedStaff = useMemo(() => new Set(persons.filter((p) => p.staff_id && p.id !== person?.id).map((p) => p.staff_id)), [persons, person?.id]);
  const linkedProfiles = useMemo(() => persons.filter((p) => p.user_profile_id && p.id !== person?.id).map((p) => p.user_profile_id), [persons, person?.id]);
  const chosenStaff = staff.find((s) => s.id === form.staff_id) || null;

  const pickStaff = async (value) => {
    const id = value === NONE ? null : value;
    setOffer(null);
    setForm((f) => ({ ...f, staff_id: id }));
    const row = staff.find((s) => s.id === id);
    if (!row?.contact_email) return;
    try {
      const candidates = await findLoginsByEmail(row.contact_email);
      const match = loginMatchForStaff(row.contact_email, candidates, linkedProfiles);
      if (match && match.id !== form.user_profile_id) setOffer(match);
    } catch {
      // A failed lookup only means no offer is made; the person can still be saved.
    }
  };

  const save = useMutation({
    mutationFn: async () => {
      const fields = {
        legal_name: form.legal_name, display_name: form.display_name, aka_names: parseAkaInput(form.aka), dob: form.dob,
        contact_email: form.contact_email, staff_id: form.staff_id, user_profile_id: form.user_profile_id, active: form.active,
      };
      if (editing) return { person: await updatePerson(person.id, fields) };
      const created = await createPerson(fields);
      if (!withCert) return { person: created };
      try {
        await createCertificate({ ...cert, person_id: created.id });
      } catch (e) {
        return { person: created, certError: e.message };
      }
      return { person: created };
    },
    onSuccess: ({ person: saved, certError }) => {
      invalidate();
      if (certError) {
        toast({ title: "Person saved, certificate not saved", description: `${certError}. Open the person to add the certificate.`, variant: "destructive" });
      } else {
        toast({ title: editing ? "Person saved" : "Person added" });
      }
      onOpenChange(false);
      onSaved?.(saved);
    },
    onError: (e) => {
      const taken = e.code === "23505";
      toast({
        title: "Could not save the person",
        description: taken ? "That staff member or login is already linked to another person." : e.message,
        variant: "destructive",
      });
    },
  });

  const submit = () => {
    const errs = validatePerson(form);
    const certErrs = withCert && !editing ? validateCertificate(cert) : {};
    setErrors(errs); setCertErrors(certErrs);
    if (!Object.keys(errs).length && !Object.keys(certErrs).length) save.mutate();
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit person" : "Add person"}</DialogTitle>
          <DialogDescription>Only the legal name is required. Applicants with no staff record or login can be added by name.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Legal name (as on legal documents)" error={errors.legal_name} htmlFor="person-legal">
              <Input id="person-legal" value={form.legal_name} onChange={set("legal_name")} />
            </Field>
          </div>
          <Field label="Everyday name" htmlFor="person-display">
            <Input id="person-display" value={form.display_name} onChange={set("display_name")} />
          </Field>
          <Field label="Also known as (commas between)" htmlFor="person-aka">
            <Input id="person-aka" value={form.aka} onChange={set("aka")} />
          </Field>
          <Field label="Date of birth" error={errors.dob}>
            <ValidatedDateInput value={form.dob} onChange={set("dob")} aria-label="Date of birth" />
          </Field>
          <Field label="Contact email" error={errors.contact_email} htmlFor="person-email">
            <Input id="person-email" type="email" value={form.contact_email} onChange={set("contact_email")} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Staff record (optional)">
              <Select value={form.staff_id || NONE} onValueChange={pickStaff}>
                <SelectTrigger aria-label="Staff record"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Not linked to a staff record</SelectItem>
                  {staff.map((s) => (
                    <SelectItem key={s.id} value={s.id} disabled={linkedStaff.has(s.id)}>
                      {staffName(s)}{linkedStaff.has(s.id) ? " (already linked)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>

          {offer && (
            <div className="sm:col-span-2 rounded-md border border-blue-200 bg-blue-50 p-3 text-sm" data-testid="link-login-offer">
              The email on {chosenStaff ? staffName(chosenStaff) : "this staff record"} matches the CRM login for <strong>{loginName(offer)}</strong>.
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={() => { setForm((f) => ({ ...f, user_profile_id: offer.id })); setLoginLabel(loginName(offer)); setOffer(null); }}>Link this login</Button>
                <Button size="sm" variant="outline" onClick={() => setOffer(null)}>Not now</Button>
              </div>
            </div>
          )}
          {form.user_profile_id && (
            <div className="sm:col-span-2 flex items-center justify-between rounded-md border p-2 text-sm" data-testid="login-linked">
              <span>CRM login linked{loginLabel ? `: ${loginLabel}` : ""}.</span>
              <Button size="sm" variant="ghost" onClick={() => { setForm((f) => ({ ...f, user_profile_id: null })); setLoginLabel(""); }}>Unlink</Button>
            </div>
          )}

          {editing && (
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <Switch checked={form.active} onCheckedChange={(v) => setForm({ ...form, active: v })} aria-label="Active" />
              Active (turn off to make this person inactive; people are never deleted)
            </label>
          )}
        </div>

        {!editing && (
          <div className="border-t pt-3 mt-1">
            <label className="flex items-center gap-2 text-sm font-medium mb-3">
              <Checkbox checked={withCert} onCheckedChange={(v) => setWithCert(v === true)} aria-label="Add a certificate now" /> Add a certificate now
            </label>
            {withCert && <CertificateFields form={cert} setForm={setCert} errors={certErrors} />}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
