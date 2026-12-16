import React, { useState, useMemo, useCallback } from "react";
import { format } from "date-fns";
import { ChevronDown, ChevronRight, RotateCcw, Trash2 } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { visibleNoteTypes, writableNoteTypes, canSoftDeleteNote, canEditNote, canRestoreNote } from "@/lib/notesAccess";
import { useAssignableFunctionalRoles } from "@/hooks/useFollowUpAssignment";
import { makeUserVisibility } from "@/lib/userVisibility";
import { useRoleLabelOverrides } from "@/hooks/useRoleLabelOverrides";
import { displayRoleFor } from "@/lib/permissions";
import NoteComposer from "./NoteComposer";
import NoteFeed from "./NoteFeed";
import FollowUpCompletionModal from "./FollowUpCompletionModal";
import FollowUpSnoozeModal from "./FollowUpSnoozeModal";
import ReassignModal from "./ReassignModal";
import { unwrapNoteRpc, noteRpcErrorText } from "@/lib/noteRpcResult";
import { snoozeApprovalsICanDecide } from "@/lib/snoozeApprovalApi";

const PIN_CAP = 5;

// Format a soft-delete timestamp (normalise a bare ISO to UTC like NoteCard does).
function fmtDeletedAt(d) {
  if (!d) return null;
  try {
    const normalized = typeof d === "string" && !d.endsWith("Z") && d.includes("T") ? d + "Z" : d;
    return format(new Date(normalized), "MMM d, yyyy h:mm a");
  } catch { return null; }
}

/**
 * Resident Notes tab — composer + feed + follow-up action modals.
 * RBAC: only types the user may read are shown in the feed/filter; only types the
 * user may write appear as composer chips. `focusNoteId` deep-links to a note.
 */
