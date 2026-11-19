import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { roleDisplayName } from "@/lib/permissions";
import {
  CADENCES, DUE_RULES, MODES, NON_WORK_DAY_RULES, PRIORITIES, RULE_CHOICE_CADENCES,
  TASK_DEPARTMENTS, TASK_DEPARTMENT_NOTE, WEEKDAYS,
  anchorChangeWarning, blankDraft, draftFromTemplate, needsAnchorWarning,
  scheduleSentence, templateRowForSave, validateTemplateDraft,
} from "@/lib/recurringTaskSchedule";

// New / Edit a recurring task template.
//
// The form refuses a draft the database would refuse, with a sentence instead
// of a constraint name (validateTemplateDraft mirrors the table's CHECKs). The
// database is still the gate — every rule is enforced there too.
//
// Renaming is allowed (owner decision 2026-11-19). The title is copied into
// each task and into miss rows as they are created, so old history keeps the
// old name; the form says so rather than silently rewriting history.
//
// Changing an every-other-week start date WARNS and does not block (owner
// decision 2026-11-19): every date is counted in 14-day steps from it.
//
// A NEW template is always created paused (createTemplate forces is_paused),
// whatever this form shows.
const NO_REVIEWER = "__none__";
const NO_DEPARTMENT = "__no_department__";

