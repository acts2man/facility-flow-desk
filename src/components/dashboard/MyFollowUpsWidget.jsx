import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, Link } from "react-router-dom";
import { useMyOpenFollowUps } from "@/hooks/useFollowUpAssignment";
import { groupFollowUpsBySection } from "@/lib/followUpAssignment";
import FollowUpSectionHeading from "@/components/dashboard/FollowUpSectionHeading";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Bell, ChevronRight, RotateCcw } from "lucide-react";
import { format, parseISO } from "date-fns";
import { NOTE_TYPE_CONFIG } from "@/components/notes/noteTypeConfig";
import { useRoleLabelOverrides } from "@/hooks/useRoleLabelOverrides";
import { displayRoleFor } from "@/lib/permissions";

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

export default function MyFollowUpsWidget({ showTransfers = false }) {
  const navigate = useNavigate();
  const today = ptToday();

  // Open follow-ups assigned to me directly OR to any functional role I hold.
  const { followUps: activeFollowUps, userId, primaryRole, additionalRoles } = useMyOpenFollowUps({ limit: 200 });

  // Pending intercompany transfers (only when showTransfers). Reuses the EXACT
  // query keys/patterns from IntercompanyTransfers.jsx so the cache is shared.
  const { data: transfers = [] } = useQuery({
    queryKey: ["intercompany-transfers"],
    queryFn: () => base44.entities.IntercompanyTransfer.list("-created_at", 500),
    staleTime: 15000,
    enabled: showTransfers,
  });
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "all"],
    queryFn: () => base44.entities.LLC.list("name", 200),
    staleTime: 60000,
    enabled: showTransfers,
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
    // Existing gate preserved; also enable when we need resident names for transfers.
    enabled: activeFollowUps.length > 0 || showTransfers,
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

  // DISPLAY-ONLY per-user role label for the "From <role>" byline. One shared,
  // cached lookup for the whole widget — never one per follow-up row.
  const roleLabelOverrideFor = useRoleLabelOverrides();

  const residentMap = useMemo(() => Object.fromEntries(residents.map(r => [r.id, r])), [residents]);
  const facilityMap = useMemo(() => Object.fromEntries(facilities.map(f => [f.id, f])), [facilities]);
  const noteMap = useMemo(() => Object.fromEntries(notes.map(n => [n.id, n])), [notes]);

  // Name/LLC resolvers — same resolution IntercompanyTransfers.jsx uses.
  const llcName = useMemo(() => {
    const m = {};
    for (const l of llcs) m[l.llc_id] = l.name || l.llc_id;
    return (code) => m[code] || code || "—";
  }, [llcs]);
  const residentName = useMemo(() => {
    return (id) => {
      const r = residentMap[id];
      return r ? (`${r.first_name || ""} ${r.last_name || ""}`.trim() || id) : "—";
    };
  }, [residentMap]);

  // Pending transfers, sorted by expected_by ascending (nulls last), then created_at.
  const pendingTransfers = useMemo(() => {
    if (!showTransfers) return [];
    return transfers
      .filter(t => t.status === "pending" || t.status === "in_transit")
      .sort((a, b) => {
        const ae = a.expected_by || "";
        const be = b.expected_by || "";
        if (ae && be) { if (ae !== be) return ae < be ? -1 : 1; }
        else if (ae) return -1;
        else if (be) return 1;
        const ac = a.created_at || "";
        const bc = b.created_at || "";
        return ac < bc ? -1 : ac > bc ? 1 : 0;
      });
  }, [showTransfers, transfers]);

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

  // Group rows into ordered sections (Assigned to me → primary role → backup
  // roles), then cap the widget to 5 follow-up rows TOTAL across sections while
  // preserving section order. Each capped section carries `total` (its full,
  // uncapped size) so the heading reflects the true bucket size; "View all (n)"
  // above still reflects the true grand total (rows.length).
  const CAP = 5;
  const sections = useMemo(
    () => groupFollowUpsBySection(rows, { userId, primaryRole, additionalRoles, getFollowUp: (r) => r.f }),
    [rows, userId, primaryRole, additionalRoles],
  );
  const cappedSections = useMemo(() => {
    const out = [];
    let used = 0;
    for (const s of sections) {
      if (used >= CAP) break;
      const take = s.items.slice(0, CAP - used);
      if (take.length) { out.push({ ...s, items: take, total: s.items.length }); used += take.length; }
    }
    return out;
  }, [sections]);
  const cappedRows = useMemo(() => cappedSections.flatMap(s => s.items), [cappedSections]);
  // Only show section headings once a role section is present; a lone
  // "Assigned to me" section renders flat (keeps the compact widget clean).
  const showHeadings = cappedSections.some(s => s.role != null);

  const topTransfers = pendingTransfers.slice(0, 5);
  const hasTransfers = topTransfers.length > 0;
  const showEmpty = cappedRows.length === 0 && !hasTransfers;

  // Single follow-up row (shared by the flat and grouped renders).
  const renderRow = ({ f, u, resident, note, facility }) => {
    const cfg = note ? (NOTE_TYPE_CONFIG[note.note_type] || NOTE_TYPE_CONFIG.care) : NOTE_TYPE_CONFIG.care;
    const residentLabel = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown resident";
    const facilityLabel = facility?.name ? facility.name.replace(/^#\d+\s*/, "").trim() : null;
    // `author_role` is a snake_case snapshot — always rendered through the
    // display-only label (per-user override first, role label otherwise).
    const authorRoleLabel = displayRoleFor(note?.author_role, roleLabelOverrideFor(note?.author_user_id));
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
          <span className="text-xs font-medium text-foreground">{residentLabel}</span>
        </div>
        {note?.body && <p className="text-xs text-muted-foreground mt-1 line-clamp-1">{note.body}</p>}
        <p className="text-[10px] text-muted-foreground mt-0.5">
          {authorRoleLabel ? `From ${authorRoleLabel}` : ""}{facilityLabel ? ` · ${facilityLabel}` : ""}
        </p>
      </button>
    );
  };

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
            {hasTransfers && (
              <Badge className="bg-amber-100 text-amber-700 border-0 text-xs">{pendingTransfers.length} pending transfer{pendingTransfers.length === 1 ? "" : "s"}</Badge>
            )}
          </div>
          {rows.length > 0 && (
            <Link to="/my-followups" className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5">
              View all ({rows.length}) <ChevronRight className="w-3 h-3" />
            </Link>
          )}
        </div>

        {showEmpty ? (
          <p className="text-xs text-muted-foreground py-4 text-center">No open follow-ups. You're all caught up.</p>
        ) : (
          <div className="space-y-2">
            {topTransfers.map(t => (
              <button
                key={`ict-${t.id}`}
                type="button"
                onClick={() => navigate("/intercompany-transfers")}
                className="w-full text-left border-l-4 border-l-amber-500 bg-card hover:bg-accent rounded-r-md border border-l-4 px-3 py-2 transition-colors"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">
                    {t.status === "in_transit" ? "In Transit" : "Pending"}
                  </span>
                  <span className="text-xs font-medium text-foreground">{residentName(t.resident_id)}</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1 line-clamp-1">
                  {`${llcName(t.from_llc_id)} → ${llcName(t.to_llc_id)} · $${Number(t.amount || 0).toFixed(2)}`}
                </p>
                <p className="text-[10px] text-muted-foreground mt-0.5">
                  {`Expected ${t.expected_by ? format(parseISO(t.expected_by), "MMM d, yyyy") : "—"}${t.reference ? " · " + t.reference : ""}`}
                </p>
              </button>
            ))}
            {showHeadings
              ? cappedSections.map(section => (
                  <div key={section.key} className="space-y-2">
                    <FollowUpSectionHeading
                      label={section.label}
                      count={section.total}
                      isBackup={section.isBackup}
                      isRole={section.role != null}
                    />
                    {section.items.map(renderRow)}
                  </div>
                ))
              : cappedRows.map(renderRow)}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
