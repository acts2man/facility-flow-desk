// One calendar item opened: when, where, who, the tag, and the "Connected CRM records" panel (every record it came from or
// wrote, each a link into the CRM). For an activity she added or was given: check in / check out, a follow-up task, change,
// remove, and (for a resident visit) "Add a note to the resident's account".
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, MapPin, ExternalLink, LogIn, LogOut, ListChecks, Pencil, Trash2, StickyNote } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  formatDateLong, itemTimeLabel, itemTag, itemStyle, homeText, connectedRecords, canCheckIn, entryKindLabel, addDays,
} from "@/lib/overseerCalendar";
import { calendarEntryCheck, calendarEntryCancel, calendarEntryFollowup, currentPosition } from "@/lib/calendarApi";

export default function CalendarItemDialog({ item, open, onOpenChange, me, today, personName, onChanged, onEdit, onAddNote }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [mode, setMode] = useState(null); // null | "followup" | "remove"
  const [fuDue, setFuDue] = useState("");
  const [fuText, setFuText] = useState("");
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (open) { setBusy(null); setError(null); setMode(null); setFuDue(addDays(today, 7)); setFuText(""); setReason(""); }
  }, [open, item?.id, today]);

  if (!item) return null;
  const isEntry = item.source === "entry";
  const mine = item.user_id === me;
  const records = connectedRecords(item);
  const st = itemStyle(item);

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
              {isEntry && item.added_by_leadership && item.added_by_name && (
                <div className="text-muted-foreground">Added by {item.added_by_name}</div>
              )}
              {isEntry && Array.isArray(item.people) && item.people.length > 1 && (
                <div><span className="text-muted-foreground">With: </span>{item.people.map((p) => p.name).join(", ")}</div>
              )}
            </div>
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
            {mine && !item.followup?.task_id && (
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
