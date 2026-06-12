import React from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CheckCircle2, Circle } from "lucide-react";
import { computeIntakeChecklist } from "@/lib/computeIntakeChecklist";

/**
 * IntakeChecklistSection
 *
 * Per-resident intake checklist on the Compliance tab. Renders the COMPLIANCE
 * track only (insurance / PCP / wrap packet / income). The billing track is
 * computed by the engine but surfaced in a later PR on the Billing tab.
 *
 * Applicable items each link (when linkTab is set) to the relevant resident
 * tab. ResidentDetail reads the active tab from the `?tab=` search param, so
 * deep-linking follows that established convention (also used by AlertCenter
 * action_urls). Items with linkTab === null render as plain text.
 */
export default function IntakeChecklistSection({ residentId }) {
  const navigate = useNavigate();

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
          <CardTitle className="text-base">Intake checklist</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex justify-center py-4">
            <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        </CardContent>
      </Card>
    );
  }

  const { compliance } = computeIntakeChecklist({
    resident,
    profiles,
    aliases,
    insurancePolicies,
  });

  const applicableItems = compliance.items.filter((i) => i.applicable);
  const { doneCount, applicableCount } = compliance;
  const pct = applicableCount > 0 ? (doneCount / applicableCount) * 100 : 0;
  const allDone = applicableCount > 0 && doneCount === applicableCount;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <CardTitle className="text-base">Intake checklist</CardTitle>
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
            No intake items apply to this resident.
          </p>
        ) : (
          <div className="space-y-2">
            {applicableItems.map((item) => (
              <div
                key={item.key}
                className="flex items-start gap-3 py-1.5 border-b last:border-0"
              >
                {item.done ? (
                  <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0 mt-0.5" />
                ) : (
                  <Circle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 flex-1">
                  {item.linkTab ? (
                    <button
                      type="button"
                      onClick={() => navigate(`/residents/${residentId}?tab=${item.linkTab}`)}
                      className="text-sm font-medium text-primary hover:underline text-left"
                    >
                      {item.label}
                    </button>
                  ) : (
                    <span className="text-sm font-medium text-foreground">{item.label}</span>
                  )}
                  {item.statusText && (
                    <p className="text-xs text-muted-foreground truncate">{item.statusText}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
