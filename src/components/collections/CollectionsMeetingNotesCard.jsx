import React from "react";
import { useQuery } from "@tanstack/react-query";
import { filterAll } from "@/lib/paginatedFetch";
import { safeFormat } from "@/lib/financeUtils";
import { isMeetingNote, MEETING_NOTE_PREFIX } from "@/lib/collectionsReview";

/**
 * Notes typed in the Collections Review meeting for this resident (saved as
 * Billing - Collections notes that start with MEETING_NOTE_PREFIX). Read-only
 * here; they also show on the resident's Notes tab. Hidden when there are none.
 */
export default function CollectionsMeetingNotesCard({ residentId }) {
  const q = useQuery({
    queryKey: ["collections-meeting-notes", residentId],
    enabled: !!residentId,
    queryFn: () => filterAll("ResidentNote", { resident_id: residentId, note_type: "billing_collections" }, "-created_date"),
  });
  const notes = (q.data || []).filter(n => isMeetingNote(n) && !n.deleted_at);
  if (notes.length === 0) return null;
  return (
    <div className="rounded-md border bg-card p-3 text-xs space-y-1" data-testid="collections-meeting-notes">
      <p className="font-semibold text-sm">Collections meeting notes</p>
      {notes.map(n => (
        <div key={n.id} className="rounded bg-muted/40 px-2 py-1 whitespace-pre-wrap break-words">
          <span className="text-muted-foreground">{safeFormat(n.created_at || n.created_date)}: </span>
          {String(n.body || "").slice(MEETING_NOTE_PREFIX.length)}
        </div>
      ))}
    </div>
  );
}
