// Mounts the scorecard screen (scorecard/ScorecardPage). Lazy, so the screen's code is not downloaded until the tab opens.
// Nothing here checks page_open or who the person is: the caller (CareHomeDetail) mounts it only when the switch is 'true' and the
// person is the overseer on her own home or Practice. The screen itself and every rule behind it (window, items, scoring) are the existing ones.
import React, { Suspense } from "react";

const ScorecardPage = React.lazy(() => import("./scorecard/ScorecardPage"));

/** Props: { facilityId (string|null), isPractice } - the same two props ScorecardPage takes. */
export default function ScorecardMount({ facilityId = null, isPractice = false }) {
  return <Suspense fallback={null}><ScorecardPage facilityId={facilityId} isPractice={isPractice} /></Suspense>;
}
