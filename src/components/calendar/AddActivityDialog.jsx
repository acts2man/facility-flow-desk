// Add or change one activity (calendar_entry_save). The homes come from the CRM (calendar_people: the person's own homes),
// the residents from the CRM (calendar_home_residents: who lives in that home today). Leadership may put an activity on one or
// more overseers' calendars and, if they choose, in their task queue. Every rule is checked again by the database.
import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  ENTRY_KINDS, validateEntry, entrySaveArgs, suggestedTitle, homeText, minutesOf, findConflicts, conflictHeading, itemTimeLabel,
} from "@/lib/overseerCalendar";
import { calendarHomeResidents, calendarEntrySave, calendarRead } from "@/lib/calendarApi";

const selectCls = "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring";

function plusHour(hhmm) {
  const m = minutesOf(hhmm);
  if (m == null) return "10:00";
  const n = Math.min(m + 60, 23 * 60 + 59);
  return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
}

/**
 * @param initial   form values ({ kind, title, facilityId, residentId, date, start, end, notes })
 * @param entryId   set when changing a saved activity
 * @param people    calendar_people().people
 * @param me        my user id
 * @param isLeadership
 * @param defaultPeople  user ids pre-ticked for leadership (the overseer being looked at)
 * @param onSaved   ({ result, form, peopleIds }) => void
 */