export default function ResidentNotesTab({ residentId, focusNoteId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actualUser, actualFunctionalRole } = useAuth();
  const role = actualFunctionalRole;
  const currentUserId = actualUser?.id;

  const visibleTypes = useMemo(() => visibleNoteTypes(role), [role]);
  const writableTypes = useMemo(() => writableNoteTypes(role), [role]);

  const [filterType, setFilterType] = useState("all");
  const [completionState, setCompletionState] = useState(null); // { note, followUp }
  const [snoozeState, setSnoozeState] = useState(null);
  const [reassignState, setReassignState] = useState(null);
  const [pinWarn, setPinWarn] = useState(null); // pending note payload awaiting override
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [editingNoteId, setEditingNoteId] = useState(null); // note currently in inline edit
  const [showDeleted, setShowDeleted] = useState(false); // "Recently deleted" disclosure

  // ── Data ────────────────────────────────────────────────────────────────────
  const { data: allNotes = [], isLoading } = useQuery({
    queryKey: ["resident-notes", residentId],
    queryFn: () => base44.entities.ResidentNote.filter({ resident_id: residentId }, "-created_date", 500),
    enabled: !!residentId,
  });

  const { data: allFollowUps = [] } = useQuery({
    queryKey: ["resident-note-followups", residentId],
    queryFn: () => base44.entities.NoteFollowUp.filter({ resident_id: residentId }, "-created_date", 500),
    enabled: !!residentId,
  });

  const { data: rawAssignableUsers = [] } = useQuery({
    queryKey: ["assignable-note-users"],
    queryFn: () => base44.functions.invoke("listAssignableNoteUsers", {}).then(r => r.data?.users || []).catch(() => []),
  });

  // functional_assignment rows drive the case-insensitive role join used to hide
  // system users (app_manager / it_department) from the follow-up People picker.
  const { data: functionalAssignments = [] } = useQuery({
    queryKey: ["functional-assignments"],
    queryFn: () => base44.entities.FunctionalAssignment.list().catch(() => []),
    staleTime: 5 * 60 * 1000,
  });

  // Hide system users (the app builder + IT) from the note follow-up People
  // picker — they are infrastructure identities, never operator assignees.
  // Filtered in the data layer (the fetched array), not via CSS. Fails open:
  // a user with no functional_assignment row stays visible.
  const vis = useMemo(() => makeUserVisibility(functionalAssignments), [functionalAssignments]);
  const assignableUsers = useMemo(
    () => vis.visibleUsers(rawAssignableUsers),
    [vis, rawAssignableUsers],
  );

  // Distinct functional roles a follow-up can be assigned to (gathered live from
  // functional_assignment). Shared by the composer + reassign dropdowns.
  const roleOptions = useAssignableFunctionalRoles();

  // Active (non-deleted) notes the user may read.
  const notes = useMemo(
    () => allNotes.filter(n => !n.deleted_at && visibleTypes.includes(n.note_type)),
    [allNotes, visibleTypes]
  );

  // Soft-deleted notes the user may read — surfaced in the "Recently deleted"
  // disclosure. Derived from the already-fetched allNotes; no extra query.
  const deletedNotes = useMemo(
    () => allNotes.filter(n => n.deleted_at && visibleTypes.includes(n.note_type)),
    [allNotes, visibleTypes]
  );

  // Latest open (or most recent) follow-up per note.
  const followUpsByNote = useMemo(() => {
    const map = {};
    for (const fu of allFollowUps) {
      if (fu.deleted_at) continue;
      const existing = map[fu.note_id];
      if (!existing) { map[fu.note_id] = fu; continue; }
      // Prefer open over completed/cancelled; otherwise newest.
      const better = (fu.status === "open" && existing.status !== "open") ||
        (fu.status === existing.status && new Date(fu.created_date || 0) > new Date(existing.created_date || 0));
      if (better) map[fu.note_id] = fu;
    }
    return map;
  }, [allFollowUps]);

  const userMap = useMemo(
    () => Object.fromEntries(assignableUsers.map(u => [u.id, u])),
    [assignableUsers]
  );

  // DISPLAY-ONLY per-user role label for note bylines. The author's NAME is
  // resolved from the note_assignable_users() RPC above, whose fixed jsonb
  // shape does not carry display_role_label — so the override comes from one
  // extra shared, cached lookup (never one per note). Falls back to the normal
  // role label for any author without an override.
  const roleLabelOverrideFor = useRoleLabelOverrides();
  const roleLabelFor = useCallback(
    (userId, role) => displayRoleFor(role, roleLabelOverrideFor(userId)),
    [roleLabelOverrideFor],
  );

  const pinnedCount = useMemo(() => notes.filter(n => n.pinned).length, [notes]);

  // ── Create note (+ optional follow-up) ───────────────────────────────────────
  const createMutation = useMutation({
    mutationFn: async (payload) => {
      const note = await base44.entities.ResidentNote.create({
        resident_id: residentId,
        llc_id: payload.llc_id ?? null,
        note_type: payload.note_type,
        body: payload.body,
        author_user_id: currentUserId,
        author_role: role || null,
        pinned: !!payload.pinned,
        attachments: payload.attachments || [],
        thread: [],
      });
      if (payload.followUp) {
        // Assigned to EITHER a user OR a role (never both — DB CHECK constraint).
        await base44.entities.NoteFollowUp.create({
          note_id: note.id,
          resident_id: residentId,
          llc_id: payload.llc_id ?? null,
          assigned_to_user_id: payload.followUp.assigned_to_user_id ?? null,
          assigned_to_role: payload.followUp.assigned_to_role ?? null,
          assigned_by_user_id: currentUserId,
          due_date: payload.followUp.due_date,
          status: "open",
          snooze_count: 0,
          snooze_history: [],
        });
      }
      return note;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
      qc.invalidateQueries({ queryKey: ["resident-note-followups", residentId] });
      toast({ title: "Note added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleSubmit = (payload) => {
    // Pin cap friction (soft): warn on the 6th pin.
    if (payload.pinned && pinnedCount >= PIN_CAP) {
      setPinWarn(payload);
      return;
    }
    createMutation.mutate(payload);
  };

  // ── Add follow-up to an EXISTING note ────────────────────────────────────────
  // Standalone path (not the composer): attaches a fresh open follow-up to a note
  // after creation, independent of the note's edit window. Mirrors the composer's
  // NoteFollowUp.create shape exactly; assignee + setter are the current user.
  const addFollowUpMutation = useMutation({
    mutationFn: ({ note, due_date }) =>
      base44.entities.NoteFollowUp.create({
        note_id: note.id,
        resident_id: note.resident_id,
        llc_id: note.llc_id ?? null,
        assigned_to_user_id: currentUserId,
        assigned_to_role: null,
        assigned_by_user_id: currentUserId,
        due_date,
        status: "open",
        snooze_count: 0,
        snooze_history: [],
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
      qc.invalidateQueries({ queryKey: ["resident-note-followups", residentId] });
      toast({ title: "Follow-up added" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // ── Follow-up actions ────────────────────────────────────────────────────────
  const completeMutation = useMutation({
    mutationFn: ({ follow_up_id, completion_reply }) =>
      base44.functions.invoke("completeFollowUp", { follow_up_id, completion_reply }).then(unwrapNoteRpc),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
      qc.invalidateQueries({ queryKey: ["resident-note-followups", residentId] });
      setCompletionState(null);
      toast({ title: "Follow-up completed" });
    },
    onError: (err) => toast({ title: "Error", description: noteRpcErrorText(err), variant: "destructive" }),
  });

  const snoozeMutation = useMutation({
    mutationFn: ({ follow_up_id, new_due_date, reason_code, reason_text }) =>
      base44.functions.invoke("snoozeFollowUp", { follow_up_id, new_due_date, reason_code, reason_text })
        .then(r => { if (r.data?.error) throw new Error(r.data.error); return r; }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["resident-note-followups", residentId] });
      setSnoozeState(null);
      toast({ title: r.data?.notified_author ? "Snoozed — author notified" : "Follow-up snoozed" });
    },
    onError: (err) => {
      const msg = err.message || "";
      if (msg.includes("manager_approval_required")) {
        toast({ title: "Manager approval required", description: "Request approval to snooze again.", variant: "destructive" });
      } else if (msg.includes("max_snoozes")) {
        toast({ title: "Snooze limit reached", variant: "destructive" });
      } else {
        toast({ title: "Error", description: msg, variant: "destructive" });
      }
    },
  });

  const requestApprovalMutation = useMutation({
    mutationFn: ({ follow_up_id }) => base44.functions.invoke("requestSnoozeApproval", { follow_up_id }).then(unwrapNoteRpc),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["resident-note-followups", residentId] });
      setSnoozeState(null);
      const n = Number(r?.data?.notified) || 0;
      toast(n > 0
        ? { title: "Approval requested", description: n === 1 ? "1 manager has been notified." : `${n} managers have been notified.` }
        : { title: "Approval requested", description: "No manager could be notified automatically. Tell your manager it is waiting.", variant: "destructive" });
    },
    onError: (err) => toast({ title: "Error", description: noteRpcErrorText(err), variant: "destructive" }),
  });

  // Snooze requests this login may approve or decline (the database decides who).
  const hasWaitingRequest = allFollowUps.some((f) => f.status === "open" && f.approval_requested);
  const { data: decidableIds = [] } = useQuery({
    queryKey: ["snooze-approvals-i-can-decide", residentId],
    queryFn: () => snoozeApprovalsICanDecide(residentId),
    enabled: !!residentId && hasWaitingRequest,
  });
  const decidableSet = useMemo(() => new Set(decidableIds), [decidableIds]);

  const decideApprovalMutation = useMutation({
    mutationFn: ({ follow_up_id, approve }) =>
      base44.functions.invoke("decideSnoozeApproval", { follow_up_id, approve }).then(unwrapNoteRpc),
    onSuccess: (_r, vars) => {
      qc.invalidateQueries({ queryKey: ["resident-note-followups", residentId] });
      qc.invalidateQueries({ queryKey: ["snooze-approvals-i-can-decide", residentId] });
      toast({ title: vars.approve ? "One more snooze approved" : "Snooze request declined" });
    },
    onError: (err) => toast({ title: "Error", description: noteRpcErrorText(err), variant: "destructive" }),
  });

  // Reassign to a user OR a role through note_reassign_follow_up (exactly one; the database NULLs the other,
  // checks the caller and writes the 'reassigned' snooze_history entry). The table can no longer be updated directly.
  const reassignMutation = useMutation({
    mutationFn: ({ follow_up, assigned_to_user_id, assigned_to_role }) =>
      base44.functions.invoke("reassignFollowUp", {
        follow_up_id: follow_up.id,
        new_assignee_user_id: assigned_to_user_id ?? null,
        new_assignee_role: assigned_to_role ?? null,
      }).then(unwrapNoteRpc),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-note-followups", residentId] });
      setReassignState(null);
      setCompletionState(null);
      toast({ title: "Follow-up reassigned" });
    },
    onError: (err) => toast({ title: "Error", description: noteRpcErrorText(err), variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: ({ note_id }) => base44.functions.invoke("softDeleteNote", { note_id })
      .then(r => { if (r.data?.error) throw new Error(r.data.error); return r; }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
      qc.invalidateQueries({ queryKey: ["resident-note-followups", residentId] });
      setDeleteTarget(null);
      toast({ title: "Note deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // ── Restore note (undo soft-delete) ───────────────────────────────────────────
  // Mirrors deleteMutation. note_restore nulls deleted_at and reopens the
  // follow-ups this delete cancelled, so invalidate both queries: the note
  // rejoins the live feed and any reopened follow-up reappears.
  const restoreMutation = useMutation({
    mutationFn: ({ note_id }) => base44.functions.invoke("restoreNote", { note_id })
      .then(r => { if (r.data?.error) throw new Error(r.data.error); return r; }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
      qc.invalidateQueries({ queryKey: ["resident-note-followups", residentId] });
      toast({ title: "Note restored" });
    },
    onError: (err) => {
      const msg = err.message || "";
      if (msg.includes("not_authorized")) {
        toast({ title: "Not authorized", description: "You can't restore this note.", variant: "destructive" });
      } else if (msg.includes("note_not_found")) {
        toast({ title: "Note not found", variant: "destructive" });
      } else {
        toast({ title: "Error", description: msg, variant: "destructive" });
      }
    },
  });

  // ── Edit note (body only) ─────────────────────────────────────────────────────
  const editMutation = useMutation({
    mutationFn: ({ note_id, body }) => base44.functions.invoke("editNote", { note_id, body })
      .then(r => { if (r.data?.error) throw new Error(r.data.error); return r; }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
      setEditingNoteId(null);
      toast({ title: r.data?.unchanged ? "No changes to save" : "Note updated" });
    },
    onError: (err) => {
      const msg = err.message || "";
      if (msg.includes("not_authorized")) {
        toast({ title: "Not authorized", description: "The edit window for this note has passed.", variant: "destructive" });
      } else if (msg.includes("note_deleted")) {
        toast({ title: "Note deleted", description: "This note was deleted and can no longer be edited.", variant: "destructive" });
      } else if (msg.includes("empty_body")) {
        toast({ title: "Note can't be empty", variant: "destructive" });
      } else {
        toast({ title: "Error", description: msg, variant: "destructive" });
      }
    },
  });

  // ── Toggle pin on an existing note ────────────────────────────────────────────
  // Same RBAC gate as body edit (canEditNote): whoever can edit a note can pin
  // or unpin it. Goes through note_set_pinned (the table can no longer be updated directly); the database re-checks
  // the author window / role and the overseer rule, and answers { error } instead of failing silently.
  const pinMutation = useMutation({
    mutationFn: ({ note }) =>
      base44.functions.invoke("pinNote", { note_id: note.id, pinned: !note.pinned }).then(unwrapNoteRpc),
    onSuccess: (_, { note }) => {
      qc.invalidateQueries({ queryKey: ["resident-notes", residentId] });
      toast({ title: note.pinned ? "Note unpinned" : "Note pinned" });
    },
    onError: (err) => toast({ title: "Error", description: noteRpcErrorText(err), variant: "destructive" }),
  });

  const canDeleteNote = (note) => canSoftDeleteNote(role, note, currentUserId);
  const canEditNoteFn = (note) => canEditNote(role, note, currentUserId);
  const canRestoreNoteFn = (note) => canRestoreNote(role, note, currentUserId);

  const openFollowUp = (note, followUp) => {
    if (followUp.status !== "open") return; // completed/cancelled are read-only
    setCompletionState({ note, followUp });
  };

  // ── No-access guard (defensive; only roles with no note access, e.g. compliance_manager) ──
  if (visibleTypes.length === 0) {
    return (
      <div className="text-center py-10 text-muted-foreground text-sm border border-dashed rounded-lg">
        You don't have access to notes for this resident.
      </div>
    );
  }

  const noteForCompletion = completionState?.note;
  const followUpForActions = completionState?.followUp || snoozeState?.followUp || reassignState?.followUp;
  const authorName = noteForCompletion ? (userMap[noteForCompletion.author_user_id]?.full_name || "the note author") : "the note author";

  return (
    <div className="space-y-4">
      {writableTypes.length > 0 && (
        <NoteComposer
          residentId={residentId}
          writableTypes={writableTypes}
          users={assignableUsers}
          roleOptions={roleOptions}
          currentUserId={currentUserId}
          onSubmit={handleSubmit}
          submitting={createMutation.isPending}
        />
      )}

      {isLoading ? (
        <div className="flex justify-center py-8"><div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : (
        <NoteFeed
          notes={notes}
          followUpsByNote={followUpsByNote}
          userMap={userMap}
          roleLabelFor={roleLabelFor}
          visibleTypes={visibleTypes}
          filterType={filterType}
          onFilterChange={setFilterType}
          canDeleteNote={canDeleteNote}
          onOpenFollowUp={openFollowUp}
          onDeleteNote={setDeleteTarget}
          focusNoteId={focusNoteId}
          canEditNote={canEditNoteFn}
          editingNoteId={editingNoteId}
          savingEdit={editMutation.isPending}
          onStartEditNote={(note) => setEditingNoteId(note.id)}
          onCancelEditNote={() => setEditingNoteId(null)}
          onSaveEditNote={(note, body) => editMutation.mutate({ note_id: note.id, body })}
          onAddFollowUp={(note, due_date) => addFollowUpMutation.mutate({ note, due_date })}
          addingFollowUp={addFollowUpMutation.isPending}
          onTogglePin={(note) => pinMutation.mutate({ note })}
          canDecideSnooze={(fu) => !!fu && decidableSet.has(fu.id)}
          onDecideSnooze={(fu, approve) => decideApprovalMutation.mutate({ follow_up_id: fu.id, approve })}
          decidingSnoozeId={decideApprovalMutation.isPending ? decideApprovalMutation.variables?.follow_up_id : null}
          togglingPinId={pinMutation.isPending ? pinMutation.variables?.note?.id : null}
        />
      )}

      {/* Recently deleted — collapsed by default; hidden when nothing is deleted. */}
      {deletedNotes.length > 0 && (
        <div className="border border-dashed rounded-lg">
          <button
            type="button"
            onClick={() => setShowDeleted(v => !v)}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
          >
            {showDeleted ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <Trash2 className="w-3.5 h-3.5" />
            Recently deleted ({deletedNotes.length})
          </button>
          {showDeleted && (
            <div className="px-3 pb-3 space-y-2">
              {deletedNotes.map(note => {
                const deletedAt = fmtDeletedAt(note.deleted_at);
                return (
                  <div key={note.id} className="flex items-start gap-3 rounded-md border border-border bg-muted/40 px-3 py-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap mb-0.5">
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-destructive">
                          <Trash2 className="w-3 h-3" /> Deleted
                        </span>
                        {deletedAt && <span className="text-[11px] text-muted-foreground">{deletedAt}</span>}
                      </div>
                      <p className="text-sm text-muted-foreground line-through whitespace-pre-wrap break-words">{note.body}</p>
                    </div>
                    {canRestoreNoteFn(note) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 shrink-0 text-xs text-muted-foreground"
                        title="Restore note"
                        disabled={restoreMutation.isPending}
                        onClick={() => restoreMutation.mutate({ note_id: note.id })}
                      >
                        <RotateCcw className="w-3.5 h-3.5 mr-1" />Restore
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Completion modal */}
      <FollowUpCompletionModal
        open={!!completionState}
        onOpenChange={(v) => { if (!v) setCompletionState(null); }}
        note={noteForCompletion}
        followUp={completionState?.followUp}
        busy={completeMutation.isPending}
        onComplete={(reply) => completeMutation.mutate({ follow_up_id: completionState.followUp.id, completion_reply: reply })}
        onSnooze={() => { setSnoozeState({ note: completionState.note, followUp: completionState.followUp }); setCompletionState(null); }}
        onReassign={() => { setReassignState({ note: completionState.note, followUp: completionState.followUp }); setCompletionState(null); }}
      />

      {/* Snooze modal */}
      <FollowUpSnoozeModal
        open={!!snoozeState}
        onOpenChange={(v) => { if (!v) setSnoozeState(null); }}
        followUp={snoozeState?.followUp}
        authorName={snoozeState ? (userMap[snoozeState.note?.author_user_id]?.full_name || "the note author") : authorName}
        busy={snoozeMutation.isPending || requestApprovalMutation.isPending}
        onSnooze={(payload) => snoozeMutation.mutate({ follow_up_id: snoozeState.followUp.id, ...payload })}
        onRequestApproval={() => requestApprovalMutation.mutate({ follow_up_id: snoozeState.followUp.id })}
      />

      {/* Reassign modal */}
      <ReassignModal
        open={!!reassignState}
        onOpenChange={(v) => { if (!v) setReassignState(null); }}
        users={assignableUsers}
        roleOptions={roleOptions}
        currentAssigneeId={reassignState?.followUp?.assigned_to_user_id}
        currentAssigneeRole={reassignState?.followUp?.assigned_to_role}
        busy={reassignMutation.isPending}
        onReassign={(target) => reassignMutation.mutate({ follow_up: reassignState.followUp, ...target })}
      />

      {/* Pin cap friction */}
      <AlertDialog open={!!pinWarn} onOpenChange={(v) => { if (!v) setPinWarn(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>This resident already has {PIN_CAP} pinned notes</AlertDialogTitle>
            <AlertDialogDescription>
              Pinning more than {PIN_CAP} notes can clutter the top of the feed. Unpin one first, or proceed anyway.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { createMutation.mutate(pinWarn); setPinWarn(null); }}>
              Pin anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete confirm */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this note?</AlertDialogTitle>
            <AlertDialogDescription>
              The note will be hidden from the feed. Open follow-ups on it will be cancelled. This is a soft delete.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteMutation.mutate({ note_id: deleteTarget.id })}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
