import React, { Suspense, lazy, useEffect, useReducer, useRef } from "react";
import { Loader2 } from "lucide-react";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useOverseerRules } from "@/hooks/useOverseerRules";
import { pageOpen } from "@/lib/overseerAccess";
import WalkthroughForm from "./WalkthroughForm";

// The guided visit is its own chunk: with the switch off it is never downloaded.
const GuidedVisit = lazy(() => import("./visit/GuidedVisit"));

/** The overseer_rule page switch that turns the guided visit on (read through overseer_rules_public(); "false" until Troy flips it). */
export const VISIT_GUIDE_PAGE = "visit_guide";
/**
 * How long the entry waits for the access and rules reads before it gives up and shows the plain checklist. The plain form is what an overseer sees
 * today, immediately, so a slow or silent read must never leave her on a spinner.
 */
export const ENTRY_WAIT_MS = 4000;

const Loading = () => <div data-testid="walkthrough-entry-loading" className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading...</div>;

// Only an overseer reads the switch (anyone else never makes the request). Kept apart so a non-overseer's screen calls no rules hook at all.
// It writes the decision into the shared `choice` ref, once, and never changes it.
function SwitchedEntry({ choice, rest }) {
  const { rules, loading } = useOverseerRules();
  if (choice.current === null && !loading) choice.current = pageOpen(rules, VISIT_GUIDE_PAGE) ? "guided" : "plain";
  if (choice.current === null) return <Loading />;
  if (choice.current === "guided") return <Suspense fallback={<Loading />}><GuidedVisit {...rest} /></Suspense>;
  return <WalkthroughForm {...rest} />;
}

/**
 * Where a walkthrough opens: today's plain checklist (WalkthroughForm), or the guided visit.
 * The guided visit opens ONLY for an overseer, and only when the switch `page_open.visit_guide` is on. Everything else opens the plain checklist,
 * exactly as before: the switch off, missing, unreadable or in the wrong shape; a failed read; a login that is not an overseer; and a read that is
 * still unanswered after ENTRY_WAIT_MS (4 seconds), which covers a slow or silent network.
 *
 * The choice is made ONCE per mount and kept for the whole visit: an answer that arrives after the wait is ignored, and flipping the switch while she
 * is on the screen never swaps it. Props are WalkthroughForm's: facilityId, isPractice, careHome, onDone.
 */
export default function WalkthroughEntry(props) {
  const { loading, access } = useOverseerAccess();
  const kind = useRef(null); // "plain" | "switched" | null: which tree this mount renders. Fixed once, so the form is never remounted by a later answer.
  const choice = useRef(null); // "plain" | "guided" | null (not decided yet): written once, by SwitchedEntry or by the wait limit
  const [, rerender] = useReducer((n) => n + 1, 0);

  // The wait limit. It covers both reads (access, then the switch). Whatever is undecided when it ends becomes the plain form for good.
  useEffect(() => {
    const t = setTimeout(() => {
      if (choice.current === null) choice.current = "plain";
      if (kind.current === null) kind.current = "plain";
      rerender();
    }, ENTRY_WAIT_MS);
    return () => clearTimeout(t);
  }, []);

  if (kind.current === null) {
    if (loading) return <Loading />;
    kind.current = access?.is_overseer === true ? "switched" : "plain"; // not an overseer, or no usable answer: plain
  }
  return kind.current === "switched" ? <SwitchedEntry choice={choice} rest={props} /> : <WalkthroughForm {...props} />;
}
