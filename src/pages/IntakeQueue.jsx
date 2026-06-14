import React, { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import { ChevronRight, AlertTriangle, ClipboardList } from "lucide-react";
import { useIntakeQueue } from "@/hooks/useIntakeQueue";

const TRACK_META = {
  compliance: { title: "Compliance queue", tab: "compliance" },
  billing: { title: "Billing queue", tab: "billing" },
};

// Days-since-intake urgency color.
function urgencyClasses(days) {
  if (days == null) return "bg-muted text-muted-foreground";
  if (days > 30) return "bg-red-100 text-red-700";
  if (days >= 15) return "bg-amber-100 text-amber-700";
  return "bg-muted text-muted-foreground";
}

export default function IntakeQueue({ track = "compliance" }) {
  const navigate = useNavigate();
  const meta = TRACK_META[track] || TRACK_META.compliance;
  const [filterKey, setFilterKey] = useState("all");

  // Aggregation lives in the shared hook (single source of truth with the
  // Compliance Hub). Rendering below is unchanged.
  const {
    loading: isLoading,
    rows,
    countsByItemKey: workload,
    itemSkeleton: trackItems,
  } = useIntakeQueue(track);

  const filteredRows = useMemo(() => {
    if (filterKey === "all") return rows;
    return rows.filter((r) => r.openItems.some((i) => i.key === filterKey));
  }, [rows, filterKey]);

  return (
    <div>
      <PageHeader
        title={meta.title}
        description={`${rows.length} resident${rows.length === 1 ? "" : "s"} with open items`}
      />

      {isLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : rows.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground border rounded-lg">
          <ClipboardList className="w-8 h-8 mx-auto mb-2 opacity-40" />
          <p className="text-sm font-medium">No open items</p>
          <p className="text-xs">Every active resident is complete on this track.</p>
        </div>
      ) : (
        <>
          {/* Workload metric cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-5">
            <Card className="border-primary/30">
              <CardContent className="p-3">
                <p className="text-xs text-muted-foreground">Open intakes</p>
                <p className="text-2xl font-bold text-primary">{rows.length}</p>
              </CardContent>
            </Card>
            {trackItems.map((it) => (
              <Card key={it.key}>
                <CardContent className="p-3">
                  <p className="text-xs text-muted-foreground truncate" title={it.label}>{it.label}</p>
                  <p className="text-2xl font-bold">{workload[it.key] || 0}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          {/* Filter tabs */}
          <div className="flex flex-wrap gap-2 mb-4">
            <button
              type="button"
              onClick={() => setFilterKey("all")}
              className={`text-xs font-medium px-3 py-1.5 rounded-full border transition-colors ${
                filterKey === "all"
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-background hover:bg-muted border-border"
              }`}
            >
              All items ({rows.length})
            </button>
            {trackItems.map((it) => (
              <button
                key={it.key}
                type="button"
                onClick={() => setFilterKey(it.key)}
                className={`text-xs font-medium px-3 py-1.5 rounded-full border transition-colors ${
                  filterKey === it.key
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background hover:bg-muted border-border"
                }`}
              >
                {it.label} ({workload[it.key] || 0})
              </button>
            ))}
          </div>

          {/* Resident rows */}
          <div className="space-y-2">
            {filteredRows.map((row) => {
              const { resident, checklist } = row;
              const name = `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "Unnamed resident";
              return (
                <Card
                  key={resident.id}
                  className="cursor-pointer hover:border-primary/40 transition-colors"
                  onClick={() => navigate(`/residents/${resident.id}?tab=${meta.tab}`)}
                >
                  <CardContent className="p-3 flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold truncate">{name}</p>
                      <p className="text-xs text-muted-foreground truncate">
                        {row.facilityName} · {row.programLabel}
                      </p>
                      <div className="flex flex-wrap gap-1.5 mt-1.5">
                        {row.openItems.map((item) => {
                          const isHardStop =
                            item.key === "secondary_profile" &&
                            checklist.structuralFlags.missingRequiredSecondary;
                          return (
                            <Badge
                              key={item.key}
                              variant="outline"
                              className={`text-[10px] ${
                                isHardStop
                                  ? "bg-red-50 text-red-700 border-red-300"
                                  : "bg-amber-50 text-amber-700 border-amber-200"
                              }`}
                            >
                              {isHardStop && <AlertTriangle className="w-3 h-3 mr-1" />}
                              {item.label}
                            </Badge>
                          );
                        })}
                      </div>
                    </div>
                    <span
                      className={`text-xs font-semibold px-2 py-1 rounded-full shrink-0 ${urgencyClasses(row.daysSinceIntake)}`}
                    >
                      {row.daysSinceIntake == null ? "—" : `${row.daysSinceIntake}d`}
                    </span>
                    <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
