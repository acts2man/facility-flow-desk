import React from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatDateWords, isCountedMiss, missKindLabel } from "@/lib/recurringTaskSchedule";

// Misses, read from the view public.recurring_task_missed.
//
// The view is security_invoker over the locked recurring_task_miss table, so a
// non-manager sees no rows whatever the screen does. Nothing here writes: the
// table has no write grant to anon, authenticated or service_role at all — only
// the generator's own SECURITY DEFINER functions write it.
//
// REAL misses are kind 'not_completed'. 'skipped_day' and 'merged_holiday' are
// information and are labelled as such, never added to the count.
const ALL = "__all__";

export default function RecurringMissesPanel({ rows, templates, templateId, onTemplateChange, isLoading, error }) {
  const counted = rows.filter(r => isCountedMiss(r.kind));
  const info = rows.filter(r => !isCountedMiss(r.kind));

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-3">
        <div>
          <CardTitle className="text-base">Misses</CardTitle>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {counted.length} missed, {info.length} information-only, in the last 500 rows.
          </p>
        </div>
        <Select value={templateId || ALL} onValueChange={v => onTemplateChange(v === ALL ? null : v)}>
          <SelectTrigger className="w-[260px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Every template</SelectItem>
            {templates.map(t => <SelectItem key={t.id} value={t.id}>{t.title}</SelectItem>)}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-sm text-red-700">{error}</p>
        ) : isLoading ? (
          <p className="text-sm text-muted-foreground">Loading&hellip;</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing recorded. Misses only exist once the daily job has run.
          </p>
        ) : (
          <div className="space-y-2">
            {rows.map(r => (
              <div
                key={`${r.template_id}-${r.task_date}-${r.kind}`}
                className="flex flex-wrap items-start justify-between gap-2 rounded-md border p-2.5 text-sm"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{formatDateWords(r.task_date)}</span>
                    <Badge variant={isCountedMiss(r.kind) ? "destructive" : "secondary"}>
                      {missKindLabel(r.kind)}
                    </Badge>
                    <span className="text-muted-foreground">{r.template_title}</span>
                  </div>
                  {Array.isArray(r.assignee_names) && r.assignee_names.length > 0 && (
                    <p className="mt-0.5 text-muted-foreground">Held by {r.assignee_names.join(", ")}</p>
                  )}
                  {r.detail && <p className="mt-0.5 text-xs text-muted-foreground">{r.detail}</p>}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
