import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";

const empty = {
  first_name: "", last_name: "", date_of_birth: "", gender: "",
  care_level: "", notes: "", status: "lead", source: "", assigned_agent: "",
};

// Empty form strings must NOT be sent to the lead table: columns like
// date_of_birth (date) and screening_result (CHECK: null | 'pass' |
// 'restricted_flagged' | 'prohibited_hold') reject '' and Postgres fails the
// whole insert. Send null instead (valid for every nullable column, and the
// way to clear a field on edit) and drop blank values.
function cleanPayload(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = typeof v === "string" && v.trim() === "" ? null : v;
  }
  return out;
}

export default function LeadFormDialog({ open, onOpenChange, lead = null }) {
  const [form, setForm] = useState(empty);
  const [agentOther, setAgentOther] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();
  const isNew = !lead;

  const { data: agents = [] } = useQuery({
    queryKey: ["agents"],
    queryFn: () => base44.entities.Agent.filter({ active: true }),
    enabled: open,
  });

  useEffect(() => {
    if (lead) {
      setForm({
        first_name: lead.first_name || "",
        last_name: lead.last_name || "",
        date_of_birth: lead.date_of_birth || "",
        gender: lead.gender || "",
        care_level: lead.care_level || "",
        notes: lead.notes || "",
        status: lead.status || "lead",
        source: lead.source || "",
        assigned_agent: lead.assigned_agent || "",
      });
      // If existing agent doesn't match any active agent, treat as "other"
      setAgentOther("");
    } else {
      setForm(empty);
      setAgentOther("");
    }
  }, [lead, open]);

  const mutation = useMutation({
    mutationFn: (data) => lead
      ? base44.entities.Lead.update(lead.id, data)
      : base44.entities.Lead.create(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      toast({ title: lead ? "Lead updated" : "Lead created" });
      onOpenChange(false);
    },
    // Surface the real Postgres/Supabase error instead of failing silently —
    // a swallowed rejection here is exactly what hid the bad-payload bug.
    onError: (err) => {
      console.error("Lead save failed:", err);
      toast({
        title: "Couldn't save lead",
        description: err?.message || String(err),
        variant: "destructive",
      });
    },
  });

  const f = (field) => (e) => setForm(p => ({ ...p, [field]: e.target.value }));
  const fs = (field) => (v) => setForm(p => ({ ...p, [field]: v }));

  // Resolve the agent value to save: if "other" selected, use the typed name
  const handleSave = () => {
    // Resolve the free-text agent BEFORE cleaning so a blank "other" becomes null.
    const raw = { ...form };
    if (form.assigned_agent === "__other__") {
      raw.assigned_agent = agentOther.trim();
    }
    const data = cleanPayload(raw);
    // New leads always start in the "Lead" column with their activity/stage
    // clocks initialized so the board's touch-to-extend SLA works immediately.
    // Timestamps MUST be real ISO values (timestamptz columns) — never "now()".
    if (isNew) {
      const now = new Date().toISOString();
      data.status = "lead";
      data.last_activity_at = now;
      data.stage_entered_at = now;
    }
    mutation.mutate(data);
  };

  // Determine the select value for agent field (handles existing free-text values)
  const agentNames = agents.map(a => a.name);
  const agentSelectValue = !form.assigned_agent
    ? ""
    : agentNames.includes(form.assigned_agent)
      ? form.assigned_agent
      : "__other__";

  // Pre-fill "other" box if editing a lead with a non-standard agent
  useEffect(() => {
    if (lead && form.assigned_agent && !agentNames.includes(form.assigned_agent)) {
      setAgentOther(form.assigned_agent);
    }
  }, [agents]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{lead ? "Edit Lead" : "New Lead"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
          <div className="grid grid-cols-2 gap-4">
            <div><Label>First Name *</Label><Input value={form.first_name} onChange={f("first_name")} /></div>
            <div><Label>Last Name *</Label><Input value={form.last_name} onChange={f("last_name")} /></div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div><Label>Date of Birth</Label><Input type="date" value={form.date_of_birth} onChange={f("date_of_birth")} /></div>
            <div>
              <Label>Gender</Label>
              <Select value={form.gender} onValueChange={fs("gender")}>
                <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="male">Male</SelectItem>
                  <SelectItem value="female">Female</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Care Level</Label>
              <Select value={form.care_level} onValueChange={fs("care_level")}>
                <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">Low</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="dementia">Dementia</SelectItem>
                  <SelectItem value="palliative">Palliative</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Source</Label>
              <Select value={form.source} onValueChange={fs("source")}>
                <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="referral">Referral</SelectItem>
                  <SelectItem value="website">Website</SelectItem>
                  <SelectItem value="agency">Agency</SelectItem>
                  <SelectItem value="walk_in">Walk-in</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label>Assigned Agent</Label>
            <Select
              value={agentSelectValue}
              onValueChange={v => {
                fs("assigned_agent")(v);
                if (v !== "__other__") setAgentOther("");
              }}
            >
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select agent..." /></SelectTrigger>
              <SelectContent>
                {agents.map(a => (
                  <SelectItem key={a.id} value={a.name}>{a.name}</SelectItem>
                ))}
                <SelectItem value="__other__">Other (type name)</SelectItem>
              </SelectContent>
            </Select>
            {agentSelectValue === "__other__" && (
              <Input
                className="mt-2"
                placeholder="Enter agent name"
                value={agentOther}
                onChange={e => setAgentOther(e.target.value)}
              />
            )}
          </div>
          <div><Label>Notes</Label><Textarea value={form.notes} onChange={f("notes")} rows={3} placeholder="Any relevant notes..." /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={handleSave}
            disabled={!form.first_name || !form.last_name || mutation.isPending}
          >
            {mutation.isPending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}