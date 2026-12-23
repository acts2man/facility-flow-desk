// One calendar item opened: when, where, who, the tag, and the "Connected CRM records" panel (every record it came from or
// wrote, each a link into the CRM). For an activity she added or was given: check in / check out, a follow-up task, change,
// remove, and (for a resident visit) "Add a note to the resident's account". A request to join someone else's activity has
// Accept / Decline. A task can be shown on another day of her calendar (its due date does not move).
import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, MapPin, ExternalLink, LogIn, LogOut, ListChecks, Pencil, Trash2, StickyNote, Check, X, CalendarClock, Car } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  formatDateLong, itemTimeLabel, itemTag, itemStyle, homeText, connectedRecords, canCheckIn, entryKindLabel, addDays,
  locationText, locationTypeLabel, mapsUrl, responseLabel, taskPlanNote,
} from "@/lib/overseerCalendar";
import {
  calendarBlockCancel, calendarEntryCheck, calendarEntryCancel, calendarEntryFollowup, calendarEntryRespond, calendarTaskPlanSet, currentPosition,
} from "@/lib/calendarApi";

export default function CalendarItemDialog({ item, open, onOpenChange, me, today, personName, onChanged, onEdit, onEditBlock, onAddNote }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [mode, setMode] = useState(null); // null | "followup" | "remove" | "plan"
  const [planDate, setPlanDate] = useState("");
  const [fuDue, setFuDue] = useState("");
  const [fuText, setFuText] = useState("");
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (open) { setBusy(null); setError(null); setMode(null); setFuDue(addDays(today, 7)); setFuText(""); setReason(""); setPlanDate(addDays(today, 1)); }
  }, [open, item?.id, today]);

  if (!item) return null;
  const isEntry = item.source === "entry";
  const mine = item.user_id === me;
  const records = connectedRecords(item);
  const st = itemStyle(item);
  // A request she has not answered yet: she may accept or decline, nothing else (the database refuses check-in and follow-ups).
  const waiting = isEntry && item.my_response === "invited";
  const accepted = !isEntry || !item.my_response || item.my_response === "accepted";
  const place = isEntry ? item.location : null;
  const mapLink = mapsUrl(place);
  const respond = (accept) => run(accept ? "accept" : "decline", () => calendarEntryRespond(item.entry_id, accept));

  const run = async (key, fn) => {
    setBusy(key); setError(null);
    try { await fn(); onChanged?.(); if (key !== "checkin" && key !== "checkout") onOpenChange(false); }
    catch (e) { setError(e.message); }
    finally { setBusy(null); }
  };
  const check = (which) => run(which === "in" ? "checkin" : "checkout", async () => {
    const pos = await currentPosition();
    await calendarEntryCheck(item.entry_id, which, pos);
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <span className={cn("w-2.5 h-2.5 rounded-full shrink-0", st.dot)} />
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{itemTag(item)}</span>
            {isEntry && <span className="text-[11px] text-muted-foreground">· {entryKindLabel(item.kind)}</span>}
          </div>
          <DialogTitle className="text-left">{item.title}</DialogTitle>
          <DialogDescription className="text-left">
            {formatDateLong(item.date)}{item.end_date && item.end_date !== item.date ? ` to ${formatDateLong(item.end_date)}` : ""} · {itemTimeLabel(item)}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-sm">
          {(personName || item.home?.facility_id || item.resident_name) && (
            <div className="space-y-1">
              {personName && <div><span className="text-muted-foreground">Calendar: </span>{personName}</div>}
              {item.home?.facility_id && (
                <div className="flex items-center gap-1"><MapPin className="w-3.5 h-3.5 text-muted-foreground" />{homeText(item.home)}</div>
              )}
              {item.resident_name && <div><span className="text-muted-foreground">Resident: </span>{item.resident_name}</div>}
              {isEntry && item.kind === "other" && item.other_reason && (
                <div><span className="text-muted-foreground">For: </span>{item.other_reason}</div>
              )}
              {isEntry && item.added_by_leadership && item.added_by_name && (
                <div className="text-muted-foreground">Added by {item.added_by_name}</div>
              )}
              {isEntry && Array.isArray(item.people) && item.people.length > 1 && (
                <div>
                  <span className="text-muted-foreground">With: </span>
                  {item.people.filter((p) => p.user_id !== item.user_id || p.invited).map((p, i, list) => (
                    <span key={p.user_id}>
                      {p.name}{responseLabel(p) && <span className="text-muted-foreground"> ({responseLabel(p).toLowerCase()})</span>}
                      {i < list.length - 1 ? ", " : ""}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          {place && (
            <div className="flex items-start gap-1.5" data-testid="calendar-place">
              <MapPin className="w-3.5 h-3.5 mt-0.5 text-muted-foreground shrink-0" />
              <div>
                <span className="text-muted-foreground">{locationTypeLabel(place.type)}: </span>{locationText(place) || "No address"}
                {mapLink && (
                  <a href={mapLink} target="_blank" rel="noopener noreferrer" className="ml-2 text-primary hover:underline whitespace-nowrap">Open in Maps</a>
                )}
              </div>
            </div>
          )}
          {waiting && (
            <div className="rounded-lg border border-sky-300 bg-sky-50 p-3 space-y-2" data-testid="calendar-request">
              <div className="font-medium">{item.invited_by_name || "Someone"} asked you to join this.</div>
              <p className="text-xs text-muted-foreground">Accept and it stays on your calendar. Decline and it comes off.</p>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => respond(true)} disabled={!!busy}>
                  {busy === "accept" ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Check className="w-4 h-4 mr-1" />}Accept
                </Button>
                <Button size="sm" variant="outline" onClick={() => respond(false)} disabled={!!busy}>
                  {busy === "decline" ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <X className="w-4 h-4 mr-1" />}Decline
                </Button>
              </div>
            </div>
          )}
          {isEntry && item.kind === "doctor_appointment" && item.resident_id && (
            <Link to={`/residents/${item.resident_id}?tab=transportation`} target="_blank" rel="noopener noreferrer"
              className="flex items-center gap-2 rounded-lg border p-2 text-primary hover:underline">
              <Car className="w-4 h-4 shrink-0" />
              <span>Need a ride or Modivcare? Book it on the resident&apos;s PCP &amp; Transportation tab.</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0 ml-auto" />
            </Link>
          )}
          {item.notes && <p className="whitespace-pre-wrap rounded-md bg-muted/40 p-2">{item.notes}</p>}
          {item.description && !isEntry && <p className="whitespace-pre-wrap text-muted-foreground">{item.description}</p>}

          {records.length > 0 && (
            <div className="rounded-lg border">
              <div className="px-3 py-1.5 border-b bg-muted/30 text-xs font-semibold">Connected CRM records</div>
              <ul className="divide-y">
                {records.map((r) => (
                  <li key={r.key} className="px-3 py-1.5">
                    {r.to ? (
                      <Link to={r.to} className="flex items-center justify-between gap-2 text-primary hover:underline" onClick={() => onOpenChange(false)}>
                        <span>{r.label}</span><ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      </Link>
                    ) : <span>{r.label}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {mode === "followup" && (
            <div className="rounded-lg border p-3 space-y-2">
              <div className="font-medium">Follow-up task</div>
              <p className="text-xs text-muted-foreground">It goes in your Tasks like any other task.</p>
              <div>
                <Label htmlFor="fu-text">What to follow up on</Label>
                <Input id="fu-text" value={fuText} maxLength={200} onChange={(e) => setFuText(e.target.value)} />
              </div>
              <div>
                <Label htmlFor="fu-due">Due</Label>
                <Input id="fu-due" type="date" value={fuDue} min={today} max={addDays(today, 90)} onChange={(e) => setFuDue(e.target.value)} />
              </div>
              <div className="flex gap-2 justify-end">
                <Button variant="ghost" size="sm" onClick={() => setMode(null)}>Back</Button>
                <Button size="sm" disabled={busy === "followup" || !fuText.trim()}
                  onClick={() => run("followup", () => calendarEntryFollowup(item.entry_id, fuDue, fuText.trim()))}>
                  {busy === "followup" && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Create task
                </Button>
              </div>
            </div>
          )}
          {mode === "plan" && (
            <div className="rounded-lg border p-3 space-y-2">
              <div className="font-medium">Show this task on another day</div>
              <p className="text-xs text-muted-foreground">
                This moves it on your calendar only. The task&apos;s due date{item.due_date ? ` (${formatDateLong(item.due_date)})` : ""} stays the same.
              </p>
              <div>
                <Label htmlFor="plan-date">Day</Label>
                <Input id="plan-date" type="date" value={planDate} min={today} max={addDays(today, 366)} onChange={(e) => setPlanDate(e.target.value)} />
              </div>
              {taskPlanNote(item.due_date, planDate) && <p className="text-xs text-amber-700">{taskPlanNote(item.due_date, planDate)}</p>}
              <div className="flex gap-2 justify-end flex-wrap">
                <Button variant="ghost" size="sm" onClick={() => setMode(null)}>Back</Button>
                {item.planned_date && (
                  <Button variant="outline" size="sm" disabled={!!busy} onClick={() => run("unplan", () => calendarTaskPlanSet(item.task_id, null))}>
                    {busy === "unplan" && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Back to its due date
                  </Button>
                )}
                <Button size="sm" disabled={!!busy || !planDate || planDate < today}
                  onClick={() => run("plan", () => calendarTaskPlanSet(item.task_id, planDate))}>
                  {busy === "plan" && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Move it
                </Button>
              </div>
            </div>
          )}
          {mode === "remove" && (
            <div className="rounded-lg border p-3 space-y-2">
              <div className="font-medium">Remove from the calendar?</div>
              <p className="text-xs text-muted-foreground">It is kept in the CRM as removed, with your reason.</p>
              <Input placeholder="Why (optional)" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
              <div className="flex gap-2 justify-end">
                <Button variant="ghost" size="sm" onClick={() => setMode(null)}>Back</Button>
                <Button variant="destructive" size="sm" disabled={busy === "remove"}
                  onClick={() => run("remove", () => calendarEntryCancel(item.entry_id, reason))}>
                  {busy === "remove" && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}Remove
                </Button>
              </div>
            </div>
          )}
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        </div>

        {item.source === "task" && item.can_plan && mode === null && (
          <DialogFooter className="flex-wrap gap-2 sm:justify-start">
            <Button size="sm" variant="outline" onClick={() => setMode("plan")}>
              <CalendarClock className="w-4 h-4 mr-1" />{item.planned_date ? "Move to another day" : "Show on another day"}
            </Button>
          </DialogFooter>
        )}

        {item.block_id && item.can_change && mode === null && (
          <DialogFooter className="flex-wrap gap-2 sm:justify-start">
            <Button size="sm" variant="outline" onClick={() => onEditBlock?.(item)}><Pencil className="w-4 h-4 mr-1" />Change</Button>
            <Button size="sm" variant="outline" className="text-red-600" disabled={busy === "unblock"}
              onClick={() => run("unblock", () => calendarBlockCancel(item.block_id))}>
              {busy === "unblock" ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Trash2 className="w-4 h-4 mr-1" />}Remove block-out
            </Button>
          </DialogFooter>
        )}

        {isEntry && mode === null && (
          <DialogFooter className="flex-wrap gap-2 sm:justify-start">
            {canCheckIn(item, today) && mine && !item.checked_in_at && (
              <Button size="sm" onClick={() => check("in")} disabled={!!busy}>
                {busy === "checkin" ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <LogIn className="w-4 h-4 mr-1" />}Check in
              </Button>
            )}
            {canCheckIn(item, today) && mine && item.checked_in_at && (
              <Button size="sm" onClick={() => check("out")} disabled={!!busy}>
                {busy === "checkout" ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <LogOut className="w-4 h-4 mr-1" />}Check out
              </Button>
            )}
            {mine && accepted && item.my_response === "accepted" && item.can_respond && (
              <Button size="sm" variant="outline" onClick={() => respond(false)} disabled={!!busy}><X className="w-4 h-4 mr-1" />I can&apos;t make it</Button>
            )}
            {mine && accepted && !item.followup?.task_id && (
              <Button size="sm" variant="outline" onClick={() => setMode("followup")}><ListChecks className="w-4 h-4 mr-1" />Follow-up task</Button>
            )}
            {item.kind === "resident_visit" && item.resident_id && !item.resident_note_id && onAddNote && (
              <Button size="sm" variant="outline" onClick={() => onAddNote(item)}><StickyNote className="w-4 h-4 mr-1" />Note on resident&apos;s account</Button>
            )}
            {item.can_change && (
              <>
                <Button size="sm" variant="outline" onClick={() => onEdit?.(item)}><Pencil className="w-4 h-4 mr-1" />Change</Button>
                <Button size="sm" variant="outline" className="text-red-600" onClick={() => setMode("remove")}><Trash2 className="w-4 h-4 mr-1" />Remove</Button>
              </>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
