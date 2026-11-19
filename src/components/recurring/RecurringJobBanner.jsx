import React from "react";
import { AlertTriangle, CheckCircle2, PauseCircle } from "lucide-react";
import { jobStateSentence } from "@/lib/recurringTaskSchedule";

// The banner at the top of /recurring-tasks.
//
// It reads the job's REAL state from public.recurring_task_job_state() — it is
// not a hard-coded sentence — so the day the job is turned on this banner says
// so by itself and stops claiming otherwise.
//
// Three states, deliberately distinct:
//   null      the job is not registered at all
//   inactive  registered, OFF (what live looks like today)
//   active    registered, ON
//
// Nothing on this screen can change any of that: `authenticated` has no
// privilege on cron.job, no database function calls cron.alter_job, and
// recurring_task_job_state() only SELECTs. Turning the job on is a statement the
// owner runs by hand, shown below so it can be copied.
export const ENABLE_JOB_SQL =
  "select cron.alter_job((select jobid from cron.job where jobname = 'recurring-tasks-daily'), active := true);";

export default function RecurringJobBanner({ state, isLoading, error }) {
  if (isLoading) {
    return (
      <div className="rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
        Checking the daily job&hellip;
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-medium">The daily job&apos;s state could not be read.</p>
            <p className="mt-0.5">
              Treat it as unknown. Nothing on this screen starts or stops it either way.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const active = Boolean(state?.active);
  const registered = Boolean(state);
  const tone = active
    ? "border-emerald-300 bg-emerald-50 text-emerald-900"
    : "border-slate-300 bg-slate-50 text-slate-800";
  const Icon = active ? CheckCircle2 : registered ? PauseCircle : AlertTriangle;

  return (
    <div className={`rounded-lg border px-4 py-3 text-sm ${tone}`}>
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="min-w-0">
          <p className="font-medium">{jobStateSentence(state)}</p>
          {registered && (
            <p className="mt-1 text-xs opacity-80">
              Job <span className="font-mono">{state.jobname}</span> &middot; schedule{" "}
              <span className="font-mono">{state.schedule}</span> &middot;{" "}
              {state.last_run_at
                ? `last run ${new Date(state.last_run_at).toLocaleString("en-US", {
                    timeZone: "America/Los_Angeles",
                  })} PT (${state.last_status || "unknown"})`
                : "it has never run"}
            </p>
          )}
          {!active && (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer opacity-80">How the job is turned on (not from here)</summary>
              <p className="mt-1 opacity-80">
                An executive runs this once, in the database, when the templates are ready. This screen has no
                button for it.
              </p>
              <pre className="mt-1 overflow-x-auto rounded bg-white/70 p-2 font-mono text-[11px]">
                {ENABLE_JOB_SQL}
              </pre>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
