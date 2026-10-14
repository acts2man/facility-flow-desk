import React from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { AlertTriangle, MapPin } from "lucide-react";

/**
 * Destination on the ride form: name (the existing `destination` column),
 * address and phone. For a Medical ride the resident's PCP, and for Other →
 * Dental the resident's dentist, is shown and pre-filled (by the tab); the
 * values are saved on the ride so they stay right if the provider changes.
 * When nothing is on file, a plain reminder points to the resident's account.
 */
export default function RideDestinationFields({ form, setForm, provider, nameLabel = "Destination" }) {
  const set = (patch) => setForm(f => ({ ...f, ...patch }));
  const applyProvider = () => set({
    destination: provider.name || "",
    destination_address: provider.address || "",
    destination_phone: provider.phone || "",
  });
  const summary = provider && !provider.missing
    ? [provider.name, provider.address, provider.phone].filter(Boolean).join(" · ")
    : "";
  const differs = provider && !provider.missing && (
    (form.destination || "") !== (provider.name || "")
    || (form.destination_address || "") !== (provider.address || "")
    || (form.destination_phone || "") !== (provider.phone || ""));

  return (
    <div className="space-y-2">
      {provider?.missing && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          No {provider.label} on file. Add one on the resident's account.
        </p>
      )}
      {provider && !provider.missing && (
        <div className="text-xs bg-violet-50/60 border border-violet-200 rounded px-2 py-1.5 flex items-start gap-1.5">
          <MapPin className="w-3.5 h-3.5 mt-0.5 shrink-0 text-violet-700" />
          <span className="flex-1">
            <span className="font-medium">Resident's {provider.label}: </span>{summary}
            {!provider.address && <span className="text-amber-700"> (no address on file)</span>}
          </span>
          {differs && (
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={applyProvider}>Use</Button>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>{nameLabel}</Label>
          <Input className="mt-1" value={form.destination || ""} onChange={e => set({ destination: e.target.value })}
            placeholder="Clinic / office / place" />
        </div>
        <div>
          <Label>Phone</Label>
          <Input className="mt-1" value={form.destination_phone || ""} onChange={e => set({ destination_phone: e.target.value })}
            placeholder="(916) 555-1234" />
        </div>
      </div>
      <div>
        <Label>Address</Label>
        <Input className="mt-1" value={form.destination_address || ""} onChange={e => set({ destination_address: e.target.value })}
          placeholder="Street, city, ZIP" />
      </div>
    </div>
  );
}
