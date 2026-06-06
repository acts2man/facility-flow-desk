import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bed, Kanban, CalendarCheck2, Target, AlertTriangle } from "lucide-react";
import { addDays, differenceInDays, isBefore, parseISO } from "date-fns";
import { base44 } from "@/api/base44Client";
import { useOccupancyData } from "@/hooks/useOccupancyData";
import HomeCard from "./HomeCard";
import MobileEmptyState from "../MobileEmptyState";

// Placement Agent / Resident Services Coordinator home screen.
// Cards:
//   1. Open Beds (PRIMARY) — derived from useOccupancyData()
//   2. New Leads (last 7 days) — Lead entity, created_date filter
//   3. Scheduled Move-Ins (next 7 days) — Lead scheduled_move_in field
//   4. Matching Suggestions — COMING SOON. matchingEngine.js is pure logic;
//      counting "suggestions" needs a queue / pending-match concept that
//      doesn't exist yet as a stored entity.
//   5. Backfill Alerts — BackfillPlan w/ expected_vacancy_date within 7 days
//   6. Assessments Due — COMING SOON. No "due" concept on AssessmentSchedule.
export default function PlacementHome() {
  const { vacantBeds, totalBeds, facilities, isLoading: occLoading } = useOccupancyData();

  // 2. New leads (last 7 days)
  const { data: leads = [], isLoading: leadsLoading } = useQuery({
    queryKey: ["leads"],
    queryFn: () => base44.entities.Lead.list("-created_date", 500),
  });
  const newLeadsRecent = useMemo(() => {
    const cutoff = addDays(new Date(), -7);
    return leads.filter(l => {
      if (!l.created_date) return false;
      try {
        return !isBefore(parseISO(l.created_date), cutoff);
      } catch {
        return false;
      }
    });
  }, [leads]);
  const topNewLeads = useMemo(() => newLeadsRecent.slice(0, 3), [newLeadsRecent]);

  // 3. Scheduled move-ins (next 7 days)
  const upcomingMoveIns = useMemo(() => {
    const cutoff = addDays(new Date(), 7);
    return leads.filter(l => {
      if (!l.scheduled_move_in) return false;
      try {
        const d = parseISO(l.scheduled_move_in);
        return !isBefore(d, new Date()) && isBefore(d, cutoff);
      } catch {
        return false;
      }
    });
  }, [leads]);

  // 5. Backfill alerts
  const { data: backfillPlans = [], isLoading: bfLoading } = useQuery({
    queryKey: ["backfill-plans"],
    queryFn: () => base44.entities.BackfillPlan.list("-created_date", 500),
  });
  const openBackfills = useMemo(() => {
    return backfillPlans.filter(bp => {
      if (bp.status === "completed" || bp.status === "cancelled") return false;
      if (!bp.expected_vacancy_date) return false;
      try {
        const days = differenceInDays(parseISO(bp.expected_vacancy_date), new Date());
        return days >= 0 && days <= 7;
      } catch {
        return false;
      }
    });
  }, [backfillPlans]);

  return (
    <div className="space-y-3">
      {/* 1. Open beds — primary */}
      <HomeCard
        title="Open Beds"
        subtitle={facilities.length > 0 ? `Across ${facilities.length} facilit${facilities.length === 1 ? "y" : "ies"}` : ""}
        icon={Bed}
        to="/occupancy"
        loading={occLoading}
      >
        <p className="text-4xl font-bold text-foreground tabular-nums">{vacantBeds}</p>
        <p className="text-xs text-muted-foreground mt-1">{totalBeds} total beds</p>
      </HomeCard>

      {/* 2. New leads */}
      <HomeCard
        title="New Leads"
        subtitle="Last 7 days"
        icon={Kanban}
        to="/pipeline"
        loading={leadsLoading}
      >
        {newLeadsRecent.length > 0 ? (
          <>
            <p className="text-2xl font-bold text-foreground">{newLeadsRecent.length}</p>
            <ul className="mt-2 space-y-1">
              {topNewLeads.map(l => (
                <li key={l.id} className="text-xs text-foreground/80 flex items-center gap-2">
                  <span className="flex-1 truncate">{l.full_name || l.resident_name || "Unnamed lead"}</span>
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground bg-muted px-1.5 py-0.5 rounded">
                    {l.status || l.source || "new"}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <MobileEmptyState title="No new leads" subtitle="In the last 7 days." />
        )}
      </HomeCard>

      {/* 3. Scheduled move-ins */}
      <HomeCard
        title="Scheduled Move-Ins"
        subtitle="Next 7 days"
        icon={CalendarCheck2}
        to="/pending-activations"
        loading={leadsLoading}
      >
        {upcomingMoveIns.length > 0 ? (
          <p className="text-2xl font-bold text-foreground">{upcomingMoveIns.length}</p>
        ) : (
          <MobileEmptyState title="No scheduled move-ins" />
        )}
      </HomeCard>

      {/* 4. Matching suggestions — coming soon */}
      <HomeCard title="Matching Suggestions" subtitle="Ready to review" icon={Target} to="/facility-matching">
        <MobileEmptyState
          tone="comingSoon"
          icon={Target}
          title="Suggestion queue coming soon"
          subtitle="Matches today are computed on demand; a stored ready-to-review queue lands in a later phase."
        />
      </HomeCard>

      {/* 5. Backfill alerts */}
      <HomeCard
        title="Backfill Alerts"
        subtitle="Vacancies within 7 days"
        icon={AlertTriangle}
        tone={openBackfills.length > 0 ? "warning" : "default"}
        to="/backfill"
        loading={bfLoading}
      >
        {openBackfills.length > 0 ? (
          <p className="text-2xl font-bold text-foreground">{openBackfills.length}</p>
        ) : (
          <MobileEmptyState title="No upcoming vacancies" />
        )}
      </HomeCard>

      {/* 6. Assessments due — coming soon */}
      <HomeCard title="Assessments" subtitle="Awaiting action" icon={CalendarCheck2}>
        <MobileEmptyState
          tone="comingSoon"
          icon={CalendarCheck2}
          title="Due / overdue not yet modeled"
          subtitle="AssessmentSchedule has scheduled / completed states but no SLA field. Coming in Phase 4."
        />
      </HomeCard>
    </div>
  );
}
