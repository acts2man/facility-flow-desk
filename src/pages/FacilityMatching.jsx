import React, { useMemo, useState, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Search, RefreshCw, ChevronDown, ChevronRight, BedDouble, Users,
  AlertTriangle, CheckCircle2, XCircle, Building2, ExternalLink, Zap
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import PageHeader from "@/components/PageHeader";
import { buildFacilitySummaries, scoreResident, scoreBadge } from "@/lib/matchingEngine";
import { toast } from "@/components/ui/use-toast";
import { residentSearchText } from "@/lib/residentName";

// ─── Score Badge Component ─────────────────────────────────────────────────────
function ScoreBadge({ result }) {
  const badge = scoreBadge(result);
  return (
    <span className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${badge.color}`}>
      {badge.label}
    </span>
  );
}

// ─── Rank Badge ────────────────────────────────────────────────────────────────
function RankBadge({ rank }) {
  const colors = ["bg-yellow-400 text-yellow-900", "bg-slate-300 text-slate-800", "bg-orange-300 text-orange-900"];
  const cls = rank <= 3 ? colors[rank - 1] : "bg-muted text-muted-foreground";
  return (
    <span className={`text-xs font-bold w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${cls}`}>
      #{rank}
    </span>
  );
}

// ─── Result Card ───────────────────────────────────────────────────────────────
function ResultCard({ result, onReserve, reservingId }) {
  const [showBreakdown, setShowBreakdown] = useState(false);
  const { facility, score, isMatch, availableBeds, breakdown, issues, summary, rank } = result;
  const isReserving = reservingId === facility.id;

  return (
    <Card className={`transition-all ${!isMatch ? "opacity-60" : ""}`}>
      <CardContent className="p-4">
        {/* Header row */}
        <div className="flex items-start gap-3">
          {isMatch ? <RankBadge rank={rank} /> : <XCircle className="w-6 h-6 text-muted-foreground shrink-0 mt-0.5" />}

          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <h3 className="font-semibold text-foreground text-sm">{facility.name}</h3>
              <ScoreBadge result={result} />
              {isMatch && (
                <span className="text-xs px-2 py-0.5 rounded-full border bg-primary/10 text-primary border-primary/20 font-medium">
                  {availableBeds} bed{availableBeds !== 1 ? "s" : ""} open
                </span>
              )}
            </div>
            {facility.address && (
              <p className="text-xs text-muted-foreground">{facility.address}</p>
            )}

            {/* Mini occupancy summary */}
            {isMatch && (
              <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                <span className="flex items-center gap-1"><Users className="w-3 h-3" />{summary.occupied} occupied</span>
                <span className="flex items-center gap-1"><BedDouble className="w-3 h-3 text-emerald-500" />{summary.vacant} vacant</span>
                <span>{summary.totalBeds} total</span>
              </div>
            )}
          </div>

          {/* Actions */}
          <div className="flex flex-col gap-1.5 shrink-0">
            {isMatch && (
              <Button
                size="sm"
                onClick={() => onReserve(result)}
                disabled={isReserving}
                className="text-xs h-7"
              >
                {isReserving ? "Logging..." : "Reserve Bed"}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              className="text-xs h-7"
              onClick={() => window.open(`/occupancy`, "_blank")}
            >
              <ExternalLink className="w-3 h-3 mr-1" />
              Occupancy
            </Button>
          </div>
        </div>

        {/* Issues / warnings */}
        {issues.length > 0 && (
          <div className="mt-3 space-y-1">
            {issues.map((issue, i) => (
              <div key={i} className="flex items-start gap-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                <span>{issue}</span>
              </div>
            ))}
          </div>
        )}

        {/* Score breakdown toggle */}
        {isMatch && (
          <button
            className="mt-3 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
            onClick={() => setShowBreakdown(v => !v)}
          >
            {showBreakdown ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            Score breakdown
          </button>
        )}
        {showBreakdown && isMatch && (
          <div className="mt-2 space-y-1 pl-4 border-l-2 border-border">
            {breakdown.map((item, i) => (
              <div key={i} className="flex items-start justify-between gap-2 text-xs">
                <div>
                  <span className="font-medium text-foreground">{item.label}</span>
                  <span className="text-muted-foreground ml-1.5">— {item.note}</span>
                </div>
                <span className={`font-semibold shrink-0 ${item.points > 0 ? "text-emerald-600" : item.points < 0 ? "text-red-600" : "text-muted-foreground"}`}>
                  {item.points > 0 ? `+${item.points}` : item.points === 0 ? "—" : item.points}
                </span>
              </div>
            ))}
            <div className="flex justify-between text-xs font-bold border-t border-border pt-1 mt-1">
              <span>Total Score</span>
              <span>{score}</span>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Main Page ─────────────────────────────────────────────────────────────────
export default function FacilityMatching() {
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [residentSearch, setResidentSearch] = useState("");
  const [selectedResident, setSelectedResident] = useState(null);
  const [options, setOptions] = useState({ preferredGender: "", requireHospice: false });
  const [results, setResults] = useState(null);
  const [runId, setRunId] = useState(null);
  const [reservingId, setReservingId] = useState(null);

  const { data: facilities = [] } = useQuery({ queryKey: ["facilities"],          queryFn: () => base44.entities.Facility.list() });
  const { data: rooms = [] }      = useQuery({ queryKey: ["all-rooms"],            queryFn: () => base44.entities.Room.list() });
  const { data: beds = [] }       = useQuery({ queryKey: ["all-beds"],             queryFn: () => base44.entities.Bed.list() });
  const { data: assignments = [] } = useQuery({ queryKey: ["assignments"],          queryFn: () => base44.entities.Assignment.list() });
  const { data: residents = [] }  = useQuery({ queryKey: ["residents", "all"],            queryFn: () => base44.entities.Resident.list() });
  const { data: preAssessments = [] } = useQuery({ queryKey: ["pre-assessments"], queryFn: () => base44.entities.PreAssessment.list() });

  const activeAssignments = useMemo(() => assignments.filter(a => a.status === "active"), [assignments]);

  const facilitySummaries = useMemo(() =>
    buildFacilitySummaries({ facilities, rooms, beds, activeAssignments }),
    [facilities, rooms, beds, activeAssignments]
  );

  // Network-wide totals
  const networkTotals = useMemo(() => {
    const totalBeds = facilitySummaries.reduce((s, f) => s + f.totalBeds, 0);
    const occupied  = facilitySummaries.reduce((s, f) => s + f.occupied, 0);
    return { totalBeds, occupied, vacant: totalBeds - occupied, facilities: facilities.length };
  }, [facilitySummaries, facilities]);

  // Filtered resident search
  const filteredResidents = useMemo(() => {
    if (!residentSearch.trim()) return [];
    const q = residentSearch.toLowerCase();
    return residents
      .filter(r => residentSearchText(r).includes(q))
      .slice(0, 8);
  }, [residents, residentSearch]);

  const handleSelectResident = (r) => {
    setSelectedResident(r);
    setResidentSearch(`${r.first_name} ${r.last_name}`);
    setResults(null);
  };

  const preAssessmentForResident = useMemo(() =>
    selectedResident
      ? preAssessments.find(p => p.resident_id === selectedResident.id && p.status === "complete")
      : null,
    [selectedResident, preAssessments]
  );

  const auditMutation = useMutation({
    mutationFn: (records) => base44.entities.MatchingEvaluation.bulkCreate(records),
  });

  const runMatching = useCallback(async () => {
    if (!selectedResident) return;
    const newRunId = crypto.randomUUID();
    setRunId(newRunId);

    const scored = scoreResident({
      resident: selectedResident,
      preAssessment: preAssessmentForResident,
      facilitySummaries,
      options,
    });
    setResults(scored);

    // Audit log
    const user = await base44.auth.me();
    const records = scored.map((r, i) => ({
      matching_run_id: newRunId,
      resident_id: selectedResident.id,
      facility_id: r.facility.id,
      score: r.score,
      rank_position: r.rank || 99,
      is_match: r.isMatch,
      reasons: [
        ...r.breakdown.map(b => `${b.label}: ${b.note} (${b.points > 0 ? "+" : ""}${b.points})`),
        ...r.issues,
      ],
      evaluated_by_user_id: user?.email || "unknown",
      selected_for_reservation: false,
      timestamp: new Date().toISOString(),
    }));
    auditMutation.mutate(records);
  }, [selectedResident, preAssessmentForResident, facilitySummaries, options, auditMutation]);

  const handleReserve = useCallback(async (result) => {
    setReservingId(result.facility.id);
    try {
      // Mark this evaluation as selected
      const evals = await base44.entities.MatchingEvaluation.filter({
        matching_run_id: runId,
        facility_id: result.facility.id,
      });
      if (evals.length > 0) {
        await base44.entities.MatchingEvaluation.update(evals[0].id, { selected_for_reservation: true });
      }
      toast({ title: `Redirecting to Occupancy for ${result.facility.name}` });
      navigate("/occupancy");
    } finally {
      setReservingId(null);
    }
  }, [runId, navigate]);

  const flagsDetected = useMemo(() => {
    if (!preAssessmentForResident) return [];
    const flagKeys = ["wound_care","oxygen","catheter","hospice","dialysis","two_person_transfer","fall_risk","wandering","aggressive","tube_feeding","dementia","alzheimers"];
    return flagKeys.filter(k => preAssessmentForResident[`flag_${k}`]);
  }, [preAssessmentForResident]);

  const matchCount = results ? results.filter(r => r.isMatch).length : 0;

  return (
    <div>
      <PageHeader
        title="Facility Matching"
        description="Score and rank facilities against a resident's clinical profile in real time."
      >
        <Button variant="outline" size="sm" onClick={() => qc.invalidateQueries()}>
          <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
          Refresh Data
        </Button>
      </PageHeader>

      <div className="flex gap-6 flex-col lg:flex-row">

        {/* ── LEFT PANEL ──────────────────────────────────────────────────── */}
        <div className="w-full lg:w-72 shrink-0 space-y-4">

          {/* 1. Select Resident */}
          <Card>
            <CardHeader className="pb-2 pt-4 px-4">
              <CardTitle className="text-sm">1. Select Resident</CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4 space-y-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-muted-foreground" />
                <Input
                  className="pl-8 text-sm"
                  placeholder="Search by name…"
                  value={residentSearch}
                  onChange={e => { setResidentSearch(e.target.value); setSelectedResident(null); setResults(null); }}
                />
              </div>
              {filteredResidents.length > 0 && !selectedResident && (
                <div className="border border-border rounded-md overflow-hidden shadow-sm">
                  {filteredResidents.map(r => (
                    <button
                      key={r.id}
                      onClick={() => handleSelectResident(r)}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-accent border-b border-border last:border-0 transition-colors"
                    >
                      <span className="font-medium">{r.first_name} {r.last_name}</span>
                      {r.gender && <span className="text-muted-foreground ml-1.5 text-xs capitalize">· {r.gender}</span>}
                    </button>
                  ))}
                </div>
              )}
              {selectedResident && (
                <div className="rounded-md bg-primary/5 border border-primary/20 px-3 py-2 text-sm">
                  <div className="font-medium text-foreground">{selectedResident.first_name} {selectedResident.last_name}</div>
                  <div className="text-xs text-muted-foreground capitalize mt-0.5">
                    {selectedResident.gender || "Gender not set"} · {selectedResident.status}
                  </div>
                  {flagsDetected.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {flagsDetected.map(f => (
                        <span key={f} className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 border border-amber-200 capitalize">
                          {f.replace(/_/g, " ")}
                        </span>
                      ))}
                    </div>
                  )}
                  {!preAssessmentForResident && (
                    <p className="text-xs text-muted-foreground mt-1.5 italic">No completed pre-assessment — flags not available</p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* 2. Options */}
          <Card>
            <CardHeader className="pb-2 pt-4 px-4">
              <CardTitle className="text-sm">2. Matching Options</CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4 space-y-3">
              <div className="space-y-1">
                <Label className="text-xs">Gender Requirement</Label>
                <select
                  className="w-full text-sm border border-input rounded-md px-3 py-1.5 bg-transparent focus:outline-none focus:ring-1 focus:ring-ring"
                  value={options.preferredGender}
                  onChange={e => setOptions(p => ({ ...p, preferredGender: e.target.value }))}
                >
                  <option value="">Use resident gender</option>
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                  <option value="">Any</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="requireHospice"
                  checked={options.requireHospice}
                  onCheckedChange={v => setOptions(p => ({ ...p, requireHospice: !!v }))}
                />
                <label htmlFor="requireHospice" className="text-sm cursor-pointer">Hospice required</label>
              </div>
              <Button
                className="w-full"
                size="sm"
                onClick={runMatching}
                disabled={!selectedResident}
              >
                <Zap className="w-3.5 h-3.5 mr-1.5" />
                Run Matching
              </Button>
            </CardContent>
          </Card>

          {/* 3. Network Snapshot */}
          <Card>
            <CardHeader className="pb-2 pt-4 px-4">
              <CardTitle className="text-sm">3. Network Snapshot</CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4 grid grid-cols-2 gap-3">
              <div className="text-center">
                <p className="text-xl font-bold text-foreground">{networkTotals.facilities}</p>
                <p className="text-xs text-muted-foreground">Facilities</p>
              </div>
              <div className="text-center">
                <p className="text-xl font-bold text-foreground">{networkTotals.totalBeds}</p>
                <p className="text-xs text-muted-foreground">Total Beds</p>
              </div>
              <div className="text-center">
                <p className="text-xl font-bold text-primary">{networkTotals.occupied}</p>
                <p className="text-xs text-muted-foreground">Occupied</p>
              </div>
              <div className="text-center">
                <p className="text-xl font-bold text-emerald-600">{networkTotals.vacant}</p>
                <p className="text-xs text-muted-foreground">Vacant</p>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* ── RIGHT PANEL ─────────────────────────────────────────────────── */}
        <div className="flex-1 min-w-0">
          {!results && (
            <div className="flex flex-col items-center justify-center text-center py-20 text-muted-foreground">
              <Building2 className="w-10 h-10 mb-3 opacity-30" />
              <p className="text-sm font-medium">Select a resident and run matching</p>
              <p className="text-xs mt-1 opacity-70">Results will be ranked by compatibility score</p>
            </div>
          )}

          {results && (
            <>
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    {matchCount} of {results.length} facilities can accommodate this resident
                  </h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Scored against {selectedResident?.first_name} {selectedResident?.last_name}'s clinical profile · live data
                  </p>
                </div>
                {matchCount > 0 && (
                  <span className="flex items-center gap-1 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-1 rounded-full">
                    <CheckCircle2 className="w-3 h-3" />
                    {matchCount} match{matchCount !== 1 ? "es" : ""}
                  </span>
                )}
              </div>
              <div className="space-y-3">
                {results.map(result => (
                  <ResultCard
                    key={result.facility.id}
                    result={result}
                    onReserve={handleReserve}
                    reservingId={reservingId}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}