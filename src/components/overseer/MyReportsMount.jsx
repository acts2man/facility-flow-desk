// Mounts My Reports inside the care-home page's Reports tab. Lazy, so its code is not downloaded until the tab opens.
// Nothing here checks the role or page_open.my_reports: CareHomeDetail renders it only when canSeeMyReports() is true, and the
// database function refuses anyone who is not an Administrator Overseer.
import React, { Suspense } from "react";

const MyReports = React.lazy(() => import("./myreports/MyReports"));

/** Props: { facilityId } */
export default function MyReportsMount({ facilityId = null }) {
  return <Suspense fallback={null}><MyReports facilityId={facilityId} /></Suspense>;
}
