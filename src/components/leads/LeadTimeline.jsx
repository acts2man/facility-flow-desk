import React from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  ArrowRight, MessageSquare, PauseCircle, XCircle, Gavel, Flag,
  UserCheck, UserX, ShieldQuestion, Users, Activity,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { STAGE_MAP, REASON_LABELS, formatRelative } from "@/lib/assessmentPipeline";
import { useRoleLabelOverrides } from "@/hooks/useRoleLabelOverrides";
import { displayRoleFor } from "@/lib/permissions";

// Human-readable reason: prefer the catalog label, fall back to the raw code,
// and surface free-text "Other" detail when present.
function reasonText(ev) {
  if (ev.reason_code === "other" && ev.detail) return ev.detail;
  return REASON_LABELS[ev.reason_code] || ev.reason_code || ev.detail || null;
}

function stageLabel(key) {
  return STAGE_MAP[key]?.label || key;
}

// Map a LeadEvent to its icon, one-line summary and accent color. Unknown event
// types fall through to a sensible generic row so nothing is ever dropped.
function describe(ev) {
  switch (ev.event_type) {
    case "stage_change":
      return {
        Icon: ArrowRight,
        tone: "text-blue-600",
        title: (
          <>
            Moved <span className="font-medium">{stageLabel(ev.from_stage)}</span>
            {" → "}
            <span className="font-medium">{stageLabel(ev.to_stage)}</span>
          </>
        ),
      };
    case "working_update":
      return {
        Icon: MessageSquare,
        tone: "text-slate-600",
        title: "Working update",
        detail: ev.detail,
      };
    case "hold":
      return {
        Icon: PauseCircle,
        tone: "text-amber-600",
        title: "Put on hold",
        detail: reasonText(ev),
      };
    case "closed_lost":
      return {
        Icon: XCircle,
        tone: "text-red-600",
        title: "Closed – Lost",
        detail: reasonText(ev),
      };
    case "decision":
      return {
        Icon: Gavel,
        tone: "text-emerald-600",
        title: `Placement decision${ev.reason_code ? ` — ${(REASON_LABELS[ev.reason_code] || ev.reason_code).replace(/_/g, " ")}` : ""}`,
        detail: ev.detail,
      };
    case "flag": {
      const high = ev.severity === "high";
      return {
        Icon: Flag,
        tone: high ? "text-red-600" : "text-amber-600",
        title: `Flag${ev.severity ? ` — ${ev.severity}` : ""}`,
        detail: ev.detail,
      };
    }
    case "approval_requested":
      return { Icon: ShieldQuestion, tone: "text-blue-600", title: "Approval requested", detail: ev.detail };
    case "approval_granted":
      return { Icon: UserCheck, tone: "text-emerald-600", title: "Approval granted", detail: ev.detail };
    case "approval_denied":
      return { Icon: UserX, tone: "text-red-600", title: "Approval denied", detail: ev.detail };
    case "reassigned":
      return { Icon: Users, tone: "text-slate-600", title: "Reassigned", detail: ev.detail };
    default:
      return {
        Icon: Activity,
        tone: "text-muted-foreground",
        title: (ev.event_type || "Activity").replace(/_/g, " "),
        detail: ev.detail || reasonText(ev),
      };
  }
}

// Activity timeline for a lead. This is a pure ADD — LeadDetail does not query
// LeadEvent today. LeadEvent rows are stored/ordered newest-first by occurred_at;
// we pass the sort explicitly so the newest event is always on top regardless of
// backend defaults.
export default function LeadTimeline({ leadId }) {
  const { data: events = [], isLoading } = useQuery({
    queryKey: ["lead-events", leadId],
    queryFn: () => base44.entities.LeadEvent.filter({ lead_id: leadId }, "-occurred_at"),
    enabled: !!leadId,
  });

  // DISPLAY-ONLY per-user role label for the actor byline. One shared, cached
  // lookup for the whole timeline — never one per event row.
  const roleLabelOverrideFor = useRoleLabelOverrides({ enabled: !!leadId });

  return (
    <Card className="mt-4">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium text-muted-foreground">Activity Timeline</CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading activity…</p>
        ) : events.length === 0 ? (
          <p className="text-sm text-muted-foreground">No activity logged yet.</p>
        ) : (
          <ol className="space-y-3">
            {events.map((ev) => {
              const { Icon, tone, title, detail } = describe(ev);
              const when = ev.occurred_at || ev.created_date;
              // Activity byline. `actor_role` is a snake_case snapshot — render
              // it through the display-only label (per-user override first,
              // role label otherwise), never raw. With no role at all we still
              // show the raw actor id, exactly as before.
              const actorRoleLabel = displayRoleFor(ev.actor_role, roleLabelOverrideFor(ev.actor_user_id));
              const actor = actorRoleLabel || ev.actor_user_id;
              return (
                <li key={ev.id} className="flex gap-3">
                  <div className={`mt-0.5 shrink-0 ${tone}`}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-foreground">{title}</p>
                    {detail && <p className="text-sm text-muted-foreground whitespace-pre-wrap">{detail}</p>}
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {when ? format(new Date(when), "MMM d, yyyy h:mm a") : ""}
                      {when && actor ? " · " : ""}
                      {actor ? <span>{actorRoleLabel || String(actor).replace(/_/g, " ")}</span> : null}
                      {when ? <span className="opacity-60"> · {formatRelative(when)}</span> : null}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
