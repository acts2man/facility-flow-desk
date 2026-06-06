import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Clock, AlertTriangle, Pill, MessageSquare, Users, Pencil } from "lucide-react";
import { differenceInMinutes, formatDistanceToNow, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import HomeCard from "./HomeCard";
import MobileEmptyState from "../MobileEmptyState";

// Caregiver home screen.
// Cards (top to bottom):
//   1. Shift Status — TimeLog entity, active row = no clock_out_time.
//   2. Open Incidents — IncidentReport entity, filter by status.
//   3. Resident Alerts — ResidentAlert entity (filter is_active=true), scoped
//      to the caregiver's facility via Resident.assigned_facility_id.
//   4. Today's MAR — COMING SOON. No MAR entity exists.
//   5. Care Notes — entity exists but no "due" concept; coming soon.
//   6. Shift Brief / handoff — COMING SOON. No ShiftHandoff entity.
export default function CaregiverHome() {
  const { user, allowedFacilityIds = [], isAuthReady } = useAuth();
  const userEmail = user?.email;
  const userId = user?.id;

  // Caregiver's facility (first allowed). Used to scope alerts to their home.
  const facilityId = allowedFacilityIds[0] || null;

  // 1. Shift status. Gate on isAuthReady so the query doesn't fire under a
  // not-yet-resolved identity and cache an empty/wrong result.
  const { data: timeLogs = [], isLoading: tlLoading } = useQuery({
    queryKey: ["timelogs", userId],
    queryFn: () => base44.entities.TimeLog.list("-clock_in_time", 50),
    enabled: isAuthReady && !!userId,
  });
  const activeShift = useMemo(() => {
    return timeLogs.find(l =>
      !l.clock_out_time
      && (l.user_id === userId || l.email === userEmail || l.staff_email === userEmail),
    );
  }, [timeLogs, userId, userEmail]);
  const shiftElapsed = useMemo(() => {
    if (!activeShift?.clock_in_time) return null;
    try {
      const t = activeShift.clock_in_time;
      const dt = parseISO(t.endsWith("Z") ? t : `${t}Z`);
      const mins = differenceInMinutes(new Date(), dt);
      if (mins < 1) return "just clocked in";
      if (mins < 60) return `${mins} min`;
      const hours = Math.floor(mins / 60);
      const rem = mins - hours * 60;
      return rem === 0 ? `${hours}h` : `${hours}h ${rem}m`;
    } catch {
      return null;
    }
  }, [activeShift]);

  // 2. Open incidents (scoped to caregiver's facility)
  const { data: incidents = [], isLoading: incLoading } = useQuery({
    queryKey: ["incidents-open", facilityId],
    queryFn: () => base44.entities.IncidentReport.list("-reported_at", 200),
    enabled: isAuthReady,
  });
  const openIncidents = useMemo(() => {
    return incidents.filter(i => {
      const isOpen = !i.status || i.status === "open" || i.status === "pending" || i.status === "in_review";
      if (!isOpen) return false;
      if (facilityId && i.care_home_id) return i.care_home_id === facilityId;
      return true;
    });
  }, [incidents, facilityId]);

  // 3. Active resident alerts, scoped to caregiver's facility
  const { data: residentAlerts = [], isLoading: raLoading } = useQuery({
    queryKey: ["resident-alerts-active"],
    queryFn: () => base44.entities.ResidentAlert.filter({ is_active: true }),
    enabled: isAuthReady,
  });
  const { data: residents = [] } = useQuery({
    queryKey: ["residents"],
    queryFn: () => base44.entities.Resident.list(),
    enabled: isAuthReady,
  });
  const scopedResidentAlerts = useMemo(() => {
    if (!residentAlerts.length) return [];
    if (!facilityId) return residentAlerts;
    const residentToFacility = new Map(residents.map(r => [r.id, r.assigned_facility_id]));
    return residentAlerts.filter(a => residentToFacility.get(a.resident_id) === facilityId);
  }, [residentAlerts, residents, facilityId]);

  // Top 3 resident alerts by recency (created_date desc) — name + reason chip
  const topResidentAlerts = useMemo(() => {
    const residentMap = new Map(residents.map(r => [r.id, r]));
    return [...scopedResidentAlerts]
      .sort((a, b) => (b.created_date || "").localeCompare(a.created_date || ""))
      .slice(0, 3)
      .map(a => ({
        residentName: residentMap.get(a.resident_id)?.full_name
          || residentMap.get(a.resident_id)?.name
          || "Unknown resident",
        reason: a.alert_type || a.reason || a.note || "Alert",
      }));
  }, [scopedResidentAlerts, residents]);

  return (
    <div className="space-y-3">
      {/* 1. Shift status */}
      <HomeCard
        title="Shift Status"
        subtitle={activeShift ? "Clocked in" : "Off shift"}
        icon={Clock}
        tone={activeShift ? "default" : "warning"}
        to="/timelogs"
        loading={tlLoading}
      >
        {activeShift ? (
          <div>
            <p className="text-2xl font-bold text-foreground tabular-nums">{shiftElapsed || "—"}</p>
            <p className="text-xs text-muted-foreground mt-1">
              Started {activeShift.clock_in_time
                ? formatDistanceToNow(parseISO(activeShift.clock_in_time.endsWith("Z") ? activeShift.clock_in_time : `${activeShift.clock_in_time}Z`), { addSuffix: true })
                : "—"}
            </p>
          </div>
        ) : (
          <MobileEmptyState
            title="Not clocked in"
            subtitle="Tap to open the time clock."
            icon={Clock}
          />
        )}
      </HomeCard>

      {/* 2. Open incidents */}
      <HomeCard
        title="Open Incidents"
        subtitle="Pending follow-up"
        icon={AlertTriangle}
        tone={openIncidents.length > 0 ? "danger" : "default"}
        to="/?section=incidents"
        loading={incLoading}
      >
        {openIncidents.length > 0 ? (
          <p className="text-2xl font-bold text-foreground">{openIncidents.length}</p>
        ) : (
          <MobileEmptyState title="No open incidents" subtitle="You're all caught up." />
        )}
      </HomeCard>

      {/* 3. Resident alerts */}
      <HomeCard
        title="Residents Requiring Attention"
        subtitle="Active alerts"
        icon={Users}
        tone={scopedResidentAlerts.length > 0 ? "warning" : "default"}
        to="/?section=residents"
        loading={raLoading}
      >
        {scopedResidentAlerts.length > 0 ? (
          <>
            <p className="text-2xl font-bold text-foreground">{scopedResidentAlerts.length}</p>
            <ul className="mt-2 space-y-1">
              {topResidentAlerts.map((a, idx) => (
                <li key={idx} className="text-xs text-foreground/80 flex items-center gap-2">
                  <span className="truncate flex-1">{a.residentName}</span>
                  <span className="text-[10px] uppercase tracking-wider text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">
                    {a.reason}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <MobileEmptyState title="No active alerts" subtitle="All residents stable." />
        )}
      </HomeCard>

      {/* 4. Today's MAR — coming soon */}
      <HomeCard title="Today's MAR" subtitle="Medication administration" icon={Pill}>
        <MobileEmptyState
          tone="comingSoon"
          icon={Pill}
          title="MAR not yet wired"
          subtitle="The Medication Administration Record entity is not in the system yet. Coming in a later phase."
        />
      </HomeCard>

      {/* 5. Care notes — coming soon (no "due" concept) */}
      <HomeCard title="Care Notes" subtitle="Recent activity" icon={Pencil} to="/?section=daily">
        <MobileEmptyState
          tone="comingSoon"
          icon={Pencil}
          title="Care-note summary coming soon"
          subtitle="Today's-notes-due counter will land alongside the dedicated mobile compose screen."
        />
      </HomeCard>

      {/* 6. Shift brief / handoff — coming soon */}
      <HomeCard title="Shift Brief" subtitle="Last handoff notes" icon={MessageSquare}>
        <MobileEmptyState
          tone="comingSoon"
          icon={MessageSquare}
          title="Handoff entity not in system yet"
          subtitle="Shift-brief / handoff records will land in a later phase."
        />
      </HomeCard>
    </div>
  );
}
