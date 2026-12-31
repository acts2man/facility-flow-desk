// Asked before the admission forms are generated: who the responsible party is, and the boxes staff may tick now or
// leave blank for the overseer. Used by the resident generator and the lead card. Nothing is saved to the CRM; the
// answers only fill the documents. Rules: src/lib/packetDetailsDialog.js.
import React, { useEffect, useMemo, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertTriangle } from "lucide-react";
import {
  ADL_ITEMS, CAPACITY_OPTIONS, emptyPacketDetails, packetDetailsErrors, toPacketDetailsPayload,
} from "@/lib/packetDetailsDialog";

function Section({ title, hint, children }) {
  return (
    <div className="space-y-2 border-t pt-3 first:border-t-0 first:pt-0">
      <p className="text-sm font-semibold text-gray-800">{title}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {children}
    </div>
  );
}

function Field({ label, value, onChange, placeholder }) {
  const id = `packet-${label.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Label htmlFor={id} className="text-xs w-40">{label}</Label>
      <Input id={id} className="h-8 flex-1 min-w-[12rem]" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** One choice of several; pressing the picked one again clears it, so "leave it blank" is always possible. */
function OneOf({ value, options, onChange }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          type="button"
          key={o.value}
          aria-pressed={value === o.value}
          onClick={() => onChange(value === o.value ? "" : o.value)}
          className={`rounded-md border px-3 py-1.5 text-sm ${value === o.value ? "bg-primary text-primary-foreground border-primary" : "bg-white text-gray-700"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * props: open, onOpenChange, forms (keys being generated), defaults ({ responsible_party, room_type }), busy,
 *        onSubmit(packetDetails). Both buttons submit; "Leave the choices blank" sends only the responsible party.
 */
export default function PacketDetailsDialog({ open, onOpenChange, forms, defaults, onSubmit, busy }) {
  const [state, setState] = useState(() => emptyPacketDetails(defaults));
  const [roomTouched, setRoomTouched] = useState(false);
  const [errors, setErrors] = useState([]);
  useEffect(() => {
    if (open) {
      setState(emptyPacketDetails(defaults));
      setRoomTouched(false);
      setErrors([]);
    }
  }, [open]);
  // The room is looked up after the dialog opens; fill it in unless the person already chose.
  useEffect(() => {
    if (open && !roomTouched && defaults?.room_type) setState((s) => ({ ...s, room_type: defaults.room_type }));
  }, [open, defaults?.room_type]);

  const on = useMemo(() => new Set(forms || []), [forms]);
  const set = (k) => (v) => setState((s) => ({ ...s, [k]: v }));
  const setParty = (k) => (v) => setState((s) => ({ ...s, responsible_party: { ...s.responsible_party, [k]: v } }));
  const rp = state.responsible_party;
  const capacityForms = on.has("admissions_addendum") || on.has("fee_schedule") || on.has("house_rules");

  function submit(withChoices) {
    const found = packetDetailsErrors(state, withChoices);
    setErrors(found);
    if (!found.length) onSubmit(toPacketDetailsPayload(state, withChoices));
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Packet details</DialogTitle>
          <DialogDescription>
            Tick what you already know, or leave the choices blank for the overseer to finish. Used for these documents
            only; it does not change the profile.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <Section title="Responsible party" hint="Leave the name empty when the resident signs for themselves.">
            <Field label="Name" value={rp.name} onChange={setParty("name")} />
            <Field label="Relationship" value={rp.relationship} onChange={setParty("relationship")} placeholder="e.g. Daughter, Conservator" />
            <Field label="Phone" value={rp.phone} onChange={setParty("phone")} />
            <Field label="Email" value={rp.email} onChange={setParty("email")} />
            <Field label="Address" value={rp.address} onChange={setParty("address")} />
            {capacityForms && (
              <div className="space-y-2 pt-1">
                <p className="text-xs text-muted-foreground">Signing as (capacity)</p>
                <OneOf value={state.capacity} options={CAPACITY_OPTIONS.map((c) => ({ value: c.key, label: c.label }))} onChange={set("capacity")} />
                {state.capacity === "other" && <Field label="Other capacity" value={state.capacity_other} onChange={set("capacity_other")} />}
              </div>
            )}
          </Section>

          {(on.has("lic_604") || on.has("admissions_addendum")) && (
            <Section title="Room type">
              <OneOf
                value={state.room_type}
                options={[{ value: "single", label: "Single (private)" }, { value: "double", label: "Double (shared)" }]}
                onChange={(v) => { setRoomTouched(true); set("room_type")(v); }}
              />
            </Section>
          )}

          {on.has("lic_604") && (
            <>
              <Section title="Help with daily living (item 9)">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {ADL_ITEMS.map((a) => (
                    <label key={a.key} className="flex items-start gap-2 text-sm cursor-pointer">
                      <Checkbox
                        className="mt-0.5"
                        checked={state.adl.includes(a.key)}
                        onCheckedChange={() => set("adl")(state.adl.includes(a.key) ? state.adl.filter((k) => k !== a.key) : [...state.adl, a.key])}
                      />
                      <span>{a.label}</span>
                    </label>
                  ))}
                </div>
                {state.adl.includes("other") && <Field label="Other needs" value={state.adl_other} onChange={set("adl_other")} />}
              </Section>

              <Section title="Other services on the 604">
                <Field label="Other meal services" value={state.other_meals} onChange={set("other_meals")} />
                <label className="flex items-start gap-2 text-sm cursor-pointer">
                  <Checkbox className="mt-0.5" checked={state.bedside_care} onCheckedChange={() => set("bedside_care")(!state.bedside_care)} />
                  <span>Bedside care and tray service (item 17)</span>
                </label>
              </Section>

              <Section title="Personal items inventory" hint="This is the resident's own choice. Leave it blank unless they already told you.">
                <OneOf value={state.inventory} options={[{ value: "accept", label: "Accept" }, { value: "decline", label: "Decline" }]} onChange={set("inventory")} />
              </Section>
            </>
          )}

          {on.has("admissions_addendum") && (
            <Section title="Where notices go">
              <Field label="Email for notices" value={state.notices_email} onChange={set("notices_email")} />
              <Field label="Mailing address" value={state.notices_address} onChange={set("notices_address")} />
            </Section>
          )}

          {errors.length > 0 && (
            <div role="alert" className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2 space-y-1">
              {errors.map((e) => (
                <p key={e} className="flex items-start gap-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />{e}</p>
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <div className="flex flex-col sm:flex-row gap-2">
            <Button variant="outline" onClick={() => submit(false)} disabled={busy}>Leave the choices blank</Button>
            <Button onClick={() => submit(true)} disabled={busy}>Fill in and continue</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
