import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, Link } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Bell, ChevronRight, RotateCcw } from "lucide-react";
import { NOTE_TYPE_CONFIG } from "@/components/notes/noteTypeConfig";

/**
 * "My Follow-ups" dashboard widget. Shows the current user's top 5 open
 * follow-ups, sorted overdue (most overdue first) -> due today -> upcoming.
 * Rendered only on the dashboards listed in the spec (caller controls placement).
 */
function ptToday() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

function daysBetween(dueStr, todayStr) {
  // positive = upcoming (days until), negative = overdue (days past)
  const due = new Date(dueStr + "T00:00:00");
  const today = new Date(todayStr + "T00:00:00");
  return Math.round((due - today) / 86400000);
}

function urgency(dueStr, todayStr) {
  const d = daysBetween(dueStr, todayStr);
  if (d < 0) return { kind: "overdue", label: `${Math.abs(d)}d overdue`, border: "border-l-red-500", rank: 0, sortKey: d };
  if (d === 0) return { kind: "today", label: "Due today", border: "border-l-amber-500", rank: 1, sortKey: 0 };
  return { kind: "upcoming", label: `Due in ${d}d`, border: "border-l-slate-300", rank: 2, sortKey: d };
}

export default function MyFollowUpsWidget() {
  const navigate = useNavigate();
  const { actualUser } = useAuth();
  const userId = actualUser?.id;
  const today = ptToday();

  const { data: followUps = [] } = useQuery({
    queryKey: ["my-followups", userId],
    queryFn: () => base44.entities.NoteFollowUp.filter({ assigned_to_user_id: userId, status: "open" }, "due_date", 200),
    enabled: !!userId,
  });

  const activeFollowUps = useMemo(() => followUps.filter(f => !f.deleted_at), [followUps]);

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
    enabled: activeFollowUps.length > 0,
  });
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: activeFollowUps.length > 0,
  });

  // Fetch the parent notes for excerpt + author.
  const noteIds = useMemo(() => [...new Set(activeFollowUps.map(f => f.note_id).filter(Boolean))], [activeFollowUps]);
  const { data: notes = [] } = useQuery({
    queryKey: ["my-followup-notes", noteIds.join(",")],
    queryFn: async () => {
      const results = await Promise.all(noteIds.map(id => base44.entities.ResidentNote.filter({ id }).then(r => r[0]).catch(() => null)));
      return results.filter(Boolean);
    },
    enabled: noteIds.length > 0,
  });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const noteMap = useMemo(() => Object.fromEntries(notes.map(n => [n.id, n])), [notes]);

  const rows = useMemo(() => {
    return activeFollowUps
      .map(f => {
        const u = urgency(f.due_date, today);
        const resident = residentMap[f.resident_id];
        const note = noteMap[f.note_id];
        const facility = resident ? facilityMap[resident.assigned_facility_id] : null;
        return { f, u, resident, note, facility };
      })
      .sort((a, b) => (a.u.rank - b.u.rank) || (a.u.sortKey - b.u.sortKey));
  }, [activeFollowUps, today, residentMap, noteMap, facilityMap]);

  const overdueCount = rows.filter(r => r.u.kind === "overdue").length;
  const top = rows.slice(0, 5);

  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-primary" />
            <h3 className="text-sm font-semibold">My Follow-ups</h3>
            {overdueCount > 0 && (
              <Badge className="bg-red-100 text-red-700 border-0 text-xs">{overdueCount} overdue</Badge>
            )}
          </div>
          {rows.length > 0 && (
            <Link to="/my-followups" className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5">
              View all ({rows.length}) <ChevronRight className="w-3 h-3" />
            </Link>
          )}
        </div>

        {top.length === 0 ? (
          <p className="text-xs text-muted-foreground py-4 text-center">No open follow-ups. You're all caught up.</p>
        ) : (
          <div className="space-y-2">
            {top.map(({ f, u, resident, note, facility }) => {
              const cfg = note ? (NOTE_TYPE_CONFIG[note.note_type] || NOTE_TYPE_CONFIG.care) : NOTE_TYPE_CONFIG.care;
              const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown resident";
              const facilityLabel = facility?.name ? facility.name.replace(/^#\d+\s*/, "").trim() : null;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => navigate(`/residents/${f.resident_id}?tab=notes&note=${f.note_id}`)}
                  className={`w-full text-left border-l-4 ${u.border} bg-card hover:bg-accent rounded-r-md border border-l-4 px-3 py-2 transition-colors`}
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${u.kind === "overdue" ? "bg-red-100 text-red-700" : u.kind === "today" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-600"}`}>
                      {u.label}
                    </span>
                    <Badge variant="outline" className={`text-[10px] ${cfg.color}`}>{cfg.label}</Badge>
                    {(f.snooze_count || 0) > 0 && (
                      <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-700 border-amber-200">
                        <RotateCcw className="w-2.5 h-2.5 mr-0.5" />{f.snooze_count}
                      </Badge>
                    )}
                    <span className="text-xs font-medium text-foreground">{residentName}</span>
                  </div>
                  {note?.body && <p className="text-xs text-muted-foreground mt-1 line-clamp-1">{note.body}</p>}
                  <p className="text-[10px] text-muted-foreground mt-0.5">
                    {note?.author_role ? `From ${note.author_role}` : ""}{facilityLabel ? ` · ${facilityLabel}` : ""}
                  </p>
                </button>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
