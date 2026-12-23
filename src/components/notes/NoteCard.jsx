import React from "react";
import { Link } from "react-router-dom";
import { format, addDays } from "date-fns";
import { Paperclip, Pin, PinOff, Bell, Clock, RotateCcw, Pencil, Trash2, CheckCircle2, CalendarPlus, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { NOTE_TYPE_CONFIG } from "./noteTypeConfig";
import { followUpAssigneeLabel, roleOptionLabel } from "@/lib/followUpAssignment";
import { displayRoleFor } from "@/lib/permissions";
import StorageLink from "@/components/ui/StorageLink";

// `roleLabelFor(userId, role)` yields the DISPLAY-ONLY role label for a byline:
// that user's per-user override when they have one, otherwise the normal role
// label. It must never emit the raw snake_case role string.
function userLabel(userMap, id, fallbackRole, roleLabelFor) {
  if (!id) return "Unknown";
  const u = userMap?.[id];
  if (u) return u.full_name || u.email || id;
  // Author not resolvable to a user_profile row — fall back to the role LABEL,
  // never the raw `author_role` value.
  const label = roleLabelFor ? roleLabelFor(id, fallbackRole) : displayRoleFor(fallbackRole);
  return label ? `(${label})` : "Unknown";
}

function fmtDate(d) {
  if (!d) return "—";
  try {
    // A bare ISO (no zone) is UTC — append Z. One that already carries a zone
    // ("Z" or "+00:00" / "-07:00", as Postgres timestamptz JSON does) must be
    // left alone: appending Z to it yields an Invalid Date.
    const hasZone = typeof d === "string" && /(Z|[+-]\d{2}:?\d{2})$/i.test(d);
    const normalized = typeof d === "string" && !hasZone && d.includes("T") ? d + "Z" : d;
    return format(new Date(normalized), "MMM d, yyyy h:mm a");
  } catch { return String(d); }
}

// Label for a thread entry. Entries mirrored from an approval request carry a
// kind of question / reply / comment / decision (written by the database —
// see resident_note_sync_approval_task); follow-up completions say "completed".
function threadKindLabel(t) {
  switch (t?.kind) {
    case "completion": return " · completed";
    case "question": return " · asked a question";
    case "reply": return " · answered";
    case "decision": return " · decision";
    default: return "";
  }
}

/**
 * A single note in the feed. Renders type badge, author, body, attachments, the
 * follow-up indicator (with snooze-count badge), the note thread (completion
 * replies), and inline snooze history.
 */
export default function NoteCard({
  note, followUp, userMap, canDelete, canEdit, isEditing, savingEdit,
  onOpenFollowUp, onDelete, onStartEdit, onCancelEdit, onSaveEdit,
  onAddFollowUp, addingFollowUp, highlighted, scrollRef, roleLabelFor,
  onTogglePin, togglingPin,
  canDecideSnooze = () => false, onDecideSnooze, decidingSnoozeId = null,
}) {
  const cfg = NOTE_TYPE_CONFIG[note.note_type] || NOTE_TYPE_CONFIG.care;
  const Icon = cfg.icon;
  // The byline's role text. `author_role` is a snapshot of the role at write
  // time and is stored snake_case; it is NEVER rendered raw.
  const authorRoleLabel = roleLabelFor
    ? roleLabelFor(note.author_user_id, note.author_role)
    : displayRoleFor(note.author_role);
  const snoozeEvents = (followUp?.snooze_history || []);
  const snoozeCount = followUp?.snooze_count || 0;

  // A note may carry at most one OPEN follow-up. Only offer "Add follow-up" when
  // there isn't one already (prevents stacking two on the same note).
  const hasOpenFollowUp = followUp?.status === "open";

  // Standalone "Add follow-up" popover state. Default due date = today + 7,
  // matching the composer.
  const [addOpen, setAddOpen] = React.useState(false);
  const [fuDate, setFuDate] = React.useState(format(addDays(new Date(), 7), "yyyy-MM-dd"));

  // Inline edit draft — (re)seeded from the current body whenever edit mode opens.
  const [draft, setDraft] = React.useState(note.body || "");
  React.useEffect(() => {
    if (isEditing) setDraft(note.body || "");
  }, [isEditing, note.body]);

  // Save is disabled while saving, when empty, or when unchanged from the original.
  const saveDisabled = savingEdit || draft.trim().length === 0 || draft === (note.body || "");

  return (
    <div
      ref={scrollRef}
      className={`border rounded-lg p-4 bg-card transition-shadow ${highlighted ? "ring-2 ring-primary shadow-md" : "border-border"}`}
    >
      <div className="flex items-start gap-3">
        <div className={`mt-0.5 p-1.5 rounded-md border ${cfg.color}`}>
          <Icon className="w-3.5 h-3.5" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <Badge variant="outline" className={`text-xs ${cfg.color}`}>{cfg.label}</Badge>
            {note.pinned && (
              <span className="inline-flex items-center gap-0.5 text-xs text-amber-600"><Pin className="w-3 h-3" /> Pinned</span>
            )}
            <span className="text-xs text-muted-foreground">{fmtDate(note.created_date)}</span>
            {note.edited_at && (
              <span className="text-xs text-muted-foreground italic" title={`Edited ${fmtDate(note.edited_at)}`}>
                (edited)
              </span>
            )}
            <span className="text-xs text-muted-foreground">
              · {userLabel(userMap, note.author_user_id, note.author_role, roleLabelFor)}
              {authorRoleLabel ? ` · ${authorRoleLabel}` : ""}
            </span>
            {((onAddFollowUp && !hasOpenFollowUp) || canEdit || canDelete) && !isEditing && (
              <div className="ml-auto flex items-center gap-1">
                {/* Add follow-up — standalone, independent of the edit window. */}
                {onAddFollowUp && !hasOpenFollowUp && (
                  <Popover open={addOpen} onOpenChange={setAddOpen}>
                    <PopoverTrigger asChild>
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-muted-foreground" title="Add follow-up reminder">
                        <CalendarPlus className="w-3.5 h-3.5 mr-1" />Follow-up
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-60 space-y-3">
                      <p className="text-sm font-medium">Add follow-up</p>
                      <div>
                        <Label className="text-xs">Due date</Label>
                        <Input
                          type="date"
                          value={fuDate}
                          onChange={(e) => setFuDate(e.target.value)}
                          className="mt-1"
                        />
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <Button size="sm" variant="ghost" onClick={() => setAddOpen(false)} disabled={addingFollowUp}>
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => { onAddFollowUp(note, fuDate); setAddOpen(false); }}
                          disabled={!fuDate || addingFollowUp}
                        >
                          {addingFollowUp ? "Adding…" : "Add"}
                        </Button>
                      </div>
                    </PopoverContent>
                  </Popover>
                )}
                {canEdit && onTogglePin && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className={`h-6 w-6 ${note.pinned ? "text-amber-600" : "text-muted-foreground"}`}
                    title={note.pinned ? "Unpin note" : "Pin to top"}
                    disabled={togglingPin}
                    onClick={() => onTogglePin(note)}
                  >
                    {note.pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                  </Button>
                )}
                {canEdit && (
                  <Button variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground" title="Edit note" onClick={() => onStartEdit(note)}>
                    <Pencil className="w-3.5 h-3.5" />
                  </Button>
                )}
                {canDelete && (
                  <Button variant="ghost" size="icon" className="h-6 w-6 text-destructive" title="Delete note" onClick={() => onDelete(note)}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                )}
              </div>
            )}
          </div>

          {isEditing ? (
            <div className="space-y-2">
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={3}
                className="text-sm"
                autoFocus
                disabled={savingEdit}
              />
              <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => onSaveEdit(note, draft)} disabled={saveDisabled}>
                  {savingEdit ? "Saving…" : "Save"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onCancelEdit()} disabled={savingEdit}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-sm text-foreground whitespace-pre-wrap">{note.body}</p>
          )}

          {/* Mirrored from an approval request — link back to it. */}
          {note.source_task_id && (
            <Link
              to={`/tasks?task=${note.source_task_id}`}
              className="mt-1.5 inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              <ShieldCheck className="w-3 h-3" /> Open approval request
            </Link>
          )}

          {/* Attachments */}
          {Array.isArray(note.attachments) && note.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-2">
              {note.attachments.map((url, i) => (
                <StorageLink key={i} value={url} target="_blank" rel="noreferrer"
                   className="inline-flex items-center gap-1 text-xs text-primary hover:underline bg-muted rounded px-2 py-1">
                  <Paperclip className="w-3 h-3" /> Attachment {i + 1}
                </StorageLink>
              ))}
            </div>
          )}

          {/* Follow-up indicator */}
          {followUp && (
            <button
              type="button"
              onClick={() => onOpenFollowUp(note, followUp)}
              className="mt-3 w-full text-left flex items-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-accent transition-colors"
            >
              {followUp.status === "completed" ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Bell className="w-3.5 h-3.5 text-amber-500" />
              )}
              <span className="text-muted-foreground">
                {followUp.status === "completed" ? "Follow-up completed" : "Follow-up"}
                {followUp.due_date ? ` · due ${format(new Date(followUp.due_date), "MMM d")}` : ""}
                {" · "}{followUpAssigneeLabel(followUp, userMap)}
              </span>
              {snoozeCount > 0 && (
                <Badge variant="outline" className="ml-auto text-[10px] bg-amber-50 text-amber-700 border-amber-200">
                  <RotateCcw className="w-2.5 h-2.5 mr-0.5" />{snoozeCount} snooze{snoozeCount > 1 ? "s" : ""}
                </Badge>
              )}
            </button>
          )}

          {/* A snooze waiting for a manager (past four snoozes each one needs an approval) */}
          {followUp?.status === "open" && followUp.approval_requested && (
            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <span className="flex-1 min-w-[10rem]">Waiting for a manager to approve one more snooze.</span>
              {canDecideSnooze(followUp) && onDecideSnooze && (
                <>
                  <Button size="sm" variant="outline" className="h-7"
                    disabled={decidingSnoozeId === followUp.id}
                    onClick={() => onDecideSnooze(followUp, false)}>Decline</Button>
                  <Button size="sm" className="h-7"
                    disabled={decidingSnoozeId === followUp.id}
                    onClick={() => onDecideSnooze(followUp, true)}>Approve one more snooze</Button>
                </>
              )}
            </div>
          )}

          {/* Note thread (completion replies) */}
          {Array.isArray(note.thread) && note.thread.length > 0 && (
            <div className="mt-3 space-y-2 border-l-2 border-muted pl-3">
              {note.thread.map((t, i) => (
                <div key={i} className="text-xs">
                  <span className="text-muted-foreground">
                    {userLabel(userMap, t.author_user_id, t.author_role, roleLabelFor)} · {fmtDate(t.created_at)}
                    {threadKindLabel(t)}
                  </span>
                  {t.body && <p className="text-foreground whitespace-pre-wrap mt-0.5">{t.body}</p>}
                </div>
              ))}
            </div>
          )}

          {/* Inline snooze history */}
          {snoozeEvents.length > 0 && (
            <div className="mt-3 text-xs text-muted-foreground space-y-1">
              {snoozeEvents.map((e, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <Clock className="w-3 h-3 shrink-0" />
                  {e.event_type === "reassigned" ? (
                    <span>Reassigned to {e.new_assignee_role ? roleOptionLabel(e.new_assignee_role) : userLabel(userMap, e.new_assignee_user_id)} on {fmtDate(e.snoozed_at)}</span>
                  ) : e.event_type === "approval_requested" ? (
                    <span>Manager approval requested by {userLabel(userMap, e.by_user_id)} on {fmtDate(e.snoozed_at)}</span>
                  ) : e.event_type === "approval_granted" || e.event_type === "approval_declined" ? (
                    <span>
                      One more snooze {e.event_type === "approval_granted" ? "approved" : "declined"} by {userLabel(userMap, e.by_user_id)} on {fmtDate(e.snoozed_at)}
                      {e.reason_text ? ` — ${e.reason_text}` : ""}
                    </span>
                  ) : (
                    <span>
                      Snoozed {e.previous_due_date} → {e.new_due_date}
                      {e.reason_code ? ` (${e.reason_code})` : ""}{e.reason_text ? ` — ${e.reason_text}` : ""}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
