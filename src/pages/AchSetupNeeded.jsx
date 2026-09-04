import React, { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Landmark, Mail, Phone, CheckCircle2, Send, ClipboardList } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import PageHeader from "@/components/PageHeader";
import EmptyState from "@/components/EmptyState";
import { useAuth } from "@/lib/AuthContext";
import { canAccessAchSetup } from "@/lib/permissions";
import { formatCurrency } from "@/lib/financeUtils";
import {
  fetchAchGaps,
  fetchAchLookups,
  fetchAchGapTasks,
  fetchAchEnrollments,
  achPairKey,
  recheckDate,
  resolveGapIds,
  needsBankingDetails,
  groupByCompany,
  groupByPerson,
  markSubmitted,
  markApproved,
  markManyApproved,
} from "@/lib/achEnrollmentData";

/**
 * ACH Setup Needed — the worklist of people who are scheduled to work for a
 * company that has not yet approved them as an ACH payee.
 *
 * WHY THIS IS ITS OWN SCREEN
 * The bank approves a payee per funding company, not per person, so someone can
 * be set up at one company and not another. Approval takes 3 full business days,
 * which means a gap noticed on payday is already a live check. The daily sweep
 * already records these, but they sit mixed in with every other alert; this is
 * the list you work down while sitting in the bank portal.
 *
 * WHY THE MAIN LIST IS GROUPED BY COMPANY
 * One bank portal at a time. Everything for a company has to be on screen
 * together, biggest exposure first, or the operator is bouncing between logins.
 *
 * ACCESS
 * Exec-only. The route is already blocked for everyone else by Layout's Access
 * Denied panel (canAccess → ACH_SETUP_PATHS in src/lib/permissions.js), so this
 * component does not mount for them and fires no request. The guard below is a
 * second, independent stop for the case where it is rendered outside that
 * layout. Accounting roles are deliberately excluded — these rows carry pay
 * exposure and bank account last-4 across companies.
 *
 * THE TASK LINE UNDER EACH ROW
 * Every gap here also exists as an alert, and promote_alerts_to_tasks turns that
 * alert into a task in somebody's duty list. Since 20260904133000 the enrollment
 * write here keeps that task in step automatically, so the two can no longer
 * disagree — but only if the person working this screen can SEE that the task
 * and the row are the same item. Hence the muted "Task: due … · assigned to …"
 * line: a LABEL, never a control. The work is done here; Tasks only points back.
 *
 * ?alert=<id> focuses one row — the deep link the Tasks screen's Auto chip uses.
 */
