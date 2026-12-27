import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Pencil, Smile } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { isOverseerRole, overseerSaveResidentFields } from "@/lib/overseerResidentFieldsApi";
import { canEditPCP, canEditResidentRecordFields } from "@/lib/permissions";

/**
 * DentistSection — the resident's dentist, shown directly under the PCP block
 * on the "PCP & Transportation" tab. Same look, Edit button, dialog and
 * permission as PCPSection: anyone can read it; editing uses canEditPCP with
 * the REAL identity (never the impersonated one).
 *
 * Columns (migration 20261013193728): dentist_name, dentist_address,
 * dentist_phone (free text, like current_pcp_phone), dentist_notes.
 *
 * Props:
 *   resident   — the resident record
 *   onUpdated  — optional callback fired after a successful save (parent refetch)
 */
const EMPTY = { dentist_name: "", dentist_address: "", dentist_phone: "", dentist_notes: "" };

export default function DentistSection({ resident, onUpdated, forceCanEdit = false }) {
  const { actualUser, actualFunctionalRole } = useAuth();
  const canManage = forceCanEdit || canEditPCP(actualFunctionalRole, actualUser?.role) && canEditResidentRecordFields(actualFunctionalRole);
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(EMPTY);

  // Until the migration is live the row carries no dentist_* keys: the block
  // still renders ("No dentist on file") but Edit is hidden so a save can't fail.
  const columnsLive = Object.prototype.hasOwnProperty.call(resident || {}, "dentist_name");
  const hasDentist = !!(resident?.dentist_name || resident?.dentist_address || resident?.dentist_phone);

  const openEdit = () => {
    setForm({
      dentist_name: resident.dentist_name || "",
      dentist_address: resident.dentist_address || "",
      dentist_phone: resident.dentist_phone || "",
      dentist_notes: resident.dentist_notes || "",
    });
    setOpen(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const dentistFields = {
        dentist_name: form.dentist_name.trim() || null,
        dentist_address: form.dentist_address.trim() || null,
        dentist_phone: form.dentist_phone.trim() || null,
        dentist_notes: form.dentist_notes.trim() || null,
      };
      if (isOverseerRole(actualFunctionalRole)) await overseerSaveResidentFields(resident.id, "dentist", dentistFields);
      else await base44.entities.Resident.update(resident.id, dentistFields);
      qc.invalidateQueries({ queryKey: ["residents"] });
      onUpdated?.();
      setOpen(false);
    } catch (err) {
      toast({ title: "Dentist not saved", description: err?.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="rounded-lg border border-teal-200 bg-teal-50/60 px-4 py-3">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <Smile className="w-3.5 h-3.5 text-teal-700" />
            <p className="text-sm font-bold text-teal-900 uppercase tracking-wide">Dentist</p>
          </div>
          {canManage && columnsLive && (
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-teal-700 hover:text-teal-900" onClick={openEdit}>
              <Pencil className="w-3 h-3 mr-1" />Edit
            </Button>
          )}
        </div>

        {!hasDentist ? (
          <p className="text-xs text-teal-700 italic">
            No dentist on file{canManage && columnsLive ? " — click Edit to add." : "."}
          </p>
        ) : (
          <div className="space-y-1.5">
            {resident.dentist_name && <div><span className="text-xs text-muted-foreground block">Dentist / Practice</span>
              <span className="text-sm font-semibold text-foreground">{resident.dentist_name}</span></div>}
            {resident.dentist_phone && <div><span className="text-xs text-muted-foreground block">Phone</span>
              <span className="text-sm font-medium text-foreground">{resident.dentist_phone}</span></div>}
            {resident.dentist_address && <div><span className="text-xs text-muted-foreground block">Address</span>
              <span className="text-sm font-medium text-foreground">{resident.dentist_address}</span></div>}
            {resident.dentist_notes && <div><span className="text-xs text-muted-foreground block">Notes</span>
              <span className="text-sm text-foreground">{resident.dentist_notes}</span></div>}
          </div>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Edit Dentist</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Dentist / Practice Name</Label>
              <Input placeholder="Smile Dental Group" value={form.dentist_name}
                onChange={e => setForm(f => ({ ...f, dentist_name: e.target.value }))} className="mt-1" />
            </div>
            <div>
              <Label>Address</Label>
              <Input placeholder="123 Main St, Sacramento, CA 95814" value={form.dentist_address}
                onChange={e => setForm(f => ({ ...f, dentist_address: e.target.value }))} className="mt-1" />
            </div>
            <div>
              <Label>Phone</Label>
              <Input placeholder="(916) 555-1234" value={form.dentist_phone}
                onChange={e => setForm(f => ({ ...f, dentist_phone: e.target.value }))} className="mt-1" />
            </div>
            <div>
              <Label>Notes (optional)</Label>
              <Input placeholder="e.g. Ask for Dr. Lee; parking in back" value={form.dentist_notes}
                onChange={e => setForm(f => ({ ...f, dentist_notes: e.target.value }))} className="mt-1" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
