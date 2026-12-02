// Mount points for the three Slice 2 screens (SLICE2 contract v1.3 section 7). S10 owns this file; the screens belong to S5, S6 and S7
// and are only imported here. A screen whose file is not in the tree yet mounts as a placeholder that renders nothing, so this file never
// breaks the build while those streams are still landing. Nothing here checks page_open: the caller (CareHomeDetail) mounts a screen only
// when the switch is 'true' and the person is allowed.
import React, { Suspense } from "react";

// import.meta.glob with a literal path is resolved at build time; a missing file gives an empty object instead of an error.
const SCORECARD = import.meta.glob("./scorecard/ScorecardPage.jsx");
const MAR_CHECK = import.meta.glob("./marcheck/MarCheckPage.jsx");
const REPORT = import.meta.glob("./report/LeadershipReport.jsx");

function lazyOrNull(found) {
  const loader = Object.values(found)[0];
  return loader ? React.lazy(loader) : null;
}

const ScorecardPage = lazyOrNull(SCORECARD);
const MarCheckPage = lazyOrNull(MAR_CHECK);
const LeadershipReport = lazyOrNull(REPORT);

/** True for each screen whose file exists in this build (a report line, and what the placeholder branch tests). */
export const SLICE2_SCREENS_PRESENT = {
  scorecard: !!ScorecardPage,
  marCheck: !!MarCheckPage,
  leadershipReport: !!LeadershipReport,
};

/** S5: ScorecardPage({ facilityId, isPractice }) */
export function ScorecardMount({ facilityId = null, isPractice = false }) {
  if (!ScorecardPage) return null;
  return <Suspense fallback={null}><ScorecardPage facilityId={facilityId} isPractice={isPractice} /></Suspense>;
}

/** S7: MarCheckPage({ facilityId, isPractice }) */
export function MarCheckMount({ facilityId = null, isPractice = false }) {
  if (!MarCheckPage) return null;
  return <Suspense fallback={null}><MarCheckPage facilityId={facilityId} isPractice={isPractice} /></Suspense>;
}

/** S6: LeadershipReport({}) (renders nothing itself unless useOverseerAccess().access.is_leadership) */
export function LeadershipReportMount() {
  if (!LeadershipReport) return null;
  return <Suspense fallback={null}><LeadershipReport /></Suspense>;
}