export default function AchSetupNeeded() {
  const { user } = useAuth();
  const isExec = canAccessAchSetup(user?.role);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [searchParams, setSearchParams] = useSearchParams();

  // Selection is keyed on the resolved id pair, not on display strings, so a
  // refetch that reorders rows can never move a tick onto a different person.
  const [selected, setSelected] = useState(() => new Set());

  const gapsQuery = useQuery({
    queryKey: ["ach-gaps"],
    queryFn: fetchAchGaps,
    enabled: isExec,
  });

  const lookupsQuery = useQuery({
    queryKey: ["ach-lookups"],
    queryFn: fetchAchLookups,
    enabled: isExec,
    staleTime: 5 * 60 * 1000,
  });

  // The alert → task link for every gap, and the enrollment records themselves.
  // Both are display-only here. Neither failing may take the worklist down: a
  // missing task label is a cosmetic loss, an unusable bank worklist is not.
  const tasksQuery = useQuery({
    queryKey: ["ach-gap-tasks"],
    queryFn: fetchAchGapTasks,
    enabled: isExec,
  });

  const enrollmentsQuery = useQuery({
    queryKey: ["ach-enrollments"],
    queryFn: fetchAchEnrollments,
    enabled: isExec,
  });

  const gaps = useMemo(() => gapsQuery.data || [], [gapsQuery.data]);
  const lookups = lookupsQuery.data;
  const gapTasks = tasksQuery.data;
  const enrollments = enrollmentsQuery.data;

  // Attach the resolved ids once, here, so every downstream consumer (row
  // buttons, select-all, bulk approve) agrees on which rows are actionable.
  //
  // The task and enrollment lookups hang off the SAME resolved id pair the
  // buttons write with — never off the RPC's own columns — so a label can never
  // name a different person than the button beside it would act on. A row that
  // does not resolve simply carries no task line, exactly as it carries no
  // buttons.
  const allRows = useMemo(
    () => gaps.map(row => {
      const ids = resolveGapIds(row, lookups);
      const pair = ids.resolved ? achPairKey(ids.staff_id, ids.llc_id) : null;
      return {
        ...row,
        ids,
        task: pair ? gapTasks?.byPair?.get(pair) || null : null,
        enrollment: pair ? enrollments?.get(pair) || null : null,
      };
    }),
    [gaps, lookups, gapTasks, enrollments],
  );

  // ?alert=<id> — arriving from a task, focused on the one item that task is
  // about. Resolved through the alert's own context_key, so the focus lands on
  // an exact (person, company), never on a name match.
  const focusAlertId = searchParams.get("alert");
  const focusEntry = focusAlertId ? gapTasks?.byAlertId?.get(focusAlertId) || null : null;
  const focusPair = focusEntry ? achPairKey(focusEntry.staff_id, focusEntry.llc_id) : null;

  const focusRows = useMemo(() => {
    if (!focusPair) return null;
    const only = allRows.filter(
      r => r.ids.resolved && achPairKey(r.ids.staff_id, r.ids.llc_id) === focusPair,
    );
    // A focus that matches nothing falls back to the whole list rather than an
    // empty screen: the gap has almost certainly been cleared since the task was
    // written, and the banner below says so.
    return only.length > 0 ? only : null;
  }, [allRows, focusPair]);

  const rows = focusRows || allRows;
  const focusWorker = focusRows ? focusRows[0].worker : null;
  // Only claim the item is gone once we have actually looked for it — never
  // because the lookup is still in flight or failed.
  const focusMissed =
    Boolean(focusAlertId) && !focusRows && !tasksQuery.isLoading && !tasksQuery.isError;
  const clearFocus = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("alert");
    setSearchParams(next, { replace: true });
  };

  // Two different jobs. A person with no account on file anywhere cannot be
  // actioned in the bank portal at all — they need chasing for their details
  // first — so they are pulled out of the main worklist entirely and handled in
  // their own section below.
  const actionable = useMemo(() => rows.filter(r => !needsBankingDetails(r)), [rows]);
  const chaseRows = useMemo(() => rows.filter(needsBankingDetails), [rows]);

  const companies = useMemo(() => groupByCompany(actionable), [actionable]);
  const people = useMemo(() => groupByPerson(chaseRows, lookups), [chaseRows, lookups]);

  const totalExposure = useMemo(() => rows.reduce((sum, r) => sum + r.exposure, 0), [rows]);
  const actionableExposure = useMemo(
    () => actionable.reduce((sum, r) => sum + r.exposure, 0),
    [actionable],
  );
  const chaseExposure = useMemo(
    () => chaseRows.reduce((sum, r) => sum + r.exposure, 0),
    [chaseRows],
  );

  const refresh = () => {
    setSelected(new Set());
    // The nav count badge shares this key, so it drops in step with the list.
    queryClient.invalidateQueries({ queryKey: ["ach-gaps"] });
    // The trigger moves the task's due date and may close it outright, so the
    // task line has to be re-read after every write or it would show the state
    // from before the click.
    queryClient.invalidateQueries({ queryKey: ["ach-gap-tasks"] });
    queryClient.invalidateQueries({ queryKey: ["ach-enrollments"] });
  };

  // Write failures surface as generic copy on purpose: a raw database error
  // string would put internal table and column names on an operator's screen.
  const writeError = (err) => {
    console.error("[AchSetupNeeded] write failed", err);
    toast({
      title: "Could not save that change",
      description: "Nothing was recorded. Try again, or contact an administrator if this continues.",
      variant: "destructive",
    });
  };

  const submitMutation = useMutation({
    mutationFn: markSubmitted,
    onSuccess: (_data, vars) => {
      toast({ title: `${vars.worker} marked as submitted to the bank` });
      refresh();
    },
    onError: writeError,
  });

  const approveMutation = useMutation({
    mutationFn: markApproved,
    onSuccess: (_data, vars) => {
      toast({ title: `${vars.worker} approved` });
      refresh();
    },
    onError: writeError,
  });

  const bulkApproveMutation = useMutation({
    mutationFn: markManyApproved,
    onSuccess: (_data, vars) => {
      toast({ title: `${vars.length} ${vars.length === 1 ? "person" : "people"} approved` });
      refresh();
    },
    onError: writeError,
  });

  const busy =
    submitMutation.isPending || approveMutation.isPending || bulkApproveMutation.isPending;

  const keyOf = (row) => `${row.ids.staff_id}::${row.ids.llc_id}`;

  const toggle = (row) => {
    const key = keyOf(row);
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const toggleCompany = (companyRows, allOn) => {
    setSelected(prev => {
      const next = new Set(prev);
      for (const row of companyRows) {
        if (!row.ids.resolved) continue;
        if (allOn) next.delete(keyOf(row)); else next.add(keyOf(row));
      }
      return next;
    });
  };

  // Selection is a set of keys; map it back to id pairs for the write. Reading
  // from `actionable` (not from stale state) means a row that disappeared on a
  // refetch can never be included in a batch.
  const selectedIds = useMemo(
    () => actionable
      .filter(r => r.ids.resolved && selected.has(keyOf(r)))
      .map(r => ({ staff_id: r.ids.staff_id, llc_id: r.ids.llc_id })),
    [actionable, selected],
  );

  if (!isExec) return null;

  const isLoading = gapsQuery.isLoading || lookupsQuery.isLoading;
  const loadError = gapsQuery.isError || lookupsQuery.isError;

  return (
    <div className="p-4 md:p-6">
      <PageHeader
        title="ACH Setup Needed"
        description="The bank needs 3 full business days to approve a new payee. Anyone listed here will be paid by live check if they are not set up before the period closes."
      />

      {isLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : loadError ? (
        <EmptyState
          icon={Landmark}
          title="Could not load the worklist"
          description="Try again, or contact an administrator if this continues."
        />
      ) : (
        <>
          {focusWorker && (
            <div className="mb-4 flex items-center justify-between gap-3 flex-wrap rounded-md border bg-muted/40 px-4 py-3">
              <div className="text-sm text-foreground">
                Showing the one item that task is about — <strong>{focusWorker}</strong> at{" "}
                <strong>{rows[0]?.llc_name}</strong>.
              </div>
              <Button variant="outline" size="sm" onClick={clearFocus}>Show everyone</Button>
            </div>
          )}

          {focusMissed && (
            <div className="mb-4 rounded-md border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
              That task's item is no longer on this worklist — it has been set up, or the worker is
              no longer scheduled at that company. Showing everything still outstanding.
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 mb-6">
            <SummaryTile label="Open gaps" value={rows.length} />
            <SummaryTile label="Total exposure" value={formatCurrency(totalExposure)} />
          </div>

          {/* ── The worklist proper: people the bank can be asked about today ── */}
          <div className="flex items-baseline justify-between gap-3 flex-wrap mb-3">
            <div>
              <h2 className="text-lg font-semibold text-foreground">Ready for the bank portal</h2>
              <p className="text-sm text-muted-foreground">
                {actionable.length} {actionable.length === 1 ? "person" : "people"} ·{" "}
                {formatCurrency(actionableExposure)} at risk. Their account is already known —
                the payee just has to be added at this company.
              </p>
            </div>
            {selectedIds.length > 0 && (
              <Button
                disabled={busy}
                onClick={() => bulkApproveMutation.mutate(selectedIds)}
              >
                <CheckCircle2 className="w-4 h-4 mr-1.5" />
                Mark {selectedIds.length} selected approved
              </Button>
            )}
          </div>

          {companies.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title="Nothing waiting on the bank"
              description="Everyone whose account is on file is already approved at every company they are scheduled to work for."
            />
          ) : (
            <div className="space-y-4">
              {companies.map(company => {
                const selectable = company.rows.filter(r => r.ids.resolved);
                const allOn =
                  selectable.length > 0 && selectable.every(r => selected.has(keyOf(r)));
                return (
                  <Card key={company.llc_name}>
                    <CardContent className="p-0">
                      <div className="flex items-center gap-3 px-4 py-3 border-b bg-muted/40">
                        {selectable.length > 0 && (
                          <Checkbox
                            checked={allOn}
                            onCheckedChange={() => toggleCompany(company.rows, allOn)}
                            aria-label={`Select everyone at ${company.llc_name}`}
                          />
                        )}
                        <div className="min-w-0">
                          <div className="font-semibold text-foreground truncate">
                            {company.llc_name}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {company.rows.length}{" "}
                            {company.rows.length === 1 ? "person" : "people"} ·{" "}
                            {formatCurrency(company.exposure)} at risk
                          </div>
                        </div>
                      </div>

                      <ul className="divide-y">
                        {company.rows.map(row => (
                          <GapRow
                            key={`${row.worker}::${row.llc_name}`}
                            row={row}
                            checked={row.ids.resolved && selected.has(keyOf(row))}
                            onToggle={() => toggle(row)}
                            busy={busy}
                            onSubmitted={() => submitMutation.mutate({
                              staff_id: row.ids.staff_id,
                              llc_id: row.ids.llc_id,
                              worker: row.worker,
                            })}
                            onApproved={() => approveMutation.mutate({
                              staff_id: row.ids.staff_id,
                              llc_id: row.ids.llc_id,
                              worker: row.worker,
                            })}
                          />
                        ))}
                      </ul>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}

          {/* ── The other job: people we cannot ask the bank about yet ── */}
          {people.length > 0 && (
            <div className="mt-10">
              <h2 className="text-lg font-semibold text-foreground">Need banking details</h2>
              <p className="text-sm text-muted-foreground mb-3">
                {people.length} {people.length === 1 ? "person has" : "people have"} no account on
                file at any company · {formatCurrency(chaseExposure)} at risk. Nothing can be set up
                in the bank portal until they supply an account, so chase them first — one call
                clears every company they are short at.
              </p>

              <div className="space-y-3">
                {people.map(person => (
                  <Card key={person.worker}>
                    <CardContent className="p-4">
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div className="min-w-0">
                          <div className="font-semibold text-foreground">{person.worker}</div>
                          <div className="text-xs text-muted-foreground mt-0.5">
                            {person.days} {person.days === 1 ? "day" : "days"} scheduled across{" "}
                            {person.companies.length}{" "}
                            {person.companies.length === 1 ? "company" : "companies"} ·{" "}
                            {formatCurrency(person.exposure)} at risk
                          </div>
                          <div className="flex items-center gap-4 mt-2 text-sm flex-wrap">
                            {person.contact_email ? (
                              <a
                                className="inline-flex items-center gap-1.5 text-primary hover:underline"
                                href={`mailto:${person.contact_email}`}
                              >
                                <Mail className="w-3.5 h-3.5" />
                                {person.contact_email}
                              </a>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                                <Mail className="w-3.5 h-3.5" />
                                No email on file
                              </span>
                            )}
                            {person.contact_phone ? (
                              <a
                                className="inline-flex items-center gap-1.5 text-primary hover:underline"
                                href={`tel:${person.contact_phone}`}
                              >
                                <Phone className="w-3.5 h-3.5" />
                                {person.contact_phone}
                              </a>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                                <Phone className="w-3.5 h-3.5" />
                                No phone on file
                              </span>
                            )}
                          </div>
                        </div>
                        <Badge className="text-xs border-0 bg-gray-100 text-gray-700">
                          Need banking details
                        </Badge>
                      </div>

                      <ul className="mt-3 pt-3 border-t space-y-1.5">
                        {person.companies.map(c => (
                          <li key={c.llc_name} className="text-sm">
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-foreground truncate">{c.llc_name}</span>
                              <span className="text-muted-foreground whitespace-nowrap">
                                {c.days} {c.days === 1 ? "day" : "days"} ·{" "}
                                {formatCurrency(c.exposure)}
                              </span>
                            </div>
                            {/* Chasing someone for their details is still work
                                somebody was given a task for, so the same label
                                belongs here — otherwise this section is exactly
                                where the double-actioning comes back. */}
                            <TaskLine task={c.task} />
                          </li>
                        ))}
                      </ul>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SummaryTile({ label, value }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
        <div className="text-2xl font-semibold text-foreground mt-1">{value}</div>
      </CardContent>
    </Card>
  );
}

/** 'YYYY-MM-DD' → 'Sep 8', matching the sweep's own short-date style. */
function shortDate(value) {
  if (!value) return null;
  try {
    return format(parseISO(String(value).slice(0, 10)), "MMM d");
  } catch {
    return null;
  }
}

/**
 * The task this row's alert became — a LABEL, never a control.
 *
 * The whole point is that nobody goes hunting in Tasks for an item they are
 * already looking at. Giving it a button here would recreate the second place
 * to do the work that this change exists to remove, so there is deliberately
 * nothing to click.
 *
 * Rendered only while the task is actually outstanding: a cancelled or approved
 * task is history and must not read as work still owed.
 */
function TaskLine({ task }) {
  if (!task?.open || !task.due_date) return null;
  return (
    <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1">
      <ClipboardList className="w-3 h-3 shrink-0" />
      <span>
        Task: due {shortDate(task.due_date)}
        {task.assignee_name ? ` · assigned to ${task.assignee_name}` : ""}
      </span>
    </div>
  );
}

/**
 * One person at one company.
 *
 * The badge distinguishes the two states that matter to whoever is in the bank
 * portal: "pending" means the payee has been submitted and the 3-day clock is
 * running, anything else means nothing has been sent yet. (The sweep can also
 * report a deactivated enrollment, which is the same job as never having had
 * one, so it reads as "Not set up" too.)
 *
 * For a submitted row the status line says when it went in AND when to look
 * again, rather than an open-ended "awaiting approval" — so she can leave it
 * alone until that day without opening the task to find out.
 */
function GapRow({ row, checked, onToggle, busy, onSubmitted, onApproved }) {
  const pending = row.gap === "pending";
  const badgeClass = pending ? "bg-yellow-100 text-yellow-700" : "bg-red-100 text-red-700";
  const badgeLabel = pending ? "Awaiting bank approval" : "Not set up";

  // The recheck date comes from the task's due date whenever there is one — the
  // trigger already settled it, and the screen must not name a different day
  // than her duty list does. recheckDate() falls back to the same rule.
  const submittedOn = row.enrollment?.submitted_on || null;
  const recheck = pending
    ? recheckDate({ submitted_on: submittedOn, setup_by: row.setup_by }, row.task)
    : null;
  const statusLine =
    pending && submittedOn && recheck
      ? `Submitted to the bank ${shortDate(submittedOn)} — re-check ${shortDate(recheck)}`
      : row.note;

  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <div className="pt-1">
        {row.ids.resolved ? (
          <Checkbox
            checked={checked}
            onCheckedChange={onToggle}
            aria-label={`Select ${row.worker}`}
          />
        ) : (
          <span className="inline-block w-4" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-foreground">{row.worker}</span>
          <Badge className={`text-xs border-0 ${badgeClass}`}>{badgeLabel}</Badge>
        </div>
        <div className="text-xs text-muted-foreground mt-0.5">
          {row.days} {row.days === 1 ? "day" : "days"} scheduled ·{" "}
          {formatCurrency(row.exposure)} at risk
        </div>
        <div className="text-sm text-muted-foreground mt-1">{statusLine}</div>
        <TaskLine task={row.task} />
        {!row.ids.resolved && (
          <div className="text-xs text-amber-700 mt-1">
            {row.ids.reason} This one has to be set up by hand.
          </div>
        )}
      </div>

      {row.ids.resolved && (
        <div className="flex items-center gap-2 shrink-0">
          {/* Offered on every row here, including ones already awaiting
              approval: a payee can be re-submitted after the bank bounces it,
              and re-clicking restarts the 3-day clock from today. */}
          <Button variant="outline" size="sm" disabled={busy} onClick={onSubmitted}>
            <Send className="w-3.5 h-3.5 mr-1.5" />
            Submitted to bank
          </Button>
          <Button size="sm" disabled={busy} onClick={onApproved}>
            <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
            Approved
          </Button>
        </div>
      )}
    </li>
  );
}
