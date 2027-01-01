import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Stethoscope, MessageSquare, Lock } from "lucide-react";
import { format } from "date-fns";
import { base44 } from "@/api/base44Client";
import MobileEmptyState from "@/components/mobile/MobileEmptyState";
import MobileListSkeleton from "@/components/mobile/MobileListSkeleton";
import { MobileChip, MobileChipRow } from "@/components/mobile/MobileChip";
import CareNoteComposer from "../CareNoteComposer";

import { usePersonLabel } from "@/hooks/usePersonLabel";
// Resident detail Notes tab — mobile.
// Acts as the Timeline (chronological CareNote feed) AND the compose entry
// point. Tap "Add note" to open the bottom-sheet composer.

const TYPE_CONFIG = {
  care:          { label: "Care",          chip: "bg-blue-50 text-blue-700 border-blue-200",     icon: Stethoscope },
  communication: { label: "Communication", chip: "bg-purple-50 text-purple-700 border-purple-200", icon: MessageSquare },
  internal:      { label: "Internal",      chip: "bg-gray-100 text-gray-600 border-gray-200",    icon: Lock },
};

export default function NotesTab({ resident }) {
  const who = usePersonLabel();
  const residentId = resident?.id;
  const [composerOpen, setComposerOpen] = useState(false);
  const [filter, setFilter] = useState("all");

  const { data: notes = [], isLoading } = useQuery({
    queryKey: ["care-notes", residentId],
    queryFn: () => base44.entities.CareNote.filter({ resident_id: residentId }, "-created_date"),
    enabled: !!residentId,
  });

  const filtered = useMemo(
    () => (filter === "all" ? notes : notes.filter(n => n.note_type === filter)),
    [notes, filter],
  );

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <MobileChipRow>
            {["all", "care", "communication", "internal"].map(key => (
              <MobileChip key={key} active={filter === key} onClick={() => setFilter(key)}>
                {key === "all" ? "All" : TYPE_CONFIG[key]?.label}
              </MobileChip>
            ))}
          </MobileChipRow>
        </div>
        <button
          type="button"
          onClick={() => setComposerOpen(true)}
          className="h-10 px-3 rounded-md bg-primary text-primary-foreground text-xs font-medium inline-flex items-center gap-1.5"
        >
          <Plus className="w-3.5 h-3.5" />
          Add note
        </button>
      </div>

      {isLoading ? (
        <MobileListSkeleton rows={3} />
      ) : filtered.length === 0 ? (
        <div className="bg-card border border-border rounded-xl p-6">
          <MobileEmptyState
            title="No notes yet"
            subtitle="Tap Add note above to dictate or type the first one."
          />
        </div>
      ) : (
        <ul className="space-y-2">
          {filtered.map(note => {
            const cfg = TYPE_CONFIG[note.note_type] || TYPE_CONFIG.care;
            const Icon = cfg.icon;
            return (
              <li key={note.id} className="bg-card border border-border rounded-xl p-3">
                <div className="flex items-start gap-3">
                  <div className={`mt-0.5 p-1.5 rounded-md border ${cfg.chip}`}>
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className={`text-[10px] uppercase tracking-wider border rounded px-1.5 py-0.5 ${cfg.chip}`}>
                        {cfg.label}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {note.created_date ? format(new Date(note.created_date), "MMM d, h:mm a") : "—"}
                      </span>
                      {note.created_by ? (
                        <span className="text-[11px] text-muted-foreground">· {who(note.created_by)}</span>
                      ) : null}
                    </div>
                    <p className="text-sm text-foreground whitespace-pre-wrap">{note.note_text}</p>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <CareNoteComposer
        open={composerOpen}
        onOpenChange={setComposerOpen}
        residentId={residentId}
        residentName={resident?.full_name || `${resident?.first_name || ""} ${resident?.last_name || ""}`.trim()}
      />
    </div>
  );
}
