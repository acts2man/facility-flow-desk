// Mounts the read-only leadership Scorecards tab (report/HomeScorecards). Lazy, so its code is not downloaded until the tab opens.
// Nothing here checks page_open or the role: CareHomeDetail mounts it only when visibleCareHomeTabIds lists the tab (leadership and
// page_open.report 'true'), and HomeScorecards itself renders nothing unless access.is_leadership is true.
import React, { Suspense } from "react";

const HomeScorecards = React.lazy(() => import("./report/HomeScorecards"));

/** Props: { facilityId, homeNumber } */
export default function LeadershipScorecardMount({ facilityId = null, homeNumber = null }) {
  return <Suspense fallback={null}><HomeScorecards facilityId={facilityId} homeNumber={homeNumber} /></Suspense>;
}
