import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/lib/AuthContext";
import { getFlagColorClass, flagSortIndex } from "@/lib/healthFlags";
import { canManageHealthFlags } from "@/lib/permissions";
import { textureAlert } from "@/lib/residentDiet";

export default function HealthFlagsSection({ residentId, foodTexture }) {
  const qc = useQueryClient();
  // Permission gate uses the REAL identity, never the impersonated one.
  // Admin/management may create catalog flag TYPES and remove a flag from a
  // resident; assigning an existing flag stays open (e.g. caregivers flagging
  // an observation).
  const { actualUser, actualFunctionalRole } = useAuth();
  const canManage = canManageHealthFlags(actualFunctionalRole, actualUser?.role);
  const [addOpen, setAddOpen] = useState(false);
  const [newFlagName, setNewFlagName] = useState("");

  const { data: residentFlags = [] } = useQuery({
    queryKey: ["resident-health-flags", residentId],
    queryFn: () => base44.entities.ResidentHealthFlag.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const { data: allFlags = [] } = useQuery({
    queryKey: ["health-flags"],
    queryFn: () => base44.entities.HealthFlag.list(),
  });

  const addFlagMutation = useMutation({
    mutationFn: async (flagId) => {
      const flag = allFlags.find(f => f.id === flagId);
      return base44.entities.ResidentHealthFlag.create({
        resident_id: residentId,
        health_flag_id: flagId,
        health_flag_name: flag?.name || "",
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["resident-health-flags", residentId] }),
  });

  const removeFlagMutation = useMutation({
    mutationFn: (id) => base44.entities.ResidentHealthFlag.delete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["resident-health-flags", residentId] }),
  });

  const createAndAddFlagMutation = useMutation({
    mutationFn: async () => {
      const created = await base44.entities.HealthFlag.create({ name: newFlagName.trim() });
      return base44.entities.ResidentHealthFlag.create({
        resident_id: residentId,
        health_flag_id: created.id,
        health_flag_name: created.name,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-health-flags", residentId] });
      qc.invalidateQueries({ queryKey: ["health-flags"] });
      setNewFlagName("");
      setAddOpen(false);
    },
  });

  const activeIds = new Set(residentFlags.map(f => f.health_flag_id));
  const availableFlags = allFlags
    .filter(f => !activeIds.has(f.id))
    .sort((a, b) => flagSortIndex(a.name) - flagSortIndex(b.name));

  return (
    <div>
      {textureAlert(foodTexture) && (
        <div data-testid="texture-alert" className="mb-2 rounded bg-red-600 text-white text-sm font-extrabold tracking-wide px-3 py-1.5 ring-2 ring-red-300">
          {textureAlert(foodTexture)} - choking risk, check before serving
        </div>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        {residentFlags.length === 0 && (
          <span className="text-xs text-muted-foreground italic">No health flags set.</span>
        )}
        {residentFlags.map(rf => (
          <Badge key={rf.id} className={`gap-1 pr-1 border-transparent ${getFlagColorClass(rf.health_flag_name || rf.health_flag_id)}`}>
            {rf.health_flag_name || rf.health_flag_id}
            {canManage && (
              <button onClick={() => removeFlagMutation.mutate(rf.id)} className="ml-0.5 rounded-full hover:bg-black/20">
                <X className="w-3 h-3" />
              </button>
            )}
          </Badge>
        ))}
        <Button size="sm" variant="ghost" className="h-6 text-xs text-muted-foreground" onClick={() => setAddOpen(true)}>
          <Plus className="w-3 h-3 mr-1" />Add flag
        </Button>
      </div>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add Health Flag</DialogTitle></DialogHeader>
          <div className="space-y-4">
            {availableFlags.length > 0 && (
              <div>
                <Label className="mb-2 block">Existing flags</Label>
                <div className="flex flex-wrap gap-2">
                  {availableFlags.map(f => (
                    <Button key={f.id} size="sm" className={`h-7 text-xs border-transparent ${getFlagColorClass(f.name)}`}
                      onClick={() => { addFlagMutation.mutate(f.id); setAddOpen(false); }}>
                      {f.name}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {canManage && (
              <div>
                <Label>Other (type a name)</Label>
                <div className="flex gap-2 mt-1">
                  <Input placeholder="e.g. Fall Risk" value={newFlagName} onChange={e => setNewFlagName(e.target.value)} />
                  <Button onClick={() => createAndAddFlagMutation.mutate()} disabled={!newFlagName.trim() || createAndAddFlagMutation.isPending}>
                    Add
                  </Button>
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}