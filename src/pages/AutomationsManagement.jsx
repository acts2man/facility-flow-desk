import React, { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Zap, Search, CheckCircle, AlertCircle, Clock } from "lucide-react";
import { format, parseISO } from "date-fns";

function statusIcon(status) {
  if (status === "success") return <CheckCircle className="w-4 h-4 text-green-600" />;
  if (status === "failure") return <AlertCircle className="w-4 h-4 text-red-600" />;
  return <Clock className="w-4 h-4 text-blue-600" />;
}

function AutomationRow({ automation, onToggle }) {
  const isActive = automation.is_active && !automation.is_archived;

  return (
    <Card className="mb-3">
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-2">
              <h4 className="font-semibold text-foreground">{automation.name}</h4>
              <Badge variant={isActive ? "default" : "secondary"}>
                {isActive ? "Active" : "Inactive"}
              </Badge>
              <Badge variant="outline" className="text-xs">
                {automation.automation_type}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground mb-2">
              Function: <span className="font-mono">{automation.function_name}</span>
            </p>
            {automation.schedule_label && (
              <p className="text-xs text-muted-foreground mb-2">
                Schedule: {automation.schedule_label}
              </p>
            )}
            {automation.entity_name && (
              <p className="text-xs text-muted-foreground mb-2">
                Entity: {automation.entity_name} ({automation.event_types?.join(", ")})
              </p>
            )}
            <div className="flex items-center gap-4 text-xs text-muted-foreground mt-2">
              <span>Runs: {automation.total_runs || 0}</span>
              <span>Success: {automation.successful_runs || 0}</span>
              <span>Failed: {automation.failed_runs || 0}</span>
              {automation.last_run_at && (
                <span>Last: {format(parseISO(automation.last_run_at), "MMM d, h:mm a")}</span>
              )}
            </div>
          </div>
          <Button
            size="sm"
            variant={isActive ? "default" : "outline"}
            onClick={() => onToggle(automation.id, !isActive)}
            className="shrink-0"
          >
            {isActive ? "Disable" : "Enable"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function AutomationsManagement() {
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const queryClient = useQueryClient();

  const { data: automations = [], isLoading } = useQuery({
    queryKey: ["automations"],
    queryFn: async () => {
      const response = await base44.functions.invoke("listAllAutomations", {});
      return response.data?.automations || [];
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async (automationId, isActive) => {
      // This would call a backend function to toggle
      return base44.functions.invoke("toggleAutomation", { automationId, isActive });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["automations"] });
    },
  });

  const filtered = useMemo(() => {
    return automations.filter(a => {
      const matchesSearch =
        a.name.toLowerCase().includes(search.toLowerCase()) ||
        a.function_name.toLowerCase().includes(search.toLowerCase());
      const matchesType = typeFilter === "all" || a.automation_type === typeFilter;
      return matchesSearch && matchesType;
    });
  }, [automations, search, typeFilter]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Automations Management"
        description="View and manage all scheduled, entity, and connector automations"
      />

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-muted-foreground" />
          <Input
            placeholder="Search automations..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-8"
          />
        </div>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="w-full sm:w-48">
            <SelectValue placeholder="Filter by type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Types</SelectItem>
            <SelectItem value="scheduled">Scheduled</SelectItem>
            <SelectItem value="entity">Entity</SelectItem>
            <SelectItem value="connector">Connector</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {isLoading ? (
        <div className="text-center py-8 text-muted-foreground">Loading automations...</div>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center">
            <Zap className="w-12 h-12 text-muted-foreground mx-auto mb-2 opacity-50" />
            <p className="text-muted-foreground">No automations found</p>
          </CardContent>
        </Card>
      ) : (
        <div>
          <p className="text-sm text-muted-foreground mb-4">
            {filtered.length} automation{filtered.length !== 1 ? "s" : ""}
          </p>
          {filtered.map(automation => (
            <AutomationRow
              key={automation.id}
              automation={automation}
              onToggle={(id, isActive) => toggleMutation.mutate(id, isActive)}
            />
          ))}
        </div>
      )}
    </div>
  );
}