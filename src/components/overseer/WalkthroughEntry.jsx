import React, { Suspense, lazy, useRef } from "react";
import { Loader2 } from "lucide-react";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useOverseerRules } from "@/hooks/useOverseerRules";
import { pageOpen } from "@/lib/overseerAccess";
import WalkthroughForm from "./WalkthroughForm";

// The guided visit is its own chunk: with the switch off it is never downloaded.
const GuidedVisit = lazy(() => import("./visit/GuidedVisit"));

/** The overseer_rule page switch that turns the guided visit on (read through overseer_rules_public(); "false" until Troy flips it). */
export const VISIT_GUIDE_PAGE = "visit_guide";

const Loading = () => <div data-testid="walkthrough-entry-loading" className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;

// Only an overseer reads the switch (anyone else never makes the request). Kept apart so a non-overseer's screen calls no rules hook at all.
function SwitchedEntry(props) {
  const { rules, loading } = useOverseerRules();
  const choice = useRef(null); // "plain" | "guided", fixed at the first real answer
  if (choice.current === null) {
    if (loading) return <Loading />;
    choice.current = pageOpen(rules, VISIT_GUIDE_PAGE) ? "guided" : "plain";
  }
  if (choice.current === "guided") {
    return <Suspense fallback={<Loading />}><GuidedVisit {...props} /></Suspense>;
  }
  return <WalkthroughForm {...props} />;
}

/**
 * Where a walkthrough opens: today's plain checklist (WalkthroughForm), or the guided visit.
 * The guided visit opens ONLY for an overseer, and only when the switch `page_open.visit_guide` is on. A missing switch, a refused or failed read,
 * a malformed answer and a login that is not an overseer all open the plain checklist, exactly as before (fails closed). The choice is made ONCE per
 * mount, so an overseer who is part-way through never has the screen swapped under her when the switch is flipped; it applies the next time the
 * walkthrough opens. Props are WalkthroughForm's: facilityId, isPractice, careHome, onDone.
 */
export default function WalkthroughEntry(props) {
  const { loading, access } = useOverseerAccess();
  const kind = useRef(null); // "plain" | "switched", fixed at the first real answer
  if (kind.current === null) {
    if (loading) return <Loading />;
    kind.current = access?.is_overseer === true ? "switched" : "plain";
  }
  return kind.current === "switched" ? <SwitchedEntry {...props} /> : <WalkthroughForm {...props} />;
}
