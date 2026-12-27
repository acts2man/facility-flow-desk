import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Plus, Trash2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { canManageSensitiveResidentData, canEditResidentRecordFields } from "@/lib/permissions";

export const ALERT_TYPE_CONFIG = {
  food_med_allergy: { label: "Food/Med Allergy", color: "bg-red-500 text-white" },
  special_diet:     { label: "Special Diet",     color: "bg-yellow-400 text-black" },
  behavior:         { label: "Behavior",          color: "bg-purple-500 text-white" },
  awol_risk:        { label: "AWOL Risk",         color: "bg-rose-800 text-white" },
  medical:          { label: "Medical",           color: "bg-blue-500 text-white" },
};

const EMPTY = {
  alert_type: "medical",
  label: "",
  start_date: format(new Date(), "yyyy-MM-dd"),
  end_date: "",
  notes: "",
  create_care_note: false,
};

export default function ResidentAlertsTab({ residentId, residentName }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  // Permission gate uses the REAL identity, never the impersonated one.
  // Editing/deleting/deactivating existing alerts is admin/management-only;
  // adding an alert stays open to all (e.g. caregivers flagging an observation).
  const { actualUser, actualFunctionalRole } = useAuth();
  const canManage = canManageSensitiveResidentData(actualFunctionalRole, actualUser?.role) && canEditResidentRecordFields(actualFunctionalRole);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ ...EMPTY });
  const [editingId, setEditingId] = useState(null);

  const { data: alerts = [], isLoading } = useQuery({
    queryKey: ["resident-alerts", residentId],
    queryFn: () => base44.entities.ResidentAlert.filter({ resident_id: residentId }, "-start_date"),
    enabled: !!residentId,
  });

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const saveMutation = useMutation({
    mutationFn: async () => {
      const data = {
        ...form,
        resident_id: residentId,
        // start_date defaults to today if left blank; never a hard blocker.
        start_date: form.start_date || format(new Date(), "yyyy-MM-dd"),
        // Blank end_date = indefinite alert. Send null (NOT "") so the date
        // column accepts it.
        end_date: form.end_date || null,
        is_active: !form.end_date || form.end_date >= format(new Date(), "yyyy-MM-dd"),
      };
      const saved = editingId
        ? await base44.entities.ResidentAlert.update(editingId, data)
        : await base44.entities.ResidentAlert.create(data);

      // Optionally bridge to Notes (ResidentNote, note_type "care")
      if (!editingId && form.create_care_note) {
        const typeLabel = ALERT_TYPE_CONFIG[form.alert_type]?.label || form.alert_type;
        await base44.entities.ResidentNote.create({
          resident_id: residentId,
          note_type: "care",
          body: `[Alert Added — ${typeLabel}] ${form.label}${form.notes ? ". " + form.notes : ""}`,
          pinned: false,
          attachments: [],
          thread: [],
        });
      }
      return saved;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-alerts", residentId] });
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
      qc.invalidateQueries({ queryKey: ["all-resident-alerts"] });
      toast({ title: editingId ? "Alert updated" : "Alert added" });
      setOpen(false);
      setForm({ ...EMPTY });
      setEditingId(null);
    },
    onError: err => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => base44.entities.ResidentAlert.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-alerts", residentId] });
      qc.invalidateQueries({ queryKey: ["all-resident-alerts"] });
      toast({ title: "Alert removed" });
    },
  });

  const openEdit = (alert) => {
    setEditingId(alert.id);
    setForm({
      alert_type: alert.alert_type,
      label: alert.label,
      start_date: alert.start_date,
      end_date: alert.end_date || "",
      notes: alert.notes || "",
      create_care_note: false,
    });
    setOpen(true);
  };

  const activeAlerts   = alerts.filter(a => a.is_active);
  const inactiveAlerts = alerts.filter(a => !a.is_active);

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="font-semibold text-foreground">Active Alerts</h3>
          <p className="text-xs text-muted-foreground">These appear as badge strips on the Occupancy board</p>
        </div>
        <Button size="sm" onClick={() => { setEditingId(null); setForm({ ...EMPTY }); setOpen(true); }}>
          <Plus className="w-4 h-4 mr-1" /> Add Alert
        </Button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : activeAlerts.length === 0 ? (
        <div className="text-center py-10 text-muted-foreground text-sm border border-dashed rounded-lg">
          <AlertTriangle className="w-8 h-8 mx-auto mb-2 opacity-30" />
          No active alerts for this resident.
        </div>
      ) : (
        <div className="space-y-2 mb-6">
          {activeAlerts.map(alert => {
            const cfg = ALERT_TYPE_CONFIG[alert.alert_type] || { label: alert.alert_type, color: "bg-gray-500 text-white" };
            return (
              <div key={alert.id} className="flex items-center gap-3 p-3 rounded-lg border bg-card">
                <span className={`text-xs font-bold px-2 py-1 rounded-full whitespace-nowrap ${cfg.color}`}>{cfg.label}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground">{alert.label}</p>
                  {alert.notes && <p className="text-xs text-muted-foreground">{alert.notes}</p>}
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Since {format(new Date(alert.start_date), "MMM d, yyyy")}
                    {alert.end_date ? ` → ${format(new Date(alert.end_date), "MMM d, yyyy")}` : " (indefinite)"}
                  </p>
                </div>
                {canManage && (
                  <div className="flex gap-1">
                    <Button variant="ghost" size="sm" onClick={() => openEdit(alert)}>Edit</Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => deleteMutation.mutate(alert.id)}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {inactiveAlerts.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Expired / Inactive</p>
          <div className="space-y-2">
            {inactiveAlerts.map(alert => {
              const cfg = ALERT_TYPE_CONFIG[alert.alert_type] || { label: alert.alert_type, color: "bg-gray-400 text-white" };
              return (
                <div key={alert.id} className="flex items-center gap-3 p-3 rounded-lg border bg-muted/40 opacity-60">
                  <span className={`text-xs font-bold px-2 py-1 rounded-full whitespace-nowrap ${cfg.color}`}>{cfg.label}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-muted-foreground">{alert.label}</p>
                  </div>
                  {canManage && (
                    <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => deleteMutation.mutate(alert.id)}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <Dialog open={open} onOpenChange={v => { setOpen(v); if (!v) { setForm({ ...EMPTY }); setEditingId(null); } }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit Alert" : "Add Alert"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Type *</Label>
              <Select value={form.alert_type} onValueChange={v => set("alert_type", v)}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(ALERT_TYPE_CONFIG).map(([k, v]) => (
                    <SelectItem key={k} value={k}>{v.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Label *</Label>
              <Input className="mt-1" value={form.label} onChange={e => set("label", e.target.value)} placeholder="e.g. Peanut allergy - EpiPen on file" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>Start Date *</Label>
                <Input type="date" className="mt-1" value={form.start_date} onChange={e => set("start_date", e.target.value)} />
              </div>
              <div>
                <Label>End Date</Label>
                <Input type="date" className="mt-1" value={form.end_date} onChange={e => set("end_date", e.target.value)} placeholder="Leave blank = indefinite" />
              </div>
            </div>
            <div>
              <Label>Notes</Label>
              <Input className="mt-1" value={form.notes} onChange={e => set("notes", e.target.value)} placeholder="Optional detail..." />
            </div>
            {!editingId && (
              <div className="flex items-center gap-2 pt-1">
                <input type="checkbox" id="create_care_note" checked={form.create_care_note} onChange={e => set("create_care_note", e.target.checked)} className="w-4 h-4" />
                <label htmlFor="create_care_note" className="text-sm cursor-pointer">Also add entry to Care Notes</label>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => saveMutation.mutate()} disabled={!form.label || saveMutation.isPending}>
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}