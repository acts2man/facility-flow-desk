import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Pencil, Languages } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { isOverseerRole, overseerSaveResidentFields } from "@/lib/overseerResidentFieldsApi";
import { canEditPCP, canEditResidentRecordFields } from "@/lib/permissions";
import { AMBULATORY_OPTIONS, AMBULATORY_LABEL } from "@/lib/rosterForm";

/**
 * LanguageMobilitySection - the two facts the LIC 9020A resident register needs:
 * the language the resident reads, and ambulatory status. Shown under the
 * Dentist block on the "PCP & Transportation" tab; same Edit permission as the
 * PCP block (real identity). Columns: resident.language_read, ambulatory_status
 * (migration 20261217113500). The Roster generator prefills from them.
 */
export default function LanguageMobilitySection({ resident, onUpdated, forceCanEdit = false }) {
  const { actualUser, actualFunctionalRole } = useAuth();
  const canManage = forceCanEdit || (canEditPCP(actualFunctionalRole, actualUser?.role) && canEditResidentRecordFields(actualFunctionalRole));
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ language_read: "", ambulatory_status: "" });

  const columnsLive = Object.prototype.hasOwnProperty.call(resident || {}, "ambulatory_status");
  const has = !!(resident?.language_read || resident?.ambulatory_status);

  const openEdit = () => {
    setForm({ language_read: resident.language_read || "", ambulatory_status: resident.ambulatory_status || "" });
    setOpen(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const languageFields = {
        language_read: form.language_read.trim() || null,
        ambulatory_status: form.ambulatory_status || null,
      };
      if (isOverseerRole(actualFunctionalRole)) await overseerSaveResidentFields(resident.id, "language", languageFields);
      else await base44.entities.Resident.update(resident.id, languageFields);
      qc.invalidateQueries({ queryKey: ["residents"] });
      onUpdated?.();
      setOpen(false);
    } catch (err) {
      toast({ title: "Not saved", description: err?.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 px-4 py-3">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <Languages className="w-3.5 h-3.5 text-indigo-700" />
            <p className="text-sm font-bold text-indigo-900 uppercase tracking-wide">Language &amp; Mobility</p>
          </div>
          {canManage && columnsLive && (
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-indigo-700 hover:text-indigo-900" onClick={openEdit}>
              <Pencil className="w-3 h-3 mr-1" />Edit
            </Button>
          )}
        </div>
        {!has ? (
          <p className="text-xs text-indigo-700 italic">
            Not filled in yet{canManage && columnsLive ? " - click Edit. The licensing roster (LIC 9020A) uses these." : "."}
          </p>
        ) : (
          <div className="space-y-1.5">
            <div><span className="text-xs text-muted-foreground block">Language read</span>
              <span className="text-sm font-semibold text-foreground">{resident.language_read || "-"}</span></div>
            <div><span className="text-xs text-muted-foreground block">Ambulatory status</span>
              <span className="text-sm font-semibold text-foreground">{AMBULATORY_LABEL[resident.ambulatory_status] || "-"}</span></div>
          </div>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Edit Language &amp; Mobility</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Language read</Label>
              <Input placeholder="English" maxLength={100} value={form.language_read}
                onChange={(e) => setForm((f) => ({ ...f, language_read: e.target.value }))} className="mt-1" />
            </div>
            <div>
              <Label>Ambulatory status</Label>
              <select className="mt-1 w-full border rounded-md h-9 px-2 text-sm bg-background" value={form.ambulatory_status}
                onChange={(e) => setForm((f) => ({ ...f, ambulatory_status: e.target.value }))}>
                {AMBULATORY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label || "Not set"}</option>)}
              </select>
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
