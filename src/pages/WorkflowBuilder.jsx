import React, { useState } from "react";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Plus, ArrowRight, CheckCircle, AlertTriangle, Clock, Mail, MessageSquare, Zap, Play, Settings, Copy, Trash2, Edit2
} from "lucide-react";

const mockWorkflows = [
  { id: "1", name: "New Lead Auto-Assignment", trigger: "lead_created", enabled: true, runCount: 45, actions: [{ type: "send_email" }, { type: "create_task" }] },
  { id: "2", name: "SLA Breach Escalation", trigger: "sla_breach", enabled: true, runCount: 12, actions: [{ type: "notify_user" }] },
  { id: "3", name: "Assessment Follow-Up", trigger: "assessment_completed", enabled: false, runCount: 0, actions: [{ type: "send_email" }] }
];

const triggerTypes = [
  { id: "lead_created", name: "Lead Created", icon: Plus, color: "bg-blue-100 text-blue-800" },
  { id: "lead_stage_change", name: "Lead Stage Changed", icon: ArrowRight, color: "bg-purple-100 text-purple-800" },
  { id: "assessment_completed", name: "Assessment Completed", icon: CheckCircle, color: "bg-green-100 text-green-800" },
  { id: "sla_breach", name: "SLA Breach", icon: AlertTriangle, color: "bg-red-100 text-red-800" },
  { id: "scheduled_time", name: "Scheduled Time", icon: Clock, color: "bg-amber-100 text-amber-800" }
];

const actionTypes = [
  { id: "send_email", name: "Send Email", icon: Mail, color: "bg-blue-100 text-blue-800" },
  { id: "send_sms", name: "Send SMS", icon: MessageSquare, color: "bg-green-100 text-green-800" },
  { id: "notify_user", name: "Notify User", icon: AlertTriangle, color: "bg-amber-100 text-amber-800" }
];

export default function WorkflowBuilder() {
  const [workflows, setWorkflows] = useState(mockWorkflows);
  const [view, setView] = useState("list");

  const totalActive = workflows.filter(w => w.enabled).length;
  const totalExecutions = workflows.reduce((sum, w) => sum + (w.runCount || 0), 0);

  if (view === "edit" || view === "create") {
    return (
      <div>
        <PageHeader
          title={view === "create" ? "Create Workflow" : "Edit Workflow"}
          description="Configure workflow trigger and actions"
        >
          <Button variant="outline" onClick={() => setView("list")}>← Back</Button>
        </PageHeader>
        <Card>
          <CardContent className="pt-6">
            <p className="text-muted-foreground">Workflow editor placeholder...</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="Workflow Builder"
        description="Automate business processes and notifications"
      >
        <Button onClick={() => setView("create")} className="gap-2">
          <Plus className="w-4 h-4" />
          Create Workflow
        </Button>
      </PageHeader>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Total Workflows</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{workflows.length}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-green-700">Active</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-green-700">{totalActive}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-amber-700">Total Executions</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-amber-700">{totalExecutions}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-purple-700">Success Rate</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-purple-700">98.5%</p>
          </CardContent>
        </Card>
      </div>

      <div className="space-y-4">
        {workflows.map(workflow => {
          const triggerInfo = triggerTypes.find(t => t.id === workflow.trigger);
          const TriggerIcon = triggerInfo?.icon || AlertTriangle;
          return (
            <Card key={workflow.id} className="hover:shadow-lg transition-shadow">
              <CardContent className="pt-6">
                <div className="flex items-start gap-4 justify-between">
                  <div className="flex items-start gap-4 flex-1">
                    <div className={`p-3 rounded-lg shrink-0 ${triggerInfo?.color}`}>
                      <TriggerIcon className="w-5 h-5" />
                    </div>
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-2">
                        <h3 className="font-semibold text-foreground">{workflow.name}</h3>
                        <Badge className={workflow.enabled ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-800"}>
                          {workflow.enabled ? "Active" : "Inactive"}
                        </Badge>
                      </div>
                      <p className="text-sm text-muted-foreground">
                        Trigger: {triggerInfo?.name} • {workflow.actions.length} actions • {workflow.runCount} executions
                      </p>
                      <div className="flex gap-1 mt-2">
                        {workflow.actions.slice(0, 3).map((action, idx) => {
                          const actionInfo = actionTypes.find(a => a.id === action.type);
                          const ActionIcon = actionInfo?.icon || Mail;
                          return <Badge key={idx} className={actionInfo?.color}><ActionIcon className="w-3 h-3" /></Badge>;
                        })}
                        {workflow.actions.length > 3 && <Badge className="bg-gray-100 text-gray-800">+{workflow.actions.length - 3}</Badge>}
                      </div>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <Button variant="ghost" size="icon" onClick={() => setView("edit")}>
                      <Settings className="w-4 h-4" />
                    </Button>
                    <Button variant="ghost" size="icon">
                      <Copy className="w-4 h-4" />
                    </Button>
                    <Button variant="ghost" size="icon" className="text-red-600">
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </>
  );
}