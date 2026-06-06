import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { buildFacilitySummaries, scoreResident } from "@/lib/matchingEngine";

// Centralized matching read.
// Wraps the queries used by src/pages/FacilityMatching.jsx, builds facility
// summaries via the shared buildFacilitySummaries(), and runs scoreResident()
// against the resident's complete PreAssessment (if any).
//
// Same query keys as the desktop matching page, so the React Query cache is
// shared and reads stay deduplicated.
//
// Args:
//   { resident, options }
//     resident — optional Resident record to score against. When null, the
//                hook still pulls the queries (so cache stays warm) but
//                returns `results: null`.
//     options  — { preferredGender, requireHospice } passed to scoreResident.
//
// Returns: { results, facilitySummaries, preAssessment, isLoading }.
export function useFacilityMatching(args) {
  const resident = args?.resident;
  const options = args?.options;
  const facilitiesQ  = useQuery({ queryKey: ["facilities"],  queryFn: () => base44.entities.Facility.list() });
  const roomsQ       = useQuery({ queryKey: ["all-rooms"],   queryFn: () => base44.entities.Room.list() });
  const bedsQ        = useQuery({ queryKey: ["all-beds"],    queryFn: () => base44.entities.Bed.list() });
  const assignmentsQ = useQuery({ queryKey: ["assignments"], queryFn: () => base44.entities.Assignment.list() });
  const preAssessmentsQ = useQuery({
    queryKey: ["pre-assessments"],
    queryFn: () => base44.entities.PreAssessment.list(),
  });

  const facilities  = facilitiesQ.data  || [];
  const rooms       = roomsQ.data       || [];
  const beds        = bedsQ.data        || [];
  const assignments = assignmentsQ.data || [];
  const preAssessments = preAssessmentsQ.data || [];

  const activeAssignments = useMemo(
    () => assignments.filter(a => a.status === "active"),
    [assignments],
  );

  const facilitySummaries = useMemo(
    () => buildFacilitySummaries({ facilities, rooms, beds, activeAssignments }),
    [facilities, rooms, beds, activeAssignments],
  );

  const preAssessment = useMemo(() => {
    if (!resident) return null;
    return preAssessments.find(p => p.resident_id === resident.id && p.status === "complete") || null;
  }, [resident, preAssessments]);

  const results = useMemo(() => {
    if (!resident) return null;
    return scoreResident({
      resident,
      preAssessment,
      facilitySummaries,
      options: options || {},
    });
  }, [resident, preAssessment, facilitySummaries, options]);

  const isLoading =
    facilitiesQ.isLoading || roomsQ.isLoading || bedsQ.isLoading || assignmentsQ.isLoading || preAssessmentsQ.isLoading;

  return { results, facilitySummaries, preAssessment, isLoading };
}
