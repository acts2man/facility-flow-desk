import React, { useState, useMemo, useEffect } from "react";
import { format, addDays } from "date-fns";
import { Plus, Paperclip, X, Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/components/ui/use-toast";
import { NOTE_TYPE_CONFIG } from "./noteTypeConfig";
import { usersWithReadAccess } from "@/lib/notesAccess";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";

const SELF = "__self__";

/**
 * Note composer. Type chips show only types the current user may WRITE.
 * Follow-up section is collapsible (off by default to keep the common "just jot a
 * note" path one-click). Assignee dropdown only lists users with READ access to
 * the selected note type; defaults to "myself".
 */
export default function NoteComposer({ residentId, writableTypes, users, currentUserId, onSubmit, submitting }) {
  const { toast } = useToast();
  const [noteType, setNoteType] = useState(writableTypes[0] || null);
  const [body, setBody] = useState("");
  const [pinned, setPinned] = useState(false);
  const [followUpOn, setFollowUpOn] = useState(false);
  const [dueDate, setDueDate] = useState(format(addDays(new Date(), 7), "yyyy-MM-dd"));
  const [assignee, setAssignee] = useState(SELF);
  const [attachments, setAttachments] = useState([]);
  const [uploading, setUploading] = useState(false);

  // Users eligible to be assigned a follow-up on the selected note type.
  const eligibleAssignees = useMemo(
    () => usersWithReadAccess(users, noteType),
    [users, noteType]
  );

  // If the chosen assignee loses read access after a type switch, fall back to self.
  useEffect(() => {
    if (assignee === SELF) return;
    if (!eligibleAssignees.some(u => u.id === assignee)) setAssignee(SELF);
  }, [eligibleAssignees, assignee]);

  if (!noteType) {
    return (
      <div className="text-sm text-muted-foreground border border-dashed rounded-lg p-4">
        You don't have write access to any note types for this resident.
      </div>
    );
  }

  const handleAttach = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const res = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
      if (res.success && res.publicUrl) {
        setAttachments(prev => [...prev, { url: res.publicUrl, name: file.name }]);
      } else {
        throw new Error(res.error || "Upload failed");
      }
    } catch (err) {
      toast({ title: "Attachment failed", description: err.message, variant: "destructive" });
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  };

  const submit = () => {
    if (!body.trim()) return;
    const followUp = followUpOn
      ? { due_date: dueDate, assigned_to_user_id: assignee === SELF ? currentUserId : assignee }
      : null;
    onSubmit({
      note_type: noteType,
      body: body.trim(),
      pinned,
      attachments: attachments.map(a => a.url),
      followUp,
    });
    // reset
    setBody(""); setPinned(false); setFollowUpOn(false); setAttachments([]);
    setDueDate(format(addDays(new Date(), 7), "yyyy-MM-dd")); setAssignee(SELF);
  };

  return (
    <div className="border border-border rounded-lg p-4 bg-card space-y-3">
      {/* Type chips — only writable types */}
      <div className="flex flex-wrap gap-1.5">
        {writableTypes.map(t => {
          const cfg = NOTE_TYPE_CONFIG[t];
          const active = t === noteType;
          return (
            <button
              key={t}
              type="button"
              onClick={() => setNoteType(t)}
              className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${active ? cfg.color + " ring-1 ring-offset-1 ring-current" : "bg-background text-muted-foreground border-border hover:bg-accent"}`}
            >
              {cfg.label}
            </button>
          );
        })}
      </div>

      <Textarea
        value={body}
        onChange={e => setBody(e.target.value)}
        placeholder="Write a note…"
        className="min-h-[90px]"
      />

      {/* Attachments */}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {attachments.map((a, i) => (
            <span key={i} className="inline-flex items-center gap-1 text-xs bg-muted rounded px-2 py-1">
              <Paperclip className="w-3 h-3" />{a.name}
              <button type="button" onClick={() => setAttachments(prev => prev.filter((_, j) => j !== i))}>
                <X className="w-3 h-3 text-muted-foreground hover:text-foreground" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Follow-up section */}
      <div className="rounded-md border border-dashed p-3 space-y-3">
        <div className="flex items-center justify-between">
          <Label className="text-sm">Add follow-up</Label>
          <Switch checked={followUpOn} onCheckedChange={setFollowUpOn} />
        </div>
        {followUpOn && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Due date</Label>
              <Input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} className="mt-1" />
            </div>
            <div>
              <Label className="text-xs">Assign to</Label>
              <Select value={assignee} onValueChange={setAssignee}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={SELF}>Myself</SelectItem>
                  {eligibleAssignees.filter(u => u.id !== currentUserId).map(u => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.full_name || u.email} {u.functional_role ? `· ${u.functional_role}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        )}
      </div>

      {/* Footer controls */}
      <div className="flex items-center gap-3 flex-wrap">
        <label className="flex items-center gap-1.5 text-sm cursor-pointer">
          <Pin className={`w-3.5 h-3.5 ${pinned ? "text-amber-500" : "text-muted-foreground"}`} />
          Pin to top
          <Switch checked={pinned} onCheckedChange={setPinned} />
        </label>

        <label className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground cursor-pointer">
          <Paperclip className="w-3.5 h-3.5" />
          {uploading ? "Uploading…" : "Attach"}
          <input type="file" className="hidden" onChange={handleAttach} disabled={uploading} />
        </label>

        <Button className="ml-auto" size="sm" onClick={submit} disabled={!body.trim() || submitting}>
          <Plus className="w-3.5 h-3.5 mr-1.5" />{submitting ? "Saving…" : "Add note"}
        </Button>
      </div>
    </div>
  );
}
