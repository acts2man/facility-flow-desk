import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQueryClient } from "@tanstack/react-query";
import { FileCheck2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import ValidatedDateInput from "@/components/ui/ValidatedDateInput";
import { useToast } from "@/components/ui/use-toast";
import { laDateOf } from "@/lib/dateLA";
import { isMCWrapPacketResident } from "@/lib/wrapPacket";
import { sbaReceivedTimestamp, formatSbaDate } from "@/lib/revisedSba";

/**
 * SbaReceivedDateSection — plain editable "SBA received date" on the Billing
 * tab.
 *
 * `resident.sba_received_at` drives the 'revised_sba_needed' alert
 * (sync_revised_sba_alerts compares it against the resident's last move-in),
 * and until now it was only ever written by the activation wizard. This gives
 * staff a normal way to correct or record it without going through an alert.
 *
 * Self-gates to MasterCare residents — the same gate WrapPacketSection uses —
 * because an SBA is a MasterCare artifact and the field is noise on a Private
 * Pay record.
 *
 * SBAs do NOT expire; there is deliberately no expiration field here.
 *
 * Props: resident, primaryAlias, onResidentUpdated.
 */
export default function SbaReceivedDateSection({ resident, primaryAlias, onResidentUpdated }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [value, setValue] = useState("");

  if (!isMCWrapPacketResident(primaryAlias)) return null;

  // Stored as timestamptz; laDateOf() reduces it to the Pacific calendar day,
  // which is what sbaReceivedTimestamp() anchors writes to.
  const currentDate = resident?.sba_received_at ? laDateOf(resident.sba_received_at) : null;

  const openEdit = () => {
    setValue(currentDate || "");
    setEditOpen(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await base44.entities.Resident.update(resident.id, {
        sba_received_at: value ? sbaReceivedTimestamp(value) : null,
      });
      qc.invalidateQueries({ queryKey: ["residents"] });
      onResidentUpdated?.();
      setEditOpen(false);
      toast({ title: "SBA received date updated" });
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-card border rounded-lg p-3 flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground flex items-center gap-1.5 mb-1">
          <FileCheck2 className="w-3.5 h-3.5" /> SBA received date
        </p>
        <p className="font-semibold text-sm">{currentDate ? formatSbaDate(currentDate) : "—"}</p>
      </div>
      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs shrink-0" onClick={openEdit}>
        <Pencil className="w-3 h-3 mr-1" />Edit
      </Button>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>SBA received date</DialogTitle></DialogHeader>
          <div>
            <Label htmlFor="sba-received-date">Date the SBA was received from MasterCare</Label>
            <ValidatedDateInput
              id="sba-received-date"
              className="mt-1"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              disabled={saving}
            />
            <p className="text-xs text-muted-foreground mt-1">
              Leave blank to clear. After a transfer this must be re-dated to the revised SBA, or
              the "Revised SBA needed after transfer" alert keeps re-raising.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)} disabled={saving}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
