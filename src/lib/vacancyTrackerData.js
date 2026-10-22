// Vacancy Tracker reads — every row, never the first 1,000.
//
// Supabase returns at most 1,000 rows per request (see paginatedFetch.js), so a
// bare `.list()` drops everything past row 1,000. For billing_profile that
// means a resident who HAS a profile can look like they have none, and their
// bed goes grey ("needs billing review"). These reads page through with
// listAll().
//
// Each read has its OWN query key, nested under the shared key other pages use
// (["all-billing-profiles"], ["all-beds"], ...). Two reasons:
//   1. Other pages still fill the shared keys with a 1,000-capped `.list()`.
//      Sharing a key would let whichever page loaded first decide what the
//      tracker sees.
//   2. Nesting keeps every existing save working: React Query invalidates by
//      prefix, so `invalidateQueries({ queryKey: ["all-billing-profiles"] })`
//      after a billing-profile save also refreshes ["all-billing-profiles",
//      "complete"]. Residents nest under ["residents", "all"] so saves that
//      invalidate either ["residents"] or ["residents", "all"] reach it.
//
// Used by the desktop tracker (Occupancy.jsx + ResidentSnapshot.jsx) and the
// mobile home detail (MobileFacilityDetail.jsx). Do not change the shared keys.
import { listAll } from "@/lib/paginatedFetch";

export const TRACKER_QUERY_KEYS = {
  billingProfiles: ["all-billing-profiles", "complete"],
  beds:            ["all-beds", "complete"],
  assignments:     ["assignments", "complete"],
  rooms:           ["all-rooms", "complete"],
  residents:       ["residents", "all", "complete"],
};

export const fetchTrackerBillingProfiles = () => listAll("BillingProfile");
export const fetchTrackerBeds            = () => listAll("Bed");
export const fetchTrackerAssignments     = () => listAll("Assignment");
export const fetchTrackerRooms           = () => listAll("Room");
export const fetchTrackerResidents       = () => listAll("Resident");
