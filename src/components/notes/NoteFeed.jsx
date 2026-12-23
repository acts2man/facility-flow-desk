import React, { useMemo, useRef, useEffect } from "react";
import { NOTE_TYPE_CONFIG } from "./noteTypeConfig";
import NoteCard from "./NoteCard";

/**
 * The note feed: a filter row plus the list of notes (pinned first, then reverse
 * chronological). Each note may carry a follow-up (looked up from followUpsByNote).
 */
export default function NoteFeed({
  notes, followUpsByNote, userMap, visibleTypes, filterType, onFilterChange,
  canDeleteNote, onOpenFollowUp, onDeleteNote, focusNoteId,
  canEditNote, editingNoteId, savingEdit, onStartEditNote, onCancelEditNote, onSaveEditNote,
  onAddFollowUp, addingFollowUp, roleLabelFor, onTogglePin, togglingPinId,
  canDecideSnooze = () => false, onDecideSnooze, decidingSnoozeId = null,
}) {
  const focusRef = useRef(null);

  useEffect(() => {
    if (focusNoteId && focusRef.current) {
      focusRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [focusNoteId, notes]);

  const sorted = useMemo(() => {
    const filtered = filterType === "all"
      ? notes
      : notes.filter(n => n.note_type === filterType);
    return [...filtered].sort((a, b) => {
      if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
      return new Date(b.created_date || 0) - new Date(a.created_date || 0);
    });
  }, [notes, filterType]);

  return (
    <div className="space-y-3">
      {/* Filter row */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="text-xs text-muted-foreground mr-1">Showing:</span>
        <button
          type="button"
          onClick={() => onFilterChange("all")}
          className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${filterType === "all" ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border hover:bg-accent"}`}
        >
          All visible
        </button>
        {visibleTypes.map(t => {
          const cfg = NOTE_TYPE_CONFIG[t];
          const active = filterType === t;
          return (
            <button
              key={t}
              type="button"
              onClick={() => onFilterChange(t)}
              className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${active ? cfg.color + " ring-1 ring-current" : "bg-background text-muted-foreground border-border hover:bg-accent"}`}
            >
              {cfg.label}
            </button>
          );
        })}
      </div>

      {sorted.length === 0 ? (
        <div className="text-center py-10 text-muted-foreground text-sm border border-dashed rounded-lg">
          No notes to show.
        </div>
      ) : (
        <div className="space-y-2">
          {sorted.map(note => (
            <NoteCard
              key={note.id}
              note={note}
              followUp={followUpsByNote[note.id] || null}
              userMap={userMap}
              roleLabelFor={roleLabelFor}
              canDelete={canDeleteNote(note)}
              canEdit={canEditNote(note)}
              isEditing={editingNoteId === note.id}
              savingEdit={savingEdit}
              onOpenFollowUp={onOpenFollowUp}
              onDelete={onDeleteNote}
              onStartEdit={onStartEditNote}
              onCancelEdit={onCancelEditNote}
              onSaveEdit={onSaveEditNote}
              onAddFollowUp={onAddFollowUp}
              addingFollowUp={addingFollowUp}
              onTogglePin={onTogglePin}
              togglingPin={togglingPinId === note.id}
              canDecideSnooze={canDecideSnooze}
              onDecideSnooze={onDecideSnooze}
              decidingSnoozeId={decidingSnoozeId}
              highlighted={focusNoteId === note.id}
              scrollRef={focusNoteId === note.id ? focusRef : null}
            />
          ))}
        </div>
      )}
    </div>
  );
}
