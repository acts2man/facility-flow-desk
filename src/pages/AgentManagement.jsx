import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Plus, Pencil } from "lucide-react";
import { useToast } from "@/components/ui/use-toast";

export default function AgentManagement() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ name: "", email: "", active: true });

  const { data: agents = [], isLoading } = useQuery({
    queryKey: ["agents"],
    queryFn: () => base44.entities.Agent.list(),
  });

  const saveMutation = useMutation({
    mutationFn: (data) => editing
      ? base44.entities.Agent.update(editing.id, data)
      : base44.entities.Agent.create(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["agents"] });
      setDialogOpen(false);
      toast({ title: editing ? "Agent updated" : "Agent added" });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, active }) => base44.entities.Agent.update(id, { active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["agents"] }),
  });

  const openNew = () => {
    setEditing(null);
    setForm({ name: "", email: "", active: true });
    setDialogOpen(true);
  };

  const openEdit = (agent) => {
    setEditing(agent);
    setForm({ name: agent.name, email: agent.email || "", active: agent.active !== false });
    setDialogOpen(true);
  };

  const activeAgents = agents.filter(a => a.active !== false);
  const inactiveAgents = agents.filter(a => a.active === false);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">Agents</h2>
          <p className="text-sm text-muted-foreground">Manage placement agents available for lead assignment</p>
        </div>
        <Button size="sm" onClick={openNew}>
          <Plus className="w-4 h-4 mr-2" />Add Agent
        </Button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : (
        <div className="space-y-4">
          {/* Active agents */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
                Active ({activeAgents.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {activeAgents.length === 0 && (
                <p className="text-sm text-muted-foreground">No active agents.</p>
              )}
              {activeAgents.map(agent => (
                <div key={agent.id} className="flex items-center justify-between py-2 border-b last:border-0">
                  <div>
                    <p className="text-sm font-medium">{agent.name}</p>
                    {agent.email && <p className="text-xs text-muted-foreground">{agent.email}</p>}
                  </div>
                  <div className="flex items-center gap-3">
                    <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEdit(agent)}>
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    <Switch
                      checked={true}
                      onCheckedChange={() => toggleMutation.mutate({ id: agent.id, active: false })}
                    />
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* Inactive agents */}
          {inactiveAgents.length > 0 && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
                  Inactive ({inactiveAgents.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {inactiveAgents.map(agent => (
                  <div key={agent.id} className="flex items-center justify-between py-2 border-b last:border-0 opacity-60">
                    <div>
                      <p className="text-sm font-medium">{agent.name}</p>
                      {agent.email && <p className="text-xs text-muted-foreground">{agent.email}</p>}
                    </div>
                    <div className="flex items-center gap-3">
                      <Badge variant="outline" className="text-xs">Inactive</Badge>
                      <Switch
                        checked={false}
                        onCheckedChange={() => toggleMutation.mutate({ id: agent.id, active: true })}
                      />
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Agent" : "Add Agent"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Name *</Label>
              <Input
                value={form.name}
                onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
                placeholder="Full name"
                className="mt-1"
              />
            </div>
            <div>
              <Label>Email (optional)</Label>
              <Input
                type="email"
                value={form.email}
                onChange={e => setForm(p => ({ ...p, email: e.target.value }))}
                placeholder="agent@example.com"
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button
              onClick={() => saveMutation.mutate(form)}
              disabled={!form.name.trim() || saveMutation.isPending}
            >
              {saveMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}