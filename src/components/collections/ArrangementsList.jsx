import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { HandCoins } from "lucide-react";
import { llcDisplayLabel } from "@/lib/llcLabel";
import {
  agreedWithLine,
  arrangementSentence,
  carryingPriorPeriodLine,
  describePeriodStatus,
  monthsToClearSentence,
  periodToneBadgeClass,
  planKindLabel,
  planMoney,
  planStatusBadgeClass,
  planStatusLabel,
} from "@/lib/paymentArrangements";
import { useArrangements } from "@/hooks/usePaymentArrangements";

/**
 * ArrangementsList — who is on an arrangement, of what kind, and how it is going.
 *
 * The four `payment_plan` cases that started this were invisible precisely
 * because nothing listed them: they showed up in the morning queue as ordinary
 * delinquents, and the arrangements themselves existed only in one person's
 * memory. This is the answer to "who have we agreed something with", and it is
 * also where the months-to-clear figures live — Grace's 48 months at $25 is a
 * fact about the business, not a collections problem.
 *
 * Every status column is `payment_plan_period_status()`, per plan, unchanged.
 *
 * LLCs render as NAMES. A code is a database key; nobody in the business calls
 * an entity "LLC-0011".
 */

const STATUS_FILTERS = [
  { value: "active", label: "Active", statuses: ["active"] },
  { value: "ended", label: "Ended", statuses: ["completed", "broken", "cancelled"] },
  { value: "all", label: "All", statuses: ["active", "completed", "broken", "cancelled"] },
];

function residentName(r) {
  if (!r) return "Unknown resident";
  return `${r.first_name || ""} ${r.last_name || ""}`.trim() || "Unknown resident";
}

export default function ArrangementsList() {
  const [filter, setFilter] = useState("active");
  const statuses = STATUS_FILTERS.find((f) => f.value === filter)?.statuses || ["active"];
  const { rows, residentById, isLoading, error } = useArrangements({ statuses });

  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs", "arrangements"],
    queryFn: () => base44.entities.LLC.list("name", 200),
    staleTime: 10 * 60 * 1000,
  });
  const llcByCode = useMemo(
    () => Object.fromEntries((llcs || []).filter((l) => l.llc_id).map((l) => [l.llc_id, l])),
    [llcs]
  );

  // Ordering: the ones needing attention first (missed, then carrying an old
  // period), then everything else by resident name. A list sorted by created_at
  // buries the one case somebody has to do something about.
  const ordered = useMemo(() => {
    const rank = (row) => {
      const tone = describePeriodStatus(row.status)?.tone;
      if (tone === "missed") return 0;
      if (row.status?.carrying_prior_period) return 1;
      if (tone === "waiting") return 2;
      return 3;
    };
    return [...rows].sort((a, b) => {
      const byRank = rank(a) - rank(b);
      if (byRank !== 0) return byRank;
      return residentName(residentById[a.plan.resident_id]).localeCompare(
        residentName(residentById[b.plan.resident_id])
      );
    });
  }, [rows, residentById]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-sm font-semibold flex items-center gap-1.5">
            <HandCoins className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
            Payment arrangements
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Everyone we have agreed something with, what was agreed, and whether it is being kept.
            A case on a current arrangement does not appear in the daily queue at all.
          </p>
        </div>
        <div className="flex gap-1">
          {STATUS_FILTERS.map((f) => (
            <Button
              key={f.value}
              size="sm"
              variant={filter === f.value ? "default" : "outline"}
              className="h-7 text-xs"
              onClick={() => setFilter(f.value)}
            >
              {f.label}
            </Button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800">
          Could not load arrangements: {error.message}
        </div>
      ) : isLoading ? (
        <div className="flex justify-center py-10">
          <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : ordered.length === 0 ? (
        <Card>
          <CardContent className="p-6 text-center">
            <p className="text-sm font-medium text-muted-foreground">
              No {filter === "active" ? "active " : ""}arrangements on file.
            </p>
            <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto">
              Record one from a collection case — on the worklist row, on the case detail, or on the
              resident&apos;s Collections tab — so it stops living in somebody&apos;s head.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="rounded-md border divide-y">
          {ordered.map(({ plan, status, statusLoading }) => {
            const resident = residentById[plan.resident_id];
            const period = describePeriodStatus(status);
            const carried = carryingPriorPeriodLine(status);
            const months = monthsToClearSentence(status?.months_to_clear);
            const agreed = agreedWithLine(plan);
            return (
              <div key={plan.id} className="px-3 py-2.5 text-sm">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      {plan.resident_id ? (
                        <Link
                          to={`/residents/${plan.resident_id}?tab=billing`}
                          className="font-medium text-primary hover:underline"
                        >
                          {residentName(resident)}
                        </Link>
                      ) : (
                        <span className="font-medium">{residentName(resident)}</span>
                      )}
                      <Badge variant="outline" className="text-[10px]">{planKindLabel(plan.kind)}</Badge>
                      {plan.status !== "active" && (
                        <Badge variant="outline" className={`text-[10px] ${planStatusBadgeClass(plan.status)}`}>
                          {planStatusLabel(plan.status)}
                        </Badge>
                      )}
                      {resident?.llc_id && (
                        <span className="text-[11px] text-muted-foreground">
                          {llcDisplayLabel(resident.llc_id, llcByCode)}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-foreground mt-0.5">{arrangementSentence(plan)}</p>
                    {agreed && <p className="text-[11px] text-muted-foreground mt-0.5">{agreed}</p>}
                    {plan.terms_note && (
                      <p className="text-[11px] text-muted-foreground italic mt-0.5 line-clamp-2">
                        &ldquo;{plan.terms_note}&rdquo;
                      </p>
                    )}
                  </div>

                  <div className="text-right shrink-0 space-y-1">
                    {statusLoading ? (
                      <span className="text-xs text-muted-foreground">…</span>
                    ) : (
                      <>
                        {period && (
                          <Badge variant="outline" className={`text-[10px] ${periodToneBadgeClass(period.tone)}`}>
                            {period.headline}
                          </Badge>
                        )}
                        <p className="text-xs">
                          Balance{" "}
                          <strong className="text-foreground">{planMoney(status?.balance)}</strong>
                        </p>
                        {months && <p className="text-[11px] text-amber-800">{months}</p>}
                      </>
                    )}
                  </div>
                </div>

                {carried && (
                  <p
                    className={`text-[11px] mt-1.5 rounded px-2 py-1 border ${
                      carried.forcesQueue
                        ? "text-red-800 bg-red-50 border-red-200"
                        : "text-amber-900 bg-amber-50 border-amber-200"
                    }`}
                  >
                    {carried.text} {carried.note}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
