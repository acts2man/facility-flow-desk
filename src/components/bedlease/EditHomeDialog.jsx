import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import {
  bedLeaseFacilityFormValues,
  bedLeaseFacilityUpdatePayload,
  validateBedLeaseFacilityForm,
} from "@/lib/bedLeaseFacilityForm";

// One text field. Hoisted to module scope so its component identity is stable
// across dialog re-renders — defining it inside the dialog would remount the
// input on every keystroke and drop focus after one character (the same bug
// BedLeaseField on /bed-lease was hoisted to fix).
function Field({ name, label, form, errors, onChange, type = "text", placeholder, autoComplete }) {
  const error = errors[name];
  return (
    <div>
      <Label className="text-xs mb-1 block" htmlFor={`blf-${name}`}>{label}</Label>
      <Input
        id={`blf-${name}`}
        type={type}
        value={form[name]}
        placeholder={placeholder}
        autoComplete={autoComplete}
        onChange={(e) => onChange(name, e.target.value)}
        aria-invalid={error ? "true" : undefined}
        className={`h-8 text-sm ${error ? "border-red-400" : ""}`}
      />
      {error && <p className="text-xs text-red-500 mt-1">{error}</p>}
    </div>
  );
}

/**
 * Edit a bed-lease home's contact info and payout notes.
 *
 * Writes the fields the form owns straight back to bed_lease_facility through
 * the entity adapter — nothing else on the record (outreach_status, capacity,
 * languages, the facility_id link) is touched. The NOT NULL columns are
 * validated before the write so a save can't blank the home's identity.
 *
 * Props:
 *  - facility: the bed_lease_facility record being edited
 *  - onClose:  close the dialog
 *  - onSaved:  optional callback with the updated record
 */
export default function EditHomeDialog({ facility, onClose, onSaved }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [form, setForm] = useState(() => bedLeaseFacilityFormValues(facility));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  // Clear a field's error as soon as it is edited, so the red only persists
  // while the value is still bad.
  function handleChange(name, value) {
    setForm((prev) => ({ ...prev, [name]: value }));
    setErrors((prev) => (prev[name] ? { ...prev, [name]: "" } : prev));
  }

  async function handleSave() {
    const found = validateBedLeaseFacilityForm(form);
    if (Object.keys(found).length) {
      setErrors(found);
      return;
    }
    setSaving(true);
    try {
      const updated = await base44.entities.BedLeaseFacility.update(
        facility.id,
        bedLeaseFacilityUpdatePayload(form),
      );
      // Refetch every view that renders this home. ["bed-lease"] is a prefix
      // match, so it covers both the /bed-lease card list and the detail
      // page's ["bed-lease", id] query — the header, the detail rows, and the
      // payout-note callout all re-render off the saved record.
      qc.invalidateQueries({ queryKey: ["bed-lease"] });
      qc.invalidateQueries({ queryKey: ["bl-payout-dash-homes"] });
      toast({ title: "Home updated", description: `${form.name.trim()} saved.` });
      onSaved?.(updated);
      onClose();
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Could not save",
        description: err?.message || "The update was rejected. Nothing was changed.",
      });
    } finally {
      setSaving(false);
    }
  }

  const fieldProps = { form, errors, onChange: handleChange };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit Home</DialogTitle>
          <DialogDescription className="text-xs">
            Contact details and payout notes for this bed-lease home. Fields marked * are required.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-4 py-2 max-h-[70vh] overflow-y-auto">
          <div className="col-span-2"><Field name="name" label="Facility Name *" {...fieldProps} /></div>
          <div className="col-span-2"><Field name="address" label="Address *" {...fieldProps} /></div>
          <Field name="city" label="City *" {...fieldProps} />
          <Field name="state" label="State *" {...fieldProps} />
          <Field name="zip" label="Zip *" {...fieldProps} />
          <Field name="phone" label="Phone *" type="tel" {...fieldProps} />
          <Field name="facility_number" label="Facility Number (License) *" {...fieldProps} />
          <Field name="licensee_name" label="Licensee Name (Owner)" {...fieldProps} />
          <Field name="contact_person" label="Point of Contact" {...fieldProps} />
          <Field name="contact_email" label="Contact Email" type="email" autoComplete="off" {...fieldProps} />

          <div className="col-span-2">
            <Label className="text-xs mb-1 block" htmlFor="blf-notes">Payout notes</Label>
            <Textarea
              id="blf-notes"
              rows={5}
              value={form.notes}
              onChange={(e) => handleChange("notes", e.target.value)}
              placeholder={'Who the check is made out to and how it goes out — e.g. "Pay to Home Care El Shamah LLC"'}
              className="text-sm"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Shown on this home&apos;s detail page whenever it is filled in. Leave blank to remove the note.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>{saving ? "Saving..." : "Save Changes"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
