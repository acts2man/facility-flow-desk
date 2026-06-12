import React from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CheckCircle2, Circle, AlertTriangle } from "lucide-react";
import { computeIntakeChecklist } from "@/lib/computeIntakeChecklist";

/**
 * IntakeChecklistSection
 *
 * Per-resident intake checklist, driven by the shared computeIntakeChecklist
 * engine. The `track` prop selects which engine track to render:
 *   - "compliance" (default) — Compliance tab: insurance / PCP / wrap packet / income.
 *   - "billing"             — Billing tab: profile / secondary / auth / rate / contact.
 *
 * Compliance items deep-link to the relevant resident tab via the `?tab=`
 * convention (ResidentDetail reads the active tab from that search param, as do
 * AlertCenter action_urls). Billing items render as plain status rows — the
 * user is already on the Billing tab, so no deep-link is needed.
 */
const TRACK_TITLES = {
  compliance: "Intake checklist",
  billing: "Billing checklist",
};

export default function IntakeChecklistSection({ residentId, track = "compliance" }) {
  const navigate = useNavigate();
  const title = TRACK_TITLES[track] || TRACK_TITLES.compliance;

  const { data: resident, isLoading: rLoading } = useQuery({
    queryKey: ["residents", "by-id", residentId],
    queryFn: () => base44.entities.Resident.get(residentId),
    enabled: !!residentId,
    staleTime: 30000,
  });

  const { data: profiles = [], isLoading: pLoading } = useQuery({
    queryKey: ["billing-profiles", residentId],
    queryFn: () => base44.entities.BillingProfile.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 30000,
  });

  const { data: aliases = [], isLoading: aLoading } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias"),
    staleTime: 60000,
  });

  const { data: insurancePolicies = [], isLoading: iLoading } = useQuery({
    queryKey: ["insurance-policies", residentId],
    queryFn: () => base44.entities.InsurancePolicy.filter({ resident_id: residentId }),
    enabled: !!residentId,
    staleTime: 30000,
  });

  const isLoading = rLoading || pLoading || aLoading || iLoading;

  if (isLoading) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{title}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex justify-center py-4">
            <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        </CardContent>
      </Card>
    );
  }

  const checklist = computeIntakeChecklist({
    resident,
    profiles,
    aliases,
    insurancePolicies,
  });

  const section = checklist[track] || checklist.compliance;
  const { structuralFlags } = checklist;
  const applicableItems = section.items.filter((i) => i.applicable);
  const { doneCount, applicableCount } = section;
  const pct = applicableCount > 0 ? (doneCount / applicableCount) * 100 : 0;
  const allDone = applicableCount > 0 && doneCount === applicableCount;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <CardTitle className="text-base">{title}</CardTitle>
          <span
            className={`text-xs font-semibold px-3 py-1 rounded-full ${
              allDone ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"
            }`}
          >
            {doneCount} of {applicableCount} complete
          </span>
        </div>
        <div className="mt-2 h-1.5 bg-muted rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all ${allDone ? "bg-green-500" : "bg-amber-400"}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      </CardHeader>
      <CardContent>
        {applicableCount === 0 ? (
          <p className="text-sm text-muted-foreground py-2">
            No checklist items apply to this resident.
          </p>
        ) : (
          <div className="space-y-2">
            {applicableItems.map((item) => {
              // HARD-STOP: a required-but-missing secondary profile is a billing
              // blocker. Display-only for now (no blocking modal yet).
              const isHardStop =
                item.key === "secondary_profile" && structuralFlags.missingRequiredSecondary;
              // Billing items don't deep-link — the user is already on the tab.
              const showLink = track === "compliance" && item.linkTab;

              return (
                <div
                  key={item.key}
                  className="flex items-start gap-3 py-1.5 border-b last:border-0"
                >
                  {isHardStop ? (
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  ) : item.done ? (
                    <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0 mt-0.5" />
                  ) : (
                    <Circle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1">
                    {showLink ? (
                      <button
                        type="button"
                        onClick={() => navigate(`/residents/${residentId}?tab=${item.linkTab}`)}
                        className="text-sm font-medium text-primary hover:underline text-left"
                      >
                        {item.label}
                      </button>
                    ) : (
                      <span
                        className={`text-sm font-medium ${isHardStop ? "text-red-700" : "text-foreground"}`}
                      >
                        {item.label}
                      </span>
                    )}
                    {isHardStop ? (
                      <p className="text-xs text-red-600">
                        Required — billing held until a resident-portion profile is added
                      </p>
                    ) : (
                      item.statusText && (
                        <p className="text-xs text-muted-foreground truncate">{item.statusText}</p>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
