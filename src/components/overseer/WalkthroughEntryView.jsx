// Chooses between the guided visit and today's walkthrough form (SLICE2 contract v1.5, addendum V1). Owned by S10.
import React, { Suspense, useRef } from "react";
import WalkthroughForm from "./WalkthroughForm";

/**
 *   guided === null  the rules are still loading: a short Loading line is shown (never a blank screen) until so the choice is made once from a real answer
 *   guided === true  GuidedVisit, if its file is in the tree; if it is NOT (switch on, file missing) WalkthroughForm, never nothing
 *   guided === false WalkthroughForm exactly as before
 * The choice is made once per mount and then kept: a rules refresh while a form is open never swaps the screen under the person
 * (turning the switch off takes effect the next time a form opens).
 * `GuidedComponent` is the (lazy) GuidedVisit component, or null/undefined when its file does not exist.
 * Other props are passed to whichever form is shown (facilityId, isPractice, careHome, onDone).
 */
export default function WalkthroughEntryView({ guided, GuidedComponent, ...formProps }) {
  const choice = useRef(null);
  if (choice.current === null && guided !== null && guided !== undefined) {
    choice.current = guided && GuidedComponent ? "guided" : "form";
  }
  if (choice.current === null) return <p role="status" className="text-sm text-muted-foreground p-4">Loading...</p>;
  if (choice.current === "guided") {
    return <Suspense fallback={null}><GuidedComponent {...formProps} /></Suspense>;
  }
  return <WalkthroughForm {...formProps} />;
}