export default function RecurringTemplateDialog({
  open, onOpenChange, template, people, roles, today, onSave, saving, saveError,
}) {
  const isNew = !template;
  const [draft, setDraft] = useState(() => (template ? draftFromTemplate(template) : blankDraft(today)));
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(template ? draftFromTemplate(template) : blankDraft(today));
    setShowErrors(false);
  }, [open, template, today]);

  const set = (patch) => setDraft(d => ({ ...d, ...patch }));
  const errors = useMemo(() => validateTemplateDraft(draft), [draft]);
  const before = useMemo(() => (template ? draftFromTemplate(template) : {}), [template]);
  const anchorWarning = useMemo(
    () => (needsAnchorWarning(before, draft) ? anchorChangeWarning(before.anchor_date, draft.anchor_date) : null),
    [before, draft],
  );
  const renamed = !isNew && String(before.title || "") !== String(draft.title || "").trim();
  const showRuleChoice = RULE_CHOICE_CADENCES.has(draft.cadence);

  function submit() {
    if (errors.length) {
      setShowErrors(true);
      return;
    }
    onSave(templateRowForSave(draft));
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isNew ? "New recurring task" : "Edit recurring task"}</DialogTitle>
          <DialogDescription>
            {isNew
              ? "It is created paused. Nothing is created from it until it is turned on and the daily job is on."
              : "Changes apply to copies created from now on. Copies that already exist are not changed."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="rt-title">Title</Label>
            <Input
              id="rt-title"
              value={draft.title}
              maxLength={200}
              onChange={e => set({ title: e.target.value })}
            />
            {renamed && (
              <p className="text-xs text-muted-foreground">
                Renaming is fine. Tasks and misses already recorded keep the old name, because the title is
                copied onto each one when it is created.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="rt-instructions">What has to be done</Label>
            <Textarea
              id="rt-instructions"
              rows={3}
              value={draft.instructions}
              maxLength={4000}
              onChange={e => set({ instructions: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              This becomes the task&apos;s &ldquo;Done when&rdquo;.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Goes to</Label>
              <Select
                value={draft.recipient_kind}
                onValueChange={v =>
                  set({
                    recipient_kind: v,
                    recipient_user_id: v === "person" ? draft.recipient_user_id : null,
                    recipient_role: v === "role" ? draft.recipient_role : null,
                  })
                }
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="person">One named person</SelectItem>
                  <SelectItem value="role">Everyone in a role</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {draft.recipient_kind === "person" ? (
              <div className="space-y-1.5">
                <Label>Person</Label>
                <Select
                  value={draft.recipient_user_id || ""}
                  onValueChange={v => set({ recipient_user_id: v })}
                >
                  <SelectTrigger><SelectValue placeholder="Choose a person" /></SelectTrigger>
                  <SelectContent>
                    {people.map(p => (
                      <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label>Role</Label>
                <Select value={draft.recipient_role || ""} onValueChange={v => set({ recipient_role: v })}>
                  <SelectTrigger><SelectValue placeholder="Choose a role" /></SelectTrigger>
                  <SelectContent>
                    {roles.map(r => (
                      <SelectItem key={r} value={r}>{roleDisplayName(r)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {draft.recipient_kind === "role" && (
            <div className="flex items-start justify-between gap-4 rounded-md border p-3">
              <div>
                <Label htmlFor="rt-backups">Include backups</Label>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  People who hold the role as an additional role, not as their main one, get a copy too.
                </p>
              </div>
              <Switch
                id="rt-backups"
                checked={draft.include_backups !== false}
                onCheckedChange={v => set({ include_backups: v })}
              />
            </div>
          )}

          <div className="space-y-1.5">
            <Label>When more than one person receives it</Label>
            <Select value={draft.mode} onValueChange={v => set({ mode: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {MODES.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Schedule</Label>
              <Select
                value={draft.cadence}
                onValueChange={v =>
                  set({
                    cadence: v,
                    weekday: v === "weekly" || v === "every_other_week" ? draft.weekday : null,
                    month_day: v === "monthly_day" ? draft.month_day : null,
                    anchor_date: v === "every_other_week" ? draft.anchor_date : null,
                    due_rule: v === "work_day" && draft.due_rule === "end_of_week" ? "work_days" : draft.due_rule,
                  })
                }
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CADENCES.map(c => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            {(draft.cadence === "weekly" || draft.cadence === "every_other_week") && (
              <div className="space-y-1.5">
                <Label>Weekday</Label>
                <Select
                  value={draft.weekday ? String(draft.weekday) : ""}
                  onValueChange={v => set({ weekday: Number(v) })}
                >
                  <SelectTrigger><SelectValue placeholder="Choose a weekday" /></SelectTrigger>
                  <SelectContent>
                    {WEEKDAYS.map(d => <SelectItem key={d.value} value={String(d.value)}>{d.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            {draft.cadence === "monthly_day" && (
              <div className="space-y-1.5">
                <Label htmlFor="rt-monthday">Day of the month</Label>
                <Input
                  id="rt-monthday"
                  type="number"
                  min={1}
                  max={31}
                  value={draft.month_day ?? ""}
                  onChange={e => set({ month_day: e.target.value === "" ? null : Number(e.target.value) })}
                />
                <p className="text-xs text-muted-foreground">31 is capped at the month&apos;s last day.</p>
              </div>
            )}

            {draft.cadence === "every_other_week" && (
              <div className="space-y-1.5">
                <Label htmlFor="rt-anchor">First date of the series</Label>
                <Input
                  id="rt-anchor"
                  type="date"
                  value={draft.anchor_date || ""}
                  onChange={e => set({ anchor_date: e.target.value || null })}
                />
                <p className="text-xs text-muted-foreground">
                  Every later date is 14 days from this one. It has to fall on the weekday above.
                </p>
              </div>
            )}
          </div>

          {anchorWarning && (
            <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{anchorWarning}</p>
            </div>
          )}

          {showRuleChoice && (
            <div className="space-y-1.5">
              <Label>If that day is not a work day</Label>
              <Select
                value={draft.non_work_day_rule}
                onValueChange={v => set({ non_work_day_rule: v })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {NON_WORK_DAY_RULES.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Work days are Monday to Friday, minus the holidays list.
              </p>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="rt-early">Created early (work days before the date)</Label>
              <Input
                id="rt-early"
                type="number"
                min={0}
                max={10}
                value={draft.create_work_days_before ?? 0}
                onChange={e => set({ create_work_days_before: e.target.value === "" ? 0 : Number(e.target.value) })}
              />
              <p className="text-xs text-muted-foreground">0 means it is created on the day itself.</p>
            </div>

            <div className="space-y-1.5">
              <Label>Due</Label>
              <Select
                value={draft.due_rule}
                onValueChange={v => set({ due_rule: v, due_work_days: v === "end_of_week" ? 0 : draft.due_work_days })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {DUE_RULES.map(r => (
                    <SelectItem key={r.value} value={r.value} disabled={r.value === "end_of_week" && draft.cadence === "work_day"}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {draft.due_rule === "work_days" && (
            <div className="space-y-1.5">
              <Label htmlFor="rt-duedays">Work days until it is due</Label>
              <Input
                id="rt-duedays"
                type="number"
                min={0}
                max={30}
                value={draft.due_work_days ?? 0}
                onChange={e => set({ due_work_days: e.target.value === "" ? 0 : Number(e.target.value) })}
              />
              <p className="text-xs text-muted-foreground">0 means due the same day it is created.</p>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="rt-start">Start date</Label>
              <Input
                id="rt-start"
                type="date"
                value={draft.start_date || ""}
                onChange={e => set({ start_date: e.target.value || null })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rt-end">End date (optional)</Label>
              <Input
                id="rt-end"
                type="date"
                value={draft.end_date || ""}
                onChange={e => set({ end_date: e.target.value || null })}
              />
              <p className="text-xs text-muted-foreground">
                A template is never deleted. Give it an end date to stop it for good.
              </p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Priority</Label>
              <Select value={draft.priority} onValueChange={v => set({ priority: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PRIORITIES.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Reviewer (optional)</Label>
              <Select
                value={draft.reviewer_id || NO_REVIEWER}
                onValueChange={v => set({ reviewer_id: v === NO_REVIEWER ? null : v })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_REVIEWER}>No reviewer: Mark done closes it</SelectItem>
                  {people.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Department label (optional)</Label>
            <Select
              value={draft.task_department || NO_DEPARTMENT}
              onValueChange={v => set({ task_department: v === NO_DEPARTMENT ? "" : v })}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {TASK_DEPARTMENTS.map(d => (
                  <SelectItem key={d.value || NO_DEPARTMENT} value={d.value || NO_DEPARTMENT}>{d.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{TASK_DEPARTMENT_NOTE}</p>
          </div>

          <div className="rounded-md border bg-muted/40 p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">In words</p>
            <p className="mt-1 text-sm">{scheduleSentence(draft)}</p>
          </div>

          {showErrors && errors.length > 0 && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">
              <p className="font-medium">This can&apos;t be saved yet:</p>
              <ul className="mt-1 list-inside list-disc space-y-0.5">
                {errors.map(e => <li key={e}>{e}</li>)}
              </ul>
            </div>
          )}

          {saveError && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">{saveError}</div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>
            {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
            {isNew ? "Create (paused)" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
