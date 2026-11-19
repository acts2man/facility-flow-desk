import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import RecurringJobBanner from "@/components/recurring/RecurringJobBanner";
import RecurringMissesPanel from "@/components/recurring/RecurringMissesPanel";
import RecurringTemplateCard from "@/components/recurring/RecurringTemplateCard";
import RecurringTemplateDialog from "@/components/recurring/RecurringTemplateDialog";
import { todayLA } from "@/lib/dateLA";
import { unpauseConfirmSentence } from "@/lib/recurringTaskSchedule";
import {
  createTemplate, explainRecurringError, fetchJobState, fetchMisses, fetchOverview,
  fetchPeople, fetchRoleOptions, fetchTemplates, setTemplatePaused, updateTemplate,
} from "@/lib/recurringTasksApi";

// ── Recurring Tasks (/recurring-tasks) ───────────────────────────────────────
// The management screen for the recurring task templates (the schedule behind
// task_type 'recurring_task'). See docs/RECURRING_TASKS.md.
//
// ACCESS: Layout refuses every path canAccess() refuses, and canAccess sends
// this one to canViewRecurringTasks() — primary functional role
// executive_director or app_manager, nothing else. That is only what is SHOWN:
// recurring_task_template's RLS policies and all three screen functions enforce
// public.can_manage_recurring_tasks() in the database, so a non-manager who
// reached this URL would see zero templates and be refused every write.
//
// WHAT THIS SCREEN CANNOT DO, BY DESIGN:
//   • It cannot turn the daily job on or off, and cannot run the generator:
//     generate_recurring_tasks is not executable by `authenticated` at all, and
//     nothing in the database can change a cron job. Unpausing a template is
//     therefore inert while the job is off, and the banner says so.
//   • It cannot delete a template (the table grants no delete). Pause it, or
//     give it an end date.
//   • It cannot change a task copy that already exists — that is the Tasks page,
//     under task_recurring_task_guard.
//   • No holidays editor and no "Reassign open copies" button (owner decision
//     2026-11-19). Reassign in particular moves and cancels real task rows.
//
// Every date shown comes from the database's own rule functions
// (public.recurring_task_next_dates), never from a second copy of the cadence
// rules in the browser.
export default function RecurringTasks() {
  const qc = useQueryClient();
  const today = todayLA();
  const [editing, setEditing] = useState(null);     // { template } | { template: null } for New
  const [pauseTarget, setPauseTarget] = useState(null);
  const [missesTemplateId, setMissesTemplateId] = useState(null);
  const [actionError, setActionError] = useState("");

  const templatesQuery = useQuery({ queryKey: ["recurring-templates"], queryFn: fetchTemplates });
  const overviewQuery = useQuery({ queryKey: ["recurring-overview"], queryFn: () => fetchOverview(5) });
  const jobQuery = useQuery({ queryKey: ["recurring-job-state"], queryFn: fetchJobState, retry: false });
  const peopleQuery = useQuery({ queryKey: ["recurring-people"], queryFn: fetchPeople });
  const rolesQuery = useQuery({ queryKey: ["recurring-roles"], queryFn: fetchRoleOptions });
  const missesQuery = useQuery({
    queryKey: ["recurring-misses", missesTemplateId],
    queryFn: () => fetchMisses({ templateId: missesTemplateId }),
  });

  const templates = templatesQuery.data || [];
  const detailById = useMemo(() => {
    const map = {};
    for (const row of overviewQuery.data || []) map[row.template_id] = row;
    return map;
  }, [overviewQuery.data]);

  function refresh() {
    qc.invalidateQueries({ queryKey: ["recurring-templates"] });
    qc.invalidateQueries({ queryKey: ["recurring-overview"] });
    qc.invalidateQueries({ queryKey: ["recurring-misses"] });
  }

  const pauseMutation = useMutation({
    mutationFn: ({ id, paused }) => setTemplatePaused(id, paused),
    onSuccess: () => {
      setPauseTarget(null);
      setActionError("");
      refresh();
    },
    onError: err => {
      setPauseTarget(null);
      setActionError(explainRecurringError(err));
    },
  });

  const saveMutation = useMutation({
    mutationFn: ({ id, row }) => (id ? updateTemplate(id, row) : createTemplate(row)),
    onSuccess: () => {
      setEditing(null);
      setActionError("");
      refresh();
    },
  });

  const paused = templates.filter(t => t.is_paused);
  const live = templates.filter(t => !t.is_paused);
  const loading = templatesQuery.isLoading || overviewQuery.isLoading;

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
      <PageHeader
        title="Recurring Tasks"
        description="The schedules that create tasks by themselves. Executives only."
      >
        <Button onClick={() => setEditing({ template: null })}>
          <Plus className="mr-1.5 h-4 w-4" /> New template
        </Button>
      </PageHeader>

      <RecurringJobBanner
        state={jobQuery.data}
        isLoading={jobQuery.isLoading}
        error={jobQuery.error}
      />

      {templatesQuery.error && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {explainRecurringError(templatesQuery.error)}
        </div>
      )}
      {actionError && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">{actionError}</div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading templates&hellip;
        </div>
      ) : templates.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          No templates. &ldquo;New template&rdquo; creates one, paused.
        </p>
      ) : (
        <div className="space-y-5">
          <section className="space-y-3">
            <h2 className="text-sm font-medium uppercase tracking-wide text-muted-foreground">
              On ({live.length})
            </h2>
            {live.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                None. Every template is paused, so nothing is scheduled even when the job is on.
              </p>
            ) : (
              live.map(t => (
                <RecurringTemplateCard
                  key={t.id}
                  template={t}
                  detail={detailById[t.id]}
                  onEdit={tpl => setEditing({ template: tpl })}
                  onTogglePause={tpl => setPauseTarget(tpl)}
                  busy={pauseMutation.isPending}
                />
              ))
            )}
          </section>

          <section className="space-y-3">
            <h2 className="text-sm font-medium uppercase tracking-wide text-muted-foreground">
              Paused ({paused.length})
            </h2>
            {paused.map(t => (
              <RecurringTemplateCard
                key={t.id}
                template={t}
                detail={detailById[t.id]}
                onEdit={tpl => setEditing({ template: tpl })}
                onTogglePause={tpl => setPauseTarget(tpl)}
                busy={pauseMutation.isPending}
              />
            ))}
          </section>
        </div>
      )}

      <RecurringMissesPanel
        rows={missesQuery.data || []}
        templates={templates}
        templateId={missesTemplateId}
        onTemplateChange={setMissesTemplateId}
        isLoading={missesQuery.isLoading}
        error={missesQuery.error ? explainRecurringError(missesQuery.error) : ""}
      />

      <RecurringTemplateDialog
        open={Boolean(editing)}
        onOpenChange={open => !open && setEditing(null)}
        template={editing?.template || null}
        people={peopleQuery.data || []}
        roles={rolesQuery.data || []}
        today={today}
        saving={saveMutation.isPending}
        saveError={saveMutation.error ? explainRecurringError(saveMutation.error) : ""}
        onSave={row => saveMutation.mutate({ id: editing?.template?.id || null, row })}
      />

      <AlertDialog open={Boolean(pauseTarget)} onOpenChange={open => !open && setPauseTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pauseTarget?.is_paused ? "Turn this template on?" : "Pause this template?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pauseTarget?.is_paused
                ? unpauseConfirmSentence(pauseTarget.title, Boolean(jobQuery.data?.active))
                : `Pause “${pauseTarget?.title}”? No new copies are created from it. Copies that already ` +
                  `exist are not changed, except that a daily template's overdue copies are cleared on the next ` +
                  `work day with the note "Template paused".`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pauseMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => pauseMutation.mutate({ id: pauseTarget.id, paused: !pauseTarget.is_paused })}
              disabled={pauseMutation.isPending}
            >
              {pauseMutation.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {pauseTarget?.is_paused ? "Turn on this one template" : "Pause it"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
