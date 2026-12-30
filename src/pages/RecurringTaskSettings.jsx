import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/use-toast";
import { listAll } from "@/lib/paginatedFetch";
import { cadenceLabel } from "@/lib/recurringTaskSettings";

// Recurring Tasks settings (/settings/recurring-tasks, Executive group): read every recurring task template, edit its
// instructions and pause or unpause it. Nothing else about a template changes here (cadence, recipients and dates are
// set by migration). ACCESS: the route is refused for roles outside canManageRecurringTasks(); the table's own row
// security (can_manage_recurring_tasks()) refuses everyone else, so a direct API call gets no rows either.
// Instructions are plain text and may hold amounts, so they live only in the database.

function TemplateCard({ t }) {
  const qc = useQueryClient();
  const [text, setText] = useState(t.instructions || "");
  const [saving, setSaving] = useState(false);
  const dirty = text !== (t.instructions || "");

  async function save(patch, okTitle) {
    setSaving(true);
    try {
      const rows = await base44.entities.RecurringTaskTemplate.update(t.id, patch);
      if (Array.isArray(rows) && rows.length === 0) throw new Error("not saved");
      await qc.invalidateQueries({ queryKey: ["recurring-task-templates"] });
      toast({ title: okTitle });
    } catch {
      toast({ title: "Could not save", description: "Nothing was changed. Try again.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-semibold">{t.title}</div>
            <div className="text-sm text-muted-foreground">{cadenceLabel(t)}</div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Badge variant={t.is_paused ? "secondary" : "default"}>{t.is_paused ? "Paused" : "Running"}</Badge>
            <Switch
              checked={!t.is_paused}
              disabled={saving}
              onCheckedChange={(on) => save({ is_paused: !on }, on ? "Task turned on" : "Task paused")}
              aria-label={`Run ${t.title}`}
            />
          </label>
        </div>
        <Textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} aria-label={`Instructions for ${t.title}`} />
        <div className="flex justify-end gap-2">
          {dirty && <Button variant="outline" size="sm" onClick={() => setText(t.instructions || "")}>Undo</Button>}
          <Button size="sm" disabled={!dirty || saving || !text.trim()} onClick={() => save({ instructions: text.trim() }, "Instructions saved")}>
            Save instructions
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function RecurringTaskSettings() {
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["recurring-task-templates"],
    queryFn: () => listAll("RecurringTaskTemplate", "title"),
  });
  return (
    <div className="space-y-4 p-4 md:p-6">
      <PageHeader title="Recurring Tasks" description="Change a recurring task's instructions, or pause and unpause it." />
      <p className="text-sm text-muted-foreground">
        Saved changes apply to copies made from now on. Copies already created keep the text they had.
      </p>
      {isLoading ? <p className="text-sm">Loading...</p> : rows.map((t) => <TemplateCard key={`${t.id}:${t.updated_at}`} t={t} />)}
    </div>
  );
}
