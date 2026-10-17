import React, { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";

// Editable fields per driver. The write-in template has no base rate (each
// ride carries its own agreed amount), so that column is hidden for it.
const FIELDS = [
  ["base_rate", "Per ride ($)"],
  ["included_miles", "Included miles"],
  ["wheelchair_addon", "Wheelchair add-on ($)"],
  ["included_hours", "Included hours"],
  ["extra_half_hour_rate", "Per extra ½ hour ($)"],
];
const REQUIRED = new Set(["included_hours", "extra_half_hour_rate"]);

const toDraft = (d) => ({
  ...Object.fromEntries(FIELDS.map(([k]) => [k, d[k] ?? ""])),
  active: d.active !== false,
});

/**
 * Edit transport_driver rates. Finance / admin only — the table's RLS refuses
 * anyone else, and a refused update surfaces as an error here. A rate change
 * applies to rides priced AFTER it; rides already logged keep the total they
 * were saved with (the database reprices a ride only when the ride is edited).
 */
export default function TransportDriverRatesDialog({ open, onOpenChange, drivers }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [drafts, setDrafts] = useState({});

  useEffect(() => {
    if (open) setDrafts(Object.fromEntries(drivers.map(d => [d.id, toDraft(d)])));
  }, [open, drivers]);

  const save = useMutation({
    mutationFn: async () => {
      for (const d of drivers) {
        const draft = drafts[d.id];
        if (!draft) continue;
        const patch = {};
        for (const [k, label] of FIELDS) {
          if (k === "base_rate" && d.is_write_in) continue;
          const raw = String(draft[k]).trim();
          if (raw === "" && REQUIRED.has(k)) throw new Error(`${d.display_name}: ${label} is required.`);
          const val = raw === "" ? null : Number(raw);
          if (val !== null && !(val >= 0)) throw new Error(`${d.display_name}: ${label} must be 0 or more.`);
          if (k === "base_rate" && val === null) throw new Error(`${d.display_name}: ${label} is required.`);
          if (val !== (d[k] == null ? null : Number(d[k]))) patch[k] = val;
        }
        if (draft.active !== (d.active !== false)) patch.active = draft.active;
        if (Object.keys(patch).length) {
          try {
            await base44.entities.TransportDriver.update(d.id, patch);
          } catch (err) {
            // RLS refusal returns zero rows, which .single() reports as an error.
            if (/0 rows|coerce|PGRST116/i.test(err?.message || err?.code || "")) {
              throw new Error("Only accounting or an administrator can change driver rates.");
            }
            throw err;
          }
        }
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transport-drivers"] });
      toast({ title: "Driver rates saved", description: "New rides use these rates. Rides already logged keep their totals." });
      onOpenChange(false);
    },
    onError: (err) => toast({ title: "Rates not saved", description: err.message, variant: "destructive" }),
  });

  const setField = (id, k, v) => setDrafts(prev => ({ ...prev, [id]: { ...prev[id], [k]: v } }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Driver rates</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">
          Leave "Wheelchair add-on" or "Included miles" blank when a driver does not have one.
          Changes apply to rides saved from now on; rides already logged keep their totals.
        </p>
        <div className="space-y-4">
          {drivers.map(d => {
            const draft = drafts[d.id];
            if (!draft) return null;
            return (
              <div key={d.id} className="rounded-lg border p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-medium text-sm">{d.display_name}</p>
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Checkbox checked={draft.active} onCheckedChange={v => setField(d.id, "active", !!v)} />
                    Active
                  </label>
                </div>
                {d.notes && <p className="text-[11px] text-muted-foreground">{d.notes}</p>}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {FIELDS.filter(([k]) => !(k === "base_rate" && d.is_write_in)).map(([k, label]) => (
                    <div key={k}>
                      <p className="text-[11px] text-muted-foreground mb-0.5">{label}</p>
                      <Input type="number" min="0" step="0.01" className="h-8" value={draft[k]}
                        onChange={e => setField(d.id, k, e.target.value)} />
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? "Saving..." : "Save rates"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
