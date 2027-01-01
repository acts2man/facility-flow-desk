import React, { useEffect, useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import {
  Wallet, Play, CheckCircle2, Clock, SkipForward, AlertTriangle, History,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Accordion, AccordionContent, AccordionItem, AccordionTrigger,
} from "@/components/ui/accordion";
import { useToast } from "@/components/ui/use-toast";
import { useAuth } from "@/lib/AuthContext";
import { todayLA } from "@/lib/dateLA";
import { getBillingFlagSoftClass } from "@/lib/billingFlags";

import { usePersonLabel } from "@/hooks/usePersonLabel";
// resident.income_setup_status labels. Covers both the values the existing
// income-setup editor writes and the extra values sync_resident_billing_flags()
// keys its derived Income Status flag off; anything unrecognised is humanized.
const STATUS_LABELS = {
  not_started: "Not started",
  packet_in_progress: "Packet in progress",
  payee_service_needed: "Payee service needed",
  needs_ssi_application: "Needs SSI application",
  ssi_applied: "SSI applied",
  ssi_approved: "SSI approved",
  submitted_to_payee: "Submitted to payee",
  approved: "Approved",
  established: "Established",
  declined_temp: "Declined (temporary)",
  no_income: "No income",
  na: "Not applicable",
};

// resident.income_payee_service options.
const PAYEE_SERVICE_OPTIONS = [
  { value: "ceps", label: "CEPS" },
  { value: "other_payee", label: "Other payee service" },
  { value: "self", label: "Self" },
  { value: "family_rp", label: "Family / responsible party" },
  { value: "none", label: "None" },
];

const OWNER_ROLE_LABELS = {
  rsc: "RSC",
  resident: "Resident",
  accountant: "Accountant",
  ceps: "CEPS",
  ssa: "SSA",
};

const STEP_STATUS_BADGE = {
  pending: { label: "Pending", cls: "bg-slate-50 text-slate-600 border-slate-200" },
  in_progress: { label: "In progress", cls: "bg-blue-50 text-blue-700 border-blue-200" },
  complete: { label: "Complete", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  skipped: { label: "Skipped", cls: "bg-slate-50 text-slate-500 border-slate-200" },
  blocked: { label: "Blocked", cls: "bg-red-50 text-red-700 border-red-200" },
};

const PATHWAY_STATUS_BADGE = {
  in_progress: { label: "In progress", cls: "bg-blue-50 text-blue-700 border-blue-200" },
  complete: { label: "Complete", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  abandoned: { label: "Abandoned", cls: "bg-slate-50 text-slate-500 border-slate-200" },
  on_hold: { label: "On hold", cls: "bg-amber-50 text-amber-700 border-amber-200" },
};

function humanize(value) {
  if (!value) return null;
  return STATUS_LABELS[value]
    || String(value).replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

function fmtDate(value) {
  if (!value) return "—";
  try { return format(parseISO(String(value).slice(0, 10)), "MMM d, yyyy"); } catch { return String(value); }
}

function fmtDateTime(value) {
  if (!value) return "—";
  try {
    const normalized = String(value).endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(String(value))
      ? String(value)
      : `${value}Z`;
    return new Date(normalized).toLocaleString("en-US", {
      timeZone: "America/Los_Angeles",
      month: "short", day: "numeric", year: "numeric",
      hour: "numeric", minute: "2-digit",
    });
  } catch { return String(value); }
}

/**
 * Add `days` calendar days to a 'YYYY-MM-DD' string, returning the same shape.
 *
 * Pure calendar arithmetic on an already-Pacific date (callers pass todayLA()),
 * done in UTC slots so no local-timezone offset can shift the result, and
 * formatted by hand — reading the day back off `toISOString()` is exactly the
 * pattern the timezone rule in CLAUDE.md bans.
 */
function addDays(isoDate, days) {
  if (!isoDate || days == null) return null;
  const [y, m, d] = String(isoDate).slice(0, 10).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + Number(days));
  const pad = (n) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

function StepRow({ step, onComplete, onSkip, busy }) {
  const who = usePersonLabel();
  const [notes, setNotes] = useState("");
  const badge = STEP_STATUS_BADGE[step.status] || STEP_STATUS_BADGE.pending;
  const today = todayLA();
  const overdue = !!step.due_date
    && step.status !== "complete"
    && step.status !== "skipped"
    && String(step.due_date).slice(0, 10) < today;

  return (
    <div className="flex gap-3 py-3 border-b last:border-0">
      <div className="shrink-0 w-7 h-7 rounded-full bg-muted flex items-center justify-center text-xs font-semibold">
        {step.step_number}
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium">{step.name}</span>
            {step.owner_role && (
              <Badge variant="outline" className="text-[10px] uppercase tracking-wide">
                {OWNER_ROLE_LABELS[step.owner_role] || step.owner_role}
              </Badge>
            )}
          </div>
          <Badge variant="outline" className={`text-xs ${badge.cls}`}>{badge.label}</Badge>
        </div>

        {step.instructions && (
          <p className="text-xs text-muted-foreground whitespace-pre-wrap">{step.instructions}</p>
        )}

        {/* A wait step is somebody else's clock — the due date IS the content. */}
        {step.is_wait_step && step.status !== "complete" && step.status !== "skipped" && (
          <p className={`text-xs font-medium flex items-center gap-1.5 ${overdue ? "text-red-600" : "text-muted-foreground"}`}>
            {overdue ? <AlertTriangle className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
            {step.due_date
              ? `Expected back by ${fmtDate(step.due_date)}${overdue ? " — overdue" : ""}`
              : "Waiting — no expected date set"}
          </p>
        )}
        {!step.is_wait_step && overdue && (
          <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" />Due {fmtDate(step.due_date)} — overdue
          </p>
        )}

        {step.status === "complete" && (
          <p className="text-xs text-emerald-700 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5" />
            Completed {fmtDateTime(step.completed_at)}
            {step.completed_by ? ` by ${who(step.completed_by)}` : ""}
          </p>
        )}

        {step.notes && step.status !== "in_progress" && (
          <p className="text-xs text-muted-foreground italic break-words">"{step.notes}"</p>
        )}

        {step.status === "in_progress" && (
          <div className="space-y-2 pt-1">
            <Textarea
              rows={2}
              className="text-xs"
              placeholder="Notes (optional)"
              value={notes}
              onChange={e => setNotes(e.target.value)}
            />
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => onComplete(step, notes)}>
                <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />Mark Complete
              </Button>
              {/* Skip exists for steps that turn out not to apply — e.g. the SSI
                  appeal step when the claim was approved outright. */}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => onSkip(step)}>
                <SkipForward className="w-3.5 h-3.5 mr-1.5" />Skip
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Income Establishment tab.
 *
 * Summary of the resident's income-setup columns plus the pathway workflow.
 * Every lifecycle write goes through the Postgres functions
 * start_income_pathway() / complete_income_step(), which own step advancement,
 * pathway completion, and the derived billing-flag refresh. Nothing in here
 * recomputes that.
 */
export default function IncomeTab({ residentId, resident }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualUser } = useAuth();
  const actor = actualUser?.email || actualUser?.full_name || null;

  const [savingSummary, setSavingSummary] = useState(false);
  const [summary, setSummary] = useState({
    income_payee_service: resident?.income_payee_service || "",
    income_established_date: resident?.income_established_date || "",
    income_followup_date: (resident?.income_followup_date || "").toString().slice(0, 10),
  });

  // These fields are edited in place rather than in a modal, so the form has no
  // "open" moment to seed itself from. Re-seed whenever the underlying resident
  // record changes (another surface saved, or the query refetched) — otherwise
  // the inputs would keep showing the values from first mount and write them
  // back on the next save.
  const residentPayee = resident?.income_payee_service;
  const residentEstablished = resident?.income_established_date;
  const residentFollowup = resident?.income_followup_date;
  useEffect(() => {
    setSummary({
      income_payee_service: residentPayee || "",
      income_established_date: residentEstablished || "",
      income_followup_date: (residentFollowup || "").toString().slice(0, 10),
    });
  }, [residentPayee, residentEstablished, residentFollowup]);

  const { data: pathways = [] } = useQuery({
    queryKey: ["income-pathways"],
    queryFn: () => base44.entities.IncomePathway.list("sort_order"),
    staleTime: 300000,
  });

  const { data: residentPathways = [] } = useQuery({
    queryKey: ["resident-income-pathways", residentId],
    queryFn: () => base44.entities.ResidentIncomePathway.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });

  const instanceIds = useMemo(() => residentPathways.map(p => p.id), [residentPathways]);

  const { data: steps = [] } = useQuery({
    queryKey: ["resident-income-steps", residentId, instanceIds.join(",")],
    queryFn: () => base44.entities.ResidentIncomeStep.filter(
      { resident_income_pathway_id: { $in: instanceIds } },
      "step_number",
    ),
    enabled: instanceIds.length > 0,
  });

  // The resident's derived Income Status chip — the server's own read of
  // income_setup_status. Using its color keeps the badge here and the chip in
  // BILLING FLAGS from ever disagreeing.
  const { data: billingFlags = [] } = useQuery({
    queryKey: ["resident-billing-flags", residentId],
    queryFn: () => base44.entities.ResidentBillingFlag.filter({ resident_id: residentId }),
    enabled: !!residentId,
  });
  const { data: flagCatalog = [] } = useQuery({
    queryKey: ["billing-flags"],
    queryFn: () => base44.entities.BillingFlag.list("sort_order"),
    staleTime: 300000,
  });
  const incomeStatusColor = useMemo(() => {
    const byId = Object.fromEntries(flagCatalog.map(f => [f.id, f]));
    const chip = billingFlags
      .map(rf => byId[rf.billing_flag_id])
      .find(f => f?.group_key === "income_status");
    return chip?.color || null;
  }, [billingFlags, flagCatalog]);

  const pathwayById = useMemo(
    () => Object.fromEntries(pathways.map(p => [p.id, p])),
    [pathways],
  );
  const stepsByInstance = useMemo(() => {
    const out = {};
    for (const s of steps) {
      (out[s.resident_income_pathway_id] ||= []).push(s);
    }
    for (const list of Object.values(out)) list.sort((a, b) => a.step_number - b.step_number);
    return out;
  }, [steps]);

  const byStartedDesc = (a, b) =>
    new Date(b.started_at || b.created_at || 0) - new Date(a.started_at || a.created_at || 0);
  const active = residentPathways.filter(p => p.status === "in_progress").sort(byStartedDesc);
  const past = residentPathways.filter(p => p.status !== "in_progress").sort(byStartedDesc);
  const activePathwayIds = new Set(active.map(p => p.pathway_id));
  const startable = pathways.filter(p => p.is_active !== false && !activePathwayIds.has(p.id));

  const refetchAll = () => {
    qc.invalidateQueries({ queryKey: ["resident-income-pathways", residentId] });
    qc.invalidateQueries({ queryKey: ["resident-income-steps", residentId] });
    qc.invalidateQueries({ queryKey: ["resident-billing-flags", residentId] });
    qc.invalidateQueries({ queryKey: ["residents"] });
  };

  const startMutation = useMutation({
    mutationFn: async (pathwayKey) => {
      const { error } = await supabase.rpc("start_income_pathway", {
        p_resident_id: residentId,
        p_pathway_key: pathwayKey,
        p_started_by: actor,
      });
      if (error) throw error;
    },
    onSuccess: () => { refetchAll(); toast({ title: "Pathway started" }); },
    onError: (err) => toast({ title: "Could not start pathway", description: err.message, variant: "destructive" }),
  });

  const completeMutation = useMutation({
    mutationFn: async ({ step, notes }) => {
      const { error } = await supabase.rpc("complete_income_step", {
        p_step_id: step.id,
        p_completed_by: actor,
        p_notes: notes?.trim() || null,
      });
      if (error) throw error;
    },
    onSuccess: () => { refetchAll(); toast({ title: "Step completed" }); },
    onError: (err) => toast({ title: "Could not complete step", description: err.message, variant: "destructive" }),
  });

  // Skip is a plain status write — complete_income_step() is deliberately not
  // used, because a skipped step is not a completed one. It does not cascade,
  // so we hand the baton to the next pending step ourselves; without that the
  // stepper would stall with nothing marked in_progress.
  const skipMutation = useMutation({
    mutationFn: async (step) => {
      await base44.entities.ResidentIncomeStep.update(step.id, { status: "skipped" });
      const siblings = stepsByInstance[step.resident_income_pathway_id] || [];
      const stillActive = siblings.some(s => s.id !== step.id && s.status === "in_progress");
      if (!stillActive) {
        const next = siblings
          .filter(s => s.id !== step.id && s.status === "pending")
          .sort((a, b) => a.step_number - b.step_number)[0];
        if (next) {
          await base44.entities.ResidentIncomeStep.update(next.id, {
            status: "in_progress",
            due_date: next.expected_days != null ? addDays(todayLA(), next.expected_days) : next.due_date,
          });
        }
      }
      const { error } = await supabase.rpc("sync_resident_billing_flags", { p_resident_id: residentId });
      if (error) throw error;
    },
    onSuccess: () => { refetchAll(); toast({ title: "Step skipped" }); },
    onError: (err) => toast({ title: "Could not skip step", description: err.message, variant: "destructive" }),
  });

  const handleSaveSummary = async () => {
    setSavingSummary(true);
    try {
      await base44.entities.Resident.update(residentId, {
        income_payee_service: summary.income_payee_service || null,
        income_established_date: summary.income_established_date || null,
        income_followup_date: summary.income_followup_date || null,
      });
      const { error } = await supabase.rpc("sync_resident_billing_flags", { p_resident_id: residentId });
      if (error) throw error;
      qc.invalidateQueries({ queryKey: ["residents"] });
      qc.invalidateQueries({ queryKey: ["resident-billing-flags", residentId] });
      toast({ title: "Income details saved" });
    } catch (err) {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    } finally {
      setSavingSummary(false);
    }
  };

  // Keep a stored value that predates the option list selectable rather than
  // blanking the control (which would silently clear it on the next save).
  const payeeOptions = useMemo(() => {
    const current = resident?.income_payee_service;
    if (!current || PAYEE_SERVICE_OPTIONS.some(o => o.value === current)) return PAYEE_SERVICE_OPTIONS;
    return [...PAYEE_SERVICE_OPTIONS, { value: current, label: humanize(current) }];
  }, [resident?.income_payee_service]);

  const renderInstance = (instance) => {
    const pathway = pathwayById[instance.pathway_id];
    const instanceSteps = stepsByInstance[instance.id] || [];
    const badge = PATHWAY_STATUS_BADGE[instance.status] || PATHWAY_STATUS_BADGE.in_progress;
    const done = instanceSteps.filter(s => s.status === "complete" || s.status === "skipped").length;
    return (
      <Card key={instance.id}>
        <CardHeader className="pb-2">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <CardTitle className="text-base">{pathway?.name || "Income pathway"}</CardTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                Started {fmtDate(instance.started_at)}
                {instance.started_by ? ` by ${instance.started_by}` : ""}
                {instanceSteps.length > 0 ? ` · ${done} of ${instanceSteps.length} steps done` : ""}
              </p>
            </div>
            <Badge variant="outline" className={`text-xs ${badge.cls}`}>{badge.label}</Badge>
          </div>
        </CardHeader>
        <CardContent>
          {instanceSteps.length === 0 ? (
            <p className="text-sm text-muted-foreground">This pathway has no steps.</p>
          ) : (
            instanceSteps.map(step => (
              <StepRow
                key={step.id}
                step={step}
                busy={completeMutation.isPending || skipMutation.isPending}
                onComplete={(s, notes) => completeMutation.mutate({ step: s, notes })}
                onSkip={(s) => skipMutation.mutate(s)}
              />
            ))
          )}
          {instance.notes && (
            <p className="text-xs text-muted-foreground italic mt-3">"{instance.notes}"</p>
          )}
        </CardContent>
      </Card>
    );
  };

  const statusLabel = humanize(resident?.income_setup_status) || "Not started";

  return (
    <div className="space-y-4">
      {/* Summary */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4 text-blue-600" />
            <CardTitle className="text-base">Income Establishment</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <p className="text-xs text-muted-foreground mb-1">Income Status</p>
            <Badge variant="outline" className={`text-xs ${getBillingFlagSoftClass(incomeStatusColor)}`}>
              {statusLabel}
            </Badge>
            <p className="text-xs text-muted-foreground mt-1.5">Status is driven by the pathway below.</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <Label>Payee Service</Label>
              <Select
                value={summary.income_payee_service}
                onValueChange={v => setSummary(s => ({ ...s, income_payee_service: v }))}
              >
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select service..." /></SelectTrigger>
                <SelectContent>
                  {payeeOptions.map(o => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Established Date</Label>
              <Input
                type="date"
                className="mt-1"
                value={summary.income_established_date}
                onChange={e => setSummary(s => ({ ...s, income_established_date: e.target.value }))}
              />
            </div>
            <div>
              <Label>Follow-Up Date</Label>
              <Input
                type="date"
                className="mt-1"
                value={summary.income_followup_date}
                onChange={e => setSummary(s => ({ ...s, income_followup_date: e.target.value }))}
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button size="sm" onClick={handleSaveSummary} disabled={savingSummary}>
              {savingSummary ? "Saving..." : "Save"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Active pathways — most recently started first */}
      {active.map(renderInstance)}

      {/* Pathway picker. Full card grid when nothing has been started yet;
          a compact row afterwards, since several pathways may run at once. */}
      {startable.length > 0 && (
        residentPathways.length === 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {startable.map(p => (
              <Card key={p.id}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">{p.name}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {p.description && <p className="text-sm text-muted-foreground">{p.description}</p>}
                  <Button size="sm" disabled={startMutation.isPending} onClick={() => startMutation.mutate(p.key)}>
                    <Play className="w-3.5 h-3.5 mr-1.5" />Start
                  </Button>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Start another pathway</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {startable.map(p => (
                <Button
                  key={p.id}
                  size="sm"
                  variant="outline"
                  title={p.description || undefined}
                  disabled={startMutation.isPending}
                  onClick={() => startMutation.mutate(p.key)}
                >
                  <Play className="w-3.5 h-3.5 mr-1.5" />{p.name}
                </Button>
              ))}
            </CardContent>
          </Card>
        )
      )}

      {/* Finished / abandoned / on-hold pathways */}
      {past.length > 0 && (
        <Accordion type="single" collapsible>
          <AccordionItem value="history">
            <AccordionTrigger className="text-sm">
              <span className="flex items-center gap-2">
                <History className="w-4 h-4" />History ({past.length})
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <div className="space-y-3 pt-1">{past.map(renderInstance)}</div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
    </div>
  );
}
