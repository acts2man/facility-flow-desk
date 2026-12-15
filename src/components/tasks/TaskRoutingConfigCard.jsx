import React, { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { Building2, Loader2, ClipboardCheck, AlertTriangle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { makeUserVisibility } from "@/lib/userVisibility";
import { useAuth } from "@/lib/AuthContext";
import { canWriteAppConfig } from "@/lib/appConfigAccess";
import {
  DEPARTMENTS,
  INSURANCE_VERIFICATION_ASSIGNEE_KEY,
  configMapFromRows,
  taskRoutingHealth,
  taskRoutingIssueMessage,
} from "@/lib/taskDepartments";

const displayName = (u) =>
  u?.display_name || [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.email || "Unknown";

/**
 * Admin Users → Task routing. The four app_config seats that task routing
 * reads (src/lib/taskDepartments.js): each department's default assignee and
 * the monthly insurance-verification default. Values are user EMAILS, the
 * same convention as collections_task_assignees; the picker shows people so
 * nobody types one by hand.
 *
 * Changing a seat here changes where NEW tasks land. Tasks already routed
 * keep their assignee — a handover is Operations' job through reassignment.
 */
export default function TaskRoutingConfigCard() {
  const qc = useQueryClient();
  const { toast } = useToast();
  // Reading app_config is open to every signed-in user; changing it is limited to executives and the app manager
  // (database policy; see src/lib/appConfigAccess.js). Everyone else sees the seats read-only.
  const { functionalRole } = useAuth();
  const canWrite = canWriteAppConfig(functionalRole);

  const { data: configRows = [], isLoading } = useQuery({
    queryKey: ["app-config"],
    queryFn: async () => {
      const rows = await base44.entities.AppConfig.list();
      return Array.isArray(rows) ? rows : [];
    },
  });
  const { data: activeUsers = [] } = useQuery({
    queryKey: ["active-users"],
    queryFn: async () => {
      const rows = await base44.entities.User.filter({ is_active: true });
      return Array.isArray(rows) ? rows : [];
    },
  });
  const { data: assignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: async () => {
      const rows = await base44.entities.FunctionalAssignment.list();
      return Array.isArray(rows) ? rows : [];
    },
  });

  const config = useMemo(() => configMapFromRows(configRows), [configRows]);
  const health = useMemo(
    () => taskRoutingHealth({ config, users: activeUsers }),
    [config, activeUsers],
  );
  // Same picker rule as the Tasks page: system roles and caregivers are not
  // task assignees, so they are not offered as a department's default either.
  const vis = useMemo(() => makeUserVisibility(assignments), [assignments]);
  const options = useMemo(
    () => activeUsers.filter((u) => vis.isAssignable(u)).sort((a, b) => displayName(a).localeCompare(displayName(b))),
    [activeUsers, vis],
  );

  const [draft, setDraft] = useState({});
  const valueFor = (key) => {
    if (key in draft) return draft[key];
    const email = (config[key] || "").trim().toLowerCase();
    const match = options.find((u) => (u.email || "").trim().toLowerCase() === email);
    return match ? match.id : "";
  };

  const saveMutation = useMutation({
    mutationFn: async ({ key, userId }) => {
      const user = activeUsers.find((u) => u.id === userId);
      if (!user?.email) throw new Error("Choose an active user with an email address.");
      const value = user.email.trim().toLowerCase();
      const existing = configRows.find((r) => r.key === key);
      // app_config is keyed on `key` — the adapter's update() wants the row's
      // id, which this table does not have, so writes go by key.
      if (existing) {
        const { error } = await supabase
          .from("app_config")
          .update({ value, updated_at: new Date().toISOString() })
          .eq("key", key);
        if (error) throw error;
      } else {
        const { error } = await supabase
          .from("app_config")
          .insert({ key, value, updated_at: new Date().toISOString() });
        if (error) throw error;
      }
      return { key, name: displayName(user) };
    },
    onSuccess: ({ key, name }) => {
      qc.invalidateQueries({ queryKey: ["app-config"] });
      setDraft((d) => { const next = { ...d }; delete next[key]; return next; });
      toast({ title: "Task routing updated", description: `New tasks for this seat now go to ${name}.` });
    },
    onError: (e) => toast({
      title: "Could not save",
      description: /row-level security|permission denied/i.test(e?.message || "")
        ? "Only an executive or the app manager can change task routing."
        : e.message,
      variant: "destructive",
    }),
  });

  const rows = [
    ...DEPARTMENTS.map((d) => ({
      key: d.configKey,
      icon: Building2,
      title: `${d.label} department`,
      subtitle: `Department tasks resolve to the ${d.seat} the moment they are created.`,
    })),
    {
      key: INSURANCE_VERIFICATION_ASSIGNEE_KEY,
      icon: ClipboardCheck,
      title: "Monthly insurance verification",
      subtitle: "Who the automatic Anthem verification tasks are assigned to. Usually Resident Services; may be the Office Assistant.",
    },
  ];

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Building2 className="w-5 h-5" /> Task routing
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          Where a task handed to a department lands, and who the monthly insurance checks go to.
          Changing a seat affects new tasks only; anything already assigned stays put until
          Operations reassigns it.
        </p>
        {!canWrite && (
          <p className="text-xs text-amber-700 mt-1">
            View only. Only an executive or the app manager can change these seats.
          </p>
        )}
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-4">
            {rows.map((row) => {
              const h = health.find((x) => x.key === row.key);
              const current = valueFor(row.key);
              const storedId = (() => {
                const email = (config[row.key] || "").trim().toLowerCase();
                return options.find((u) => (u.email || "").trim().toLowerCase() === email)?.id || "";
              })();
              const dirty = current && current !== storedId;
              const Icon = row.icon;
              return (
                <div key={row.key} className="flex flex-wrap items-start gap-3 rounded-lg border px-4 py-3">
                  <Icon className="w-5 h-5 text-muted-foreground mt-0.5" />
                  <div className="flex-1 min-w-[16rem] max-md:min-w-0">
                    <p className="text-sm font-medium">{row.title}</p>
                    <p className="text-xs text-muted-foreground">{row.subtitle}</p>
                    {h && h.status !== "ok" && (
                      <p className="text-xs text-red-600 mt-1 inline-flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5" /> {taskRoutingIssueMessage(h)}
                      </p>
                    )}
                    {h?.status === "ok" && (
                      <p className="text-xs text-emerald-700 mt-1">Currently {displayName(h.user)} ({h.email}).</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 max-md:w-full max-md:flex-wrap">
                    <Select
                      value={current}
                      onValueChange={(v) => setDraft((d) => ({ ...d, [row.key]: v }))}
                      disabled={!canWrite}
                    >
                      <SelectTrigger className="w-64 h-9 text-sm max-md:w-full max-md:flex-1"><SelectValue placeholder="Choose a person" /></SelectTrigger>
                      <SelectContent>
                        {options.map((u) => (
                          <SelectItem key={u.id} value={u.id}>
                            <div className="flex flex-col">
                              <span>{displayName(u)}</span>
                              <span className="text-xs text-muted-foreground">{u.email}</span>
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm"
                      disabled={!canWrite || !dirty || saveMutation.isPending}
                      onClick={() => saveMutation.mutate({ key: row.key, userId: current })}
                    >
                      {saveMutation.isPending ? "Saving…" : "Save"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
