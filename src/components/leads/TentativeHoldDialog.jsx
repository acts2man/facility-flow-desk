import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { facilityLabel } from "@/lib/leadCardFields";
import { saveTentativeHold } from "@/lib/tentativeHoldData";
import { tentativeHoldError } from "@/lib/tentativeHold";
import TentativeHoldFields from "@/components/leads/TentativeHoldFields";

const NONE = "__none__";

/**
 * Set / change / clear a lead's tentative hold on its own (the mobile lead
 * view has no full edit form). Writes ONLY the lead's target home + hold
 * columns through saveTentativeHold() (Lead.update). Never an assignment,
 * never a bed write. The database logs the change to audit_log.
 */
export default function TentativeHoldDialog({ open, onOpenChange, lead }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({});

  useEffect(() => {
    if (!open || !lead) return;
    setForm({
      target_facility_id: lead.target_facility_id || "",
      target_room_id: lead.target_room_id || "",
      target_bed_id: lead.target_bed_id || "",
      expected_move_in_date: lead.expected_move_in_date || "",
      tentative_status: lead.tentative_status || "",
      tentative_status_other: lead.tentative_status_other || "",
    });
  }, [open, lead]);

  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: open,
  });
  const facilityOptions = facilities
    .filter(f => f.status === "active" || f.id === lead?.target_facility_id)
    .sort((a, b) => facilityLabel(a).localeCompare(facilityLabel(b), undefined, { numeric: true }));

  const mutation = useMutation({
    mutationFn: () => saveTentativeHold(lead.id, form),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["lead", lead.id] });
      qc.invalidateQueries({ queryKey: ["leads"] });
      toast({ title: form.target_room_id ? "Tentative hold saved" : "Tentative hold cleared" });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Couldn't save the hold", description: err?.message || String(err), variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Tentative hold</DialogTitle></DialogHeader>
        <div className="space-y-4 max-h-[65vh] overflow-y-auto pr-1">
        <div className="space-y-4">
          <div>
            <Label>Target Home</Label>
            <Select
              value={form.target_facility_id || ""}
              onValueChange={v => {
                const next = v === NONE ? "" : v;
                setForm(p => ({
                  ...p,
                  target_facility_id: next,
                  ...(next === p.target_facility_id ? {} : { target_room_id: "", target_bed_id: "", tentative_status: "", tentative_status_other: "" }),
                }));
              }}
            >
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select home..." /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>None</SelectItem>
                {facilityOptions.map(f => (
                  <SelectItem key={f.id} value={f.id}>{facilityLabel(f)}{f.status !== "active" ? " (inactive)" : ""}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <TentativeHoldFields
            value={form}
            onChange={patch => setForm(p => ({ ...p, ...patch }))}
            leadId={lead?.id || null}
            enabled={open}
          />
        </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending || !!tentativeHoldError(form)}>
            {mutation.isPending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
