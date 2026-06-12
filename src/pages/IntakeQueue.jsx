import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import PageHeader from "@/components/PageHeader";
import { ChevronRight, AlertTriangle, ClipboardList } from "lucide-react";
import { computeIntakeChecklist } from "@/lib/computeIntakeChecklist";

// The Supabase adapter has no offset/range pagination — list/filter only takes
// (sort, limit). PostgREST applies an implicit 1000-row cap when no limit is
// set, so we pass an explicit high limit to load the whole working set in one
// shot. If any of these tables ever exceeds this, the adapter would need real
// range-based pagination (out of scope — adapter is off-limits here).
const BULK_LIMIT = 5000;

const TRACK_META = {
  compliance: { title: "Compliance queue", tab: "compliance" },
  billing: { title: "Billing queue", tab: "billing" },
};

function groupByResident(rows) {
  const map = new Map();
  for (const r of rows || []) {
    if (!r || !r.resident_id) continue;
    if (!map.has(r.resident_id)) map.set(r.resident_id, []);
    map.get(r.resident_id).push(r);
  }
  return map;
}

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

  // ── Bulk loads (grouped in memory — no per-resident queries) ────────────
  const { data: residents = [], isLoading: rLoading } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list("-created_date", BULK_LIMIT),
  });
  const { data: assignments = [], isLoading: asLoading } = useQuery({
    queryKey: ["assignments", "active"],
    queryFn: () => base44.entities.Assignment.filter({ status: "active" }, undefined, BULK_LIMIT),
  });
  const { data: profiles = [], isLoading: pLoading } = useQuery({
    queryKey: ["billing-profiles", "all"],
    queryFn: () => base44.entities.BillingProfile.list("-created_date", BULK_LIMIT),
  });
  const { data: aliases = [], isLoading: aLoading } = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list("alias", BULK_LIMIT),
  });
  const { data: insurancePolicies = [], isLoading: iLoading } = useQuery({
    queryKey: ["insurance-policies", "all"],
    queryFn: () => base44.entities.InsurancePolicy.list("-created_date", BULK_LIMIT),
  });
  const { data: facilities = [], isLoading: fLoading } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(undefined, BULK_LIMIT),
  });
  const { data: beds = [], isLoading: bLoading } = useQuery({
    queryKey: ["beds"],
    queryFn: () => base44.entities.Bed.list(undefined, BULK_LIMIT),
  });
  const { data: rooms = [], isLoading: roLoading } = useQuery({
    queryKey: ["rooms"],
    queryFn: () => base44.entities.Room.list(undefined, BULK_LIMIT),
  });

  const isLoading =
    rLoading || asLoading || pLoading || aLoading || iLoading || fLoading || bLoading || roLoading;

  // Ordered {key,label} skeleton for this track — keys/labels are static, so we
  // derive them once from an empty compute rather than hardcoding.
  const trackItems = useMemo(
    () => computeIntakeChecklist({})[track].items.map((i) => ({ key: i.key, label: i.label })),
    [track],
  );

  const rows = useMemo(() => {
    const profilesByResident = groupByResident(profiles);
    const policiesByResident = groupByResident(insurancePolicies);

    const facilityMap = Object.fromEntries(facilities.map((f) => [f.id, f]));
    const roomMap = Object.fromEntries(rooms.map((r) => [r.id, r]));
    const bedMap = Object.fromEntries(beds.map((b) => [b.id, b]));
    // resident_id -> active assignment (first wins)
    const activeAssignmentByResident = new Map();
    for (const a of assignments) {
      if (a && a.resident_id && !activeAssignmentByResident.has(a.resident_id)) {
        activeAssignmentByResident.set(a.resident_id, a);
      }
    }

    const facilityForResident = (residentId) => {
      const a = activeAssignmentByResident.get(residentId);
      const bed = a ? bedMap[a.bed_id] : null;
      const room = bed ? roomMap[bed.room_id] : null;
      return room ? facilityMap[room.facility_id] : null;
    };

    const out = [];
    for (const resident of residents) {
      // "Active, not soft-deleted" = has an active assignment (canonical
      // placement is the source of truth; discharged/deleted have none).
      if (!activeAssignmentByResident.has(resident.id)) continue;

      const checklist = computeIntakeChecklist({
        resident,
        profiles: profilesByResident.get(resident.id) || [],
        aliases,
        insurancePolicies: policiesByResident.get(resident.id) || [],
      });
      const openItems = checklist[track].items.filter((i) => i.applicable && !i.done);
      if (openItems.length === 0) continue;

      const facility = facilityForResident(resident.id);
      const intakeDate = resident.move_in_date || resident.created_at || null;
      const daysSinceIntake = intakeDate
        ? Math.floor((Date.now() - new Date(intakeDate).getTime()) / 86400000)
        : null;

      out.push({
        resident,
        checklist,
        openItems,
        facilityName: facility
          ? `${facility.home_number ? `#${facility.home_number} ` : ""}${facility.name}`
          : "Unassigned facility",
        programLabel: checklist.primaryAlias?.alias || "No primary payer",
        daysSinceIntake,
      });
    }

    out.sort((a, b) => (b.daysSinceIntake ?? -1) - (a.daysSinceIntake ?? -1));
    return out;
  }, [residents, assignments, profiles, aliases, insurancePolicies, facilities, beds, rooms, track]);

  // Workload counts: residents for whom each item is open (applicable + not done).
  const workload = useMemo(() => {
    const counts = {};
    for (const it of trackItems) counts[it.key] = 0;
    for (const row of rows) {
      for (const item of row.openItems) {
        if (counts[item.key] != null) counts[item.key] += 1;
      }
    }
    return counts;
  }, [rows, trackItems]);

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
