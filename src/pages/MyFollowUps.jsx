import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useMyOpenFollowUps } from "@/hooks/useFollowUpAssignment";
import { groupFollowUpsBySection } from "@/lib/followUpAssignment";
import FollowUpSectionHeading from "@/components/dashboard/FollowUpSectionHeading";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { RotateCcw } from "lucide-react";
import { NOTE_TYPE_CONFIG } from "@/components/notes/noteTypeConfig";

function ptToday() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}
function daysBetween(dueStr, todayStr) {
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

/** Full-page list of all the current user's open follow-ups. */
export default function MyFollowUps() {
  const navigate = useNavigate();
  const today = ptToday();

  // Open follow-ups assigned to me directly OR to any functional role I hold.
  const { followUps: active, isLoading, userId, primaryRole, additionalRoles } = useMyOpenFollowUps({ limit: 1000 });

  const { data: residents = [] } = useQuery({ queryKey: ["residents", "all"], queryFn: () => base44.entities.Resident.list(), enabled: active.length > 0 });
  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"], queryFn: () => base44.entities.Facility.list(), enabled: active.length > 0 });
  const noteIds = useMemo(() => [...new Set(active.map(f => f.note_id).filter(Boolean))], [active]);
  const { data: notes = [] } = useQuery({
    queryKey: ["my-followups-all-notes", noteIds.join(",")],
    queryFn: async () => {
      const r = await Promise.all(noteIds.map(id => base44.entities.ResidentNote.filter({ id }).then(x => x[0]).catch(() => null)));
      return r.filter(Boolean);
    },
    enabled: noteIds.length > 0,
  });

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const noteMap = useMemo(() => Object.fromEntries(notes.map(n => [n.id, n])), [notes]);

  const rows = useMemo(() => active
    .map(f => {
      const u = urgency(f.due_date, today);
      const resident = residentMap[f.resident_id];
      const note = noteMap[f.note_id];
      const facility = resident ? facilityMap[resident.assigned_facility_id] : null;
      return { f, u, resident, note, facility };
    })
    .sort((a, b) => (a.u.rank - b.u.rank) || (a.u.sortKey - b.u.sortKey)),
    [active, today, residentMap, noteMap, facilityMap]);

  // Group into ordered sections (Assigned to me → primary role → backup roles).
  // The full page always shows headings, even when there is a single section.
  const sections = useMemo(
    () => groupFollowUpsBySection(rows, { userId, primaryRole, additionalRoles, getFollowUp: (r) => r.f }),
    [rows, userId, primaryRole, additionalRoles],
  );

  const renderRow = ({ f, u, resident, note, facility }) => {
    const cfg = note ? (NOTE_TYPE_CONFIG[note.note_type] || NOTE_TYPE_CONFIG.care) : NOTE_TYPE_CONFIG.care;
    const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown resident";
    const facilityLabel = facility?.name ? facility.name.replace(/^#\d+\s*/, "").trim() : null;
    return (
      <button
        key={f.id}
        type="button"
        onClick={() => navigate(`/residents/${f.resident_id}?tab=notes&note=${f.note_id}`)}
        className={`w-full text-left border border-l-4 ${u.border} bg-card hover:bg-accent rounded-r-md px-4 py-3 transition-colors`}
      >
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`text-[11px] font-semibold px-1.5 py-0.5 rounded ${u.kind === "overdue" ? "bg-red-100 text-red-700" : u.kind === "today" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-600"}`}>
            {u.label}
          </span>
          <Badge variant="outline" className={`text-[11px] ${cfg.color}`}>{cfg.label}</Badge>
          {(f.snooze_count || 0) > 0 && (
            <Badge variant="outline" className="text-[11px] bg-amber-50 text-amber-700 border-amber-200">
              <RotateCcw className="w-3 h-3 mr-0.5" />{f.snooze_count} snooze{f.snooze_count > 1 ? "s" : ""}
            </Badge>
          )}
          <span className="text-sm font-medium text-foreground">{residentName}</span>
          {facilityLabel && <span className="text-xs text-muted-foreground">· {facilityLabel}</span>}
        </div>
        {note?.body && <p className="text-sm text-muted-foreground mt-1 line-clamp-2">{note.body}</p>}
      </button>
    );
  };

  return (
    <div>
      <PageHeader title="My Follow-ups" description="All open follow-ups assigned to you or a role you cover" />
      {isLoading ? (
        <div className="flex justify-center py-16"><div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" /></div>
      ) : rows.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-sm text-muted-foreground">No open follow-ups assigned to you.</CardContent></Card>
      ) : (
        <div className="space-y-6">
          {sections.map(section => (
            <div key={section.key} className="space-y-2">
              <FollowUpSectionHeading
                label={section.label}
                count={section.items.length}
                isBackup={section.isBackup}
                isRole={section.role != null}
              />
              {section.items.map(renderRow)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
