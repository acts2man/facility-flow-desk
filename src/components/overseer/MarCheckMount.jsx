// Mounts the existing MAR check screen (marcheck/MarCheckPage). Lazy, so the screen's code is not downloaded until the tab opens.
// Nothing here checks page_open or who the person is: the caller (CareHomeDetail) mounts it only when the switch is 'true' and the
// person is the overseer on her own home or Practice. The screen itself and every rule behind it (window, roster, tasks) are the existing ones.
import React, { Suspense } from "react";

const MarCheckPage = React.lazy(() => import("./marcheck/MarCheckPage"));

/** Props: { facilityId (string|null), isPractice } - the same two props MarCheckPage takes. */
export default function MarCheckMount({ facilityId = null, isPractice = false }) {
  return <Suspense fallback={null}><MarCheckPage facilityId={facilityId} isPractice={isPractice} /></Suspense>;
}
