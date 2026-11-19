import React from "react";
import { CalendarDays, Pencil, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  scheduleSentence,
  pausedLabel,
  formatDateWords,
  recipientReasonLabel,
} from "@/lib/recurringTaskSchedule";

// One template in the list on /recurring-tasks.
//
// Everything shown comes from the database:
//   • the schedule sentence is rendered from the template's own columns
//     (src/lib/recurringTaskSchedule.js describes, it never computes a date);
//   • the next dates come from public.recurring_task_next_dates, i.e. from the
//     generator's own rule functions, so this card cannot drift from the real
//     schedule;
//   • the recipients are who would receive it TODAY, resolved live by
//     public.recurring_task_recipients (role templates change as staff change);
//   • "Last created" is the generator's own stamp (last_created_date), so
//     "never" really means no copy has ever been made.
//
// Only 'not_completed' misses are counted. The information-only kinds
// ('skipped_day', 'merged_holiday') are shown as a separate, unemphasised
// number so the miss count can never be inflated by them.
export default function RecurringTemplateCard({ template, detail, onEdit, onTogglePause, busy }) {
  const recipients = Array.isArray(detail?.recipients) ? detail.recipients : [];
  const nextDates = Array.isArray(detail?.next_dates) ? detail.next_dates : [];
  const misses = Number(detail?.misses_not_completed ?? 0);
  const misses90 = Number(detail?.misses_not_completed_90d ?? 0);
  const missesInfo = Number(detail?.misses_info ?? 0);
  const paused = Boolean(template.is_paused);
  const fallbackOnly =
    recipients.length > 0 && recipients.every(r => r.reason === "fallback (no active recipient)");

  return (
    <Card className={paused ? "border-slate-200" : "border-emerald-300"}>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold">{template.title}</h3>
              <Badge variant={paused ? "secondary" : "default"}>{pausedLabel(template)}</Badge>
              {template.mode === "each" && <Badge variant="outline">Each person finishes their own</Badge>}
              {template.priority !== "normal" && (
                <Badge variant="outline">{template.priority === "high" ? "High priority" : "Low priority"}</Badge>
              )}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{scheduleSentence(template)}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => onEdit(template)} disabled={busy}>
              <Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit
            </Button>
            <Button
              variant={paused ? "default" : "outline"}
              size="sm"
              onClick={() => onTogglePause(template)}
              disabled={busy}
            >
              {paused ? "Turn on" : "Pause"}
            </Button>
          </div>
        </div>

        <p className="whitespace-pre-wrap text-sm">{template.instructions}</p>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <Users className="h-3.5 w-3.5" /> Receives it today
            </p>
            {recipients.length === 0 ? (
              <p className="mt-1 text-sm text-amber-700">
                Nobody. The task would go to the platform owner with a routing warning.
              </p>
            ) : (
              <ul className="mt-1 space-y-0.5 text-sm">
                {recipients.map(r => (
                  <li key={r.user_id} className="flex flex-wrap items-center gap-1.5">
                    <span>{r.full_name}</span>
                    <span className="text-xs text-muted-foreground">({recipientReasonLabel(r.reason)})</span>
                  </li>
                ))}
              </ul>
            )}
            {fallbackOnly && (
              <p className="mt-1 text-xs text-amber-700">Nobody holds this role — this is the fallback.</p>
            )}
            {template.recipient_kind === "role" && (
              <p className="mt-1 text-xs text-muted-foreground">
                By role{template.include_backups ? ", backups included" : ", backups excluded"}.
              </p>
            )}
          </div>

          <div>
            <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <CalendarDays className="h-3.5 w-3.5" /> Next {nextDates.length || 5} dates
            </p>
            {nextDates.length === 0 ? (
              <p className="mt-1 text-sm text-muted-foreground">
                No further dates{template.end_date ? " — it has an end date." : "."}
              </p>
            ) : (
              <ul className="mt-1 space-y-0.5 text-sm">
                {nextDates.map(d => (
                  <li key={d.occurrence_date}>
                    <span className="font-medium">{formatDateWords(d.occurrence_date)}</span>
                    <span className="text-muted-foreground"> &rarr; due {formatDateWords(d.due_date)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-2 text-xs text-muted-foreground">
          <span>
            Last copy created:{" "}
            <span className="font-medium text-foreground">
              {template.last_created_date ? formatDateWords(template.last_created_date) : "never"}
            </span>
          </span>
          <span>
            Misses:{" "}
            <span className={misses > 0 ? "font-medium text-amber-700" : "font-medium text-foreground"}>
              {misses}
            </span>
            {misses > 0 && <> ({misses90} in the last 90 days)</>}
          </span>
          {missesInfo > 0 && <span>{missesInfo} information-only (skipped / merged)</span>}
          {template.task_department && <span>Label: {template.task_department.replace(/_/g, " ")}</span>}
        </div>
      </CardContent>
    </Card>
  );
}
