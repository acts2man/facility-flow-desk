import React, { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import { useToast } from "@/components/ui/use-toast";
import { addHome, updateHome, removeHome, ON_RECORD_CONFLICT } from "@/lib/adminCertificatesData";
import { useInvalidateAdminCert } from "@/hooks/useAdminCertData";
import { pickableFacilities } from "@/lib/facilityPicker";

const facilityLabel = (f) => (f.home_number ? `#${f.home_number} ${f.name}` : f.name);
const ON_RECORD_TAKEN = "Another certificate holder is already the administrator on record for this home. Turn that one off first.";

/** Homes a certificate covers: add, remove, role, since date, and the "On record for this home" toggle (one per home). */
export default function HomesPanel({ certificate, homes, facilities }) {
  const { toast } = useToast();
  const invalidate = useInvalidateAdminCert();
  const byId = new Map(facilities.map((f) => [f.id, f]));
  const used = new Set(homes.map((h) => h.facility_id));
  const [draft, setDraft] = useState({ facility_id: "", role: "", since_date: "", is_on_record: false });

  const onError = (e) => toast({
    title: "Could not save the home",
    description: e.code === ON_RECORD_CONFLICT && /on_record/.test(e.message || "") ? ON_RECORD_TAKEN : e.message,
    variant: "destructive",
  });
  const add = useMutation({
    mutationFn: () => addHome({ ...draft, certificate_id: certificate.id }),
    onSuccess: () => { invalidate(); setDraft({ facility_id: "", role: "", since_date: "", is_on_record: false }); },
    onError,
  });
  const update = useMutation({ mutationFn: ({ id, fields }) => updateHome(id, fields), onSuccess: () => invalidate(), onError });
  const remove = useMutation({ mutationFn: (id) => removeHome(id), onSuccess: () => invalidate(), onError });

  return (
    <div className="space-y-2" data-testid="homes-panel">
      {homes.length === 0 && <p className="text-sm text-muted-foreground">No homes yet.</p>}
      {homes.map((h) => {
        const f = byId.get(h.facility_id);
        return (
          <div key={h.id} className="flex flex-wrap items-end gap-3 rounded-md border p-2">
            <div className="min-w-[10rem] flex-1 text-sm font-medium">{f ? facilityLabel(f) : "Unknown home"}</div>
            <div className="w-40">
              <Label className="text-xs text-muted-foreground">Role</Label>
              <Input defaultValue={h.role || ""} aria-label="Role" onBlur={(e) => { if ((e.target.value || "") !== (h.role || "")) update.mutate({ id: h.id, fields: { ...h, role: e.target.value } }); }} />
            </div>
            <div className="w-40">
              <Label className="text-xs text-muted-foreground">Since</Label>
              <ValidatedDateInput value={h.since_date || ""} aria-label="Since" onChange={(e) => { if ((e.target.value || "") !== (h.since_date || "")) update.mutate({ id: h.id, fields: { ...h, since_date: e.target.value } }); }} />
            </div>
            <label className="flex items-center gap-2 text-sm pb-2">
              <Switch checked={!!h.is_on_record} onCheckedChange={(v) => update.mutate({ id: h.id, fields: { ...h, is_on_record: v } })} aria-label="On record for this home" />
              On record for this home
            </label>
            <Button size="icon" variant="ghost" aria-label="Remove home" onClick={() => remove.mutate(h.id)}><Trash2 className="w-4 h-4" /></Button>
          </div>
        );
      })}
      <div className="flex flex-wrap items-end gap-3 rounded-md border border-dashed p-2">
        <div className="min-w-[14rem] flex-1">
          <Label className="text-xs text-muted-foreground">Add a home</Label>
          <Select value={draft.facility_id || undefined} onValueChange={(v) => setDraft({ ...draft, facility_id: v })}>
            <SelectTrigger aria-label="Home to add"><SelectValue placeholder="Choose a home" /></SelectTrigger>
            <SelectContent>
              {pickableFacilities(facilities).filter((f) => !used.has(f.id)).map((f) => <SelectItem key={f.id} value={f.id}>{facilityLabel(f)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="w-40">
          <Label className="text-xs text-muted-foreground">Role</Label>
          <Input value={draft.role} aria-label="New home role" onChange={(e) => setDraft({ ...draft, role: e.target.value })} />
        </div>
        <div className="w-40">
          <Label className="text-xs text-muted-foreground">Since</Label>
          <ValidatedDateInput value={draft.since_date} aria-label="New home since" onChange={(e) => setDraft({ ...draft, since_date: e.target.value })} />
        </div>
        <label className="flex items-center gap-2 text-sm pb-2">
          <Switch checked={draft.is_on_record} onCheckedChange={(v) => setDraft({ ...draft, is_on_record: v })} aria-label="New home on record" /> On record
        </label>
        <Button size="sm" disabled={!draft.facility_id || add.isPending} onClick={() => add.mutate()}>Add home</Button>
      </div>
    </div>
  );
}
