import React, { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import {
  RELATIONSHIP_TYPES, createAdminPerson, updateAdminPerson,
} from "@/lib/adminPersonnelData";

const BLANK = {
  full_legal_name: "",
  preferred_name: "",
  title: "",
  relationship_type: "executive",
  address: "", city: "", state: "", zip: "",
  contact_email: "", contact_phone: "",
  bank_name: "",
  pay_basis: "", pay_amount: "", pay_frequency: "", comp_notes: "",
  start_date: "", end_date: "",
  is_active: true,
  notes: "",
};

function toForm(person) {
  if (!person) return { ...BLANK };
  const out = { ...BLANK };
  for (const key of Object.keys(BLANK)) {
    const v = person[key];
    out[key] = v === null || v === undefined ? BLANK[key] : v;
  }
  out.pay_amount = person.pay_amount ?? "";
  out.is_active = person.is_active !== false;
  return out;
}

function Field({ label, children, className = "" }) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

/**
 * Create / edit form for one Administrative Personnel record.
 *
 * NON-SECRET FIELDS ONLY. SSN, bank account number and routing number are
 * deliberately absent: they are written exclusively through save_admin_secret
 * (see AdminSecretField), which owns the encryption, the PIN check and the
 * audit trail. Adding a plaintext input for any of them here would write an
 * unencrypted value straight into the table. `bank_name` is not a secret and
 * lives here; the two account numbers do not.
 *
 * Writes go through adminPersonnelData, which issues bare insert/update calls —
 * the shared entity adapter's `.select()` would return zero rows against this
 * table's deny-all SELECT policy and throw.
 */
export default function AdminPersonnelFormDialog({ open, onOpenChange, person, onSaved }) {
  const { toast } = useToast();
  const [form, setForm] = useState(() => toForm(person));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      setForm(toForm(person));
      setError("");
    }
  }, [open, person]);

  const set = (key) => (value) => setForm(f => ({ ...f, [key]: value }));
  const setText = (key) => (e) => set(key)(e.target.value);

  const handleSave = async () => {
    if (!form.full_legal_name.trim()) {
      setError("Full legal name is required.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const values = { ...form, full_legal_name: form.full_legal_name.trim() };
      if (person?.id) await updateAdminPerson(person.id, values);
      else await createAdminPerson(values);
      toast({ title: person?.id ? "Record updated" : "Record created" });
      onOpenChange(false);
      await onSaved?.();
    } catch (err) {
      setError(err?.message || "Save failed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{person?.id ? "Edit Person" : "Add Person"}</DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Identity</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="Full legal name *">
                <Input value={form.full_legal_name} onChange={setText("full_legal_name")} autoFocus />
              </Field>
              <Field label="Preferred name">
                <Input value={form.preferred_name} onChange={setText("preferred_name")} />
              </Field>
              <Field label="Title">
                <Input value={form.title} onChange={setText("title")} />
              </Field>
              <Field label="Relationship type">
                <Select value={form.relationship_type} onValueChange={set("relationship_type")}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {RELATIONSHIP_TYPES.map(t => (
                      <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Start date">
                <Input type="date" value={form.start_date} onChange={setText("start_date")} />
              </Field>
              <Field label="End date">
                <Input type="date" value={form.end_date} onChange={setText("end_date")} />
              </Field>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <Switch checked={form.is_active} onCheckedChange={set("is_active")} id="ap-active" />
              <Label htmlFor="ap-active" className="text-sm">Active</Label>
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Contact &amp; address</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="Email">
                <Input type="email" value={form.contact_email} onChange={setText("contact_email")} />
              </Field>
              <Field label="Phone">
                <Input value={form.contact_phone} onChange={setText("contact_phone")} />
              </Field>
              <Field label="Address" className="md:col-span-2">
                <Input value={form.address} onChange={setText("address")} />
              </Field>
              <Field label="City">
                <Input value={form.city} onChange={setText("city")} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="State">
                  <Input value={form.state} onChange={setText("state")} />
                </Field>
                <Field label="ZIP">
                  <Input value={form.zip} onChange={setText("zip")} />
                </Field>
              </div>
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Compensation</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <Field label="Pay basis">
                <Input value={form.pay_basis} onChange={setText("pay_basis")} placeholder="Salary, hourly, retainer…" />
              </Field>
              <Field label="Pay amount">
                <Input type="number" step="0.01" value={form.pay_amount} onChange={setText("pay_amount")} />
              </Field>
              <Field label="Pay frequency">
                <Input value={form.pay_frequency} onChange={setText("pay_frequency")} placeholder="Monthly, semi-monthly…" />
              </Field>
            </div>
            <Field label="Compensation notes">
              <Textarea rows={2} value={form.comp_notes} onChange={setText("comp_notes")} />
            </Field>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Banking</h3>
            <Field label="Bank name">
              <Input value={form.bank_name} onChange={setText("bank_name")} />
            </Field>
            <p className="text-xs text-muted-foreground">
              Account and routing numbers, and the SSN, are updated from the detail
              panel — each one needs your PIN.
            </p>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Notes</h3>
            <Textarea rows={3} value={form.notes} onChange={setText("notes")} />
          </section>

          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