export default function AddActivityDialog({ open, onOpenChange, initial, entryId = null, people = [], me, isLeadership, defaultPeople = [], onSaved }) {
  const [form, setForm] = useState(initial);
  const [titleTouched, setTitleTouched] = useState(!!entryId);
  const [who, setWho] = useState(defaultPeople);
  const [addTasks, setAddTasks] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [conflicts, setConflicts] = useState(null); // double-booking warning (owner 2026-12-22): shown, never blocking

  useEffect(() => {
    if (open) {
      setForm(initial); setTitleTouched(!!entryId); setWho(defaultPeople); setAddTasks(false); setError(null); setSaving(false); setConflicts(null);
    }
  }, [open]);

  const overseers = useMemo(() => people.filter((p) => p.role === "home_overseer" && p.user_id !== me), [people, me]);
  const forOthers = isLeadership && !entryId;
  // Homes offered: the homes of whoever the activity is for (leadership: the ticked overseers; an overseer: her own).
  const homes = useMemo(() => {
    const owners = forOthers ? people.filter((p) => who.includes(p.user_id)) : people.filter((p) => p.user_id === me);
    const seen = new Map();
    for (const p of owners) for (const h of p.homes || []) if (!seen.has(h.facility_id)) seen.set(h.facility_id, h);
    if (form?.facilityId && !seen.has(form.facilityId) && initial?.home) seen.set(form.facilityId, initial.home);
    return [...seen.values()].sort((a, b) => Number(a.home_number || 999) - Number(b.home_number || 999));
  }, [people, who, me, forOthers, form?.facilityId, initial]);

  const residentsQ = useQuery({
    queryKey: ["calendar-home-residents", form?.facilityId],
    queryFn: () => calendarHomeResidents(form.facilityId),
    enabled: !!open && !!form?.facilityId,
    staleTime: 60_000,
  });
  const residents = residentsQ.data?.residents || [];
  const residentName = residents.find((r) => r.id === form?.residentId)?.name || "";

  if (!form) return null;
  const set = (patch) => setForm((f) => {
    const next = { ...f, ...patch };
    if (!titleTouched && ("kind" in patch || "residentId" in patch)) {
      const rn = residents.find((r) => r.id === next.residentId)?.name;
      next.title = suggestedTitle(next.kind, rn);
    }
    return next;
  });

  const nameOf = (uid) => people.find((p) => p.user_id === uid)?.name || "";
  const peopleIds = forOthers ? who : [me];

  const save = async ({ overlapOk = false } = {}) => {
    const problem = validateEntry(form) || (forOthers && who.length === 0 ? "Pick at least one overseer." : null);
    if (problem) { setError(problem); return; }
    setSaving(true); setError(null);
    if (!overlapOk) {
      // Is anyone already busy then? A failed read never stops the save (the warning is a courtesy, not a rule).
      let found = [];
      try {
        const read = await calendarRead(form.date, form.date, peopleIds);
        found = findConflicts(read?.items, { date: form.date, start: form.start, end: form.end, peopleIds, entryId });
      } catch { found = []; }
      if (found.length) { setConflicts(found); setSaving(false); return; }
    }
    setConflicts(null);
    try {
      const args = entrySaveArgs(form, { id: entryId, people: forOthers ? who : null, addTasks: forOthers && addTasks });
      const result = await calendarEntrySave(args);
      onSaved?.({ result, form: { ...form }, peopleIds, residentName });
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{entryId ? "Change activity" : "Add activity"}</DialogTitle>
          <DialogDescription>
            Walkthroughs, duties, tasks and appointments are added by the CRM on their own. Add the rest of the day here.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {forOthers && (
            <div>
              <Label>For</Label>
              {overseers.length > 1 && (
                <label className="flex items-center gap-2 text-sm mt-1 font-medium">
                  <Checkbox checked={overseers.every((p) => who.includes(p.user_id))}
                    onCheckedChange={(v) => setWho(v ? overseers.map((p) => p.user_id) : [])} />
                  Select all
                </label>
              )}
              <div className="mt-1 grid grid-cols-2 gap-1.5">
                {overseers.map((p) => (
                  <label key={p.user_id} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={who.includes(p.user_id)}
                      onCheckedChange={(v) => setWho((w) => (v ? [...new Set([...w, p.user_id])] : w.filter((x) => x !== p.user_id)))} />
                    {p.name}
                  </label>
                ))}
              </div>
              <label className="flex items-center gap-2 text-sm mt-2">
                <Checkbox checked={addTasks} onCheckedChange={(v) => setAddTasks(!!v)} />
                Also add it to their task queue
              </label>
            </div>
          )}
          <div>
            <Label htmlFor="cal-kind">What is it?</Label>
            <select id="cal-kind" className={selectCls} value={form.kind} onChange={(e) => set({ kind: e.target.value })}>
              {ENTRY_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </select>
            {form.kind === "resident_visit" && (
              <p className="text-xs text-muted-foreground mt-1">
                A doctor appointment or ride belongs on the resident&apos;s Appointments tab; it then shows here by itself.
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor="cal-home">Home</Label>
              <select id="cal-home" className={selectCls} value={form.facilityId || ""}
                onChange={(e) => set({ facilityId: e.target.value, residentId: "" })}>
                <option value="">No home</option>
                {homes.map((h) => <option key={h.facility_id} value={h.facility_id}>{homeText(h)}</option>)}
              </select>
            </div>
            <div>
              <Label htmlFor="cal-res">Resident</Label>
              <select id="cal-res" className={selectCls} value={form.residentId || ""} disabled={!form.facilityId || residentsQ.isLoading}
                onChange={(e) => set({ residentId: e.target.value })}>
                <option value="">{residentsQ.isLoading ? "Loading..." : "No resident"}</option>
                {residents.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </div>
          </div>
          <div>
            <Label htmlFor="cal-title">Title</Label>
            <Input id="cal-title" value={form.title} maxLength={200}
              onChange={(e) => { setTitleTouched(true); setForm((f) => ({ ...f, title: e.target.value })); }} />
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <Label htmlFor="cal-date">Date</Label>
              <Input id="cal-date" type="date" value={form.date} onChange={(e) => set({ date: e.target.value })} />
            </div>
            <div>
              <Label htmlFor="cal-start">Start</Label>
              <Input id="cal-start" type="time" value={form.start}
                onChange={(e) => {
                  const start = e.target.value;
                  const keepEnd = minutesOf(form.end) != null && minutesOf(form.end) > minutesOf(start);
                  set({ start, end: keepEnd ? form.end : plusHour(start) });
                }} />
            </div>
            <div>
              <Label htmlFor="cal-end">End</Label>
              <Input id="cal-end" type="time" value={form.end} onChange={(e) => set({ end: e.target.value })} />
            </div>
          </div>
          <div>
            <Label htmlFor="cal-notes">Notes</Label>
            <Textarea id="cal-notes" rows={3} value={form.notes} maxLength={4000} onChange={(e) => set({ notes: e.target.value })} />
          </div>
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={() => save()} disabled={saving}>
            {saving && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}
            {entryId ? "Save changes" : "Add to calendar"}
          </Button>
        </DialogFooter>
      </DialogContent>
      <AlertDialog open={!!conflicts} onOpenChange={(v) => { if (!v) setConflicts(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{conflictHeading(conflicts, me, nameOf)}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <ul className="space-y-1">
                  {(conflicts || []).map((c) => (
                    <li key={`${c.userId}:${c.item.id}`} className="text-foreground">
                      {forOthers && who.length > 1 && <span className="font-medium">{c.userId === me ? "You" : nameOf(c.userId)}: </span>}
                      {c.item.source === "time_off" ? "Day off" : c.item.title} <span className="text-muted-foreground">({itemTimeLabel(c.item)})</span>
                    </li>
                  ))}
                </ul>
                <p>Are you sure you still want to double-book this?</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            <AlertDialogAction onClick={() => save({ overlapOk: true })}>Book it anyway</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
