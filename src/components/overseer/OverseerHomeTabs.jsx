import React, { useEffect, useState } from "react";
import OverseerToday from "./OverseerToday";
import WalkthroughEntry from "./WalkthroughEntry";
import LeadershipWalkthroughs from "./LeadershipWalkthroughs";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { listForHome } from "@/lib/overseerPortalApi";
import { facilityArg } from "@/lib/overseerWalkthroughLogic";

function PastWalkthroughs({ facilityId, isPractice }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    let live = true;
    listForHome(facilityArg(isPractice, facilityId)).then((r) => { if (live) setRows(r?.ok ? r.walkthroughs || [] : []); });
    return () => { live = false; };
  }, [facilityId, isPractice]);
  if (!rows || rows.length === 0) return null;
  return (
    <div className="space-y-1">
      <h3 className="font-semibold text-sm">Past walkthroughs</h3>
      {rows.map((w) => (
        <div key={w.id} className="text-sm rounded border p-2">
          Week of {w.week_start} - {w.status}{w.is_practice ? " (practice)" : ""} - Met {w.counts?.met ?? 0}, Needs attention {w.counts?.needs_attention ?? 0}, Not met {w.counts?.not_met ?? 0}
        </div>
      ))}
    </div>
  );
}

/** Props: { facilityId, isPractice, careHome, tab: "today" | "walkthrough" } */
export default function OverseerHomeTabs({ facilityId = null, isPractice = false, careHome, tab = "today" }) {
  // Same cached query the care-home page already ran (no extra request). Leadership reads a home's submitted walkthroughs;
  // everyone else, the overseer included, gets exactly the form and list below.
  const { access } = useOverseerAccess();
  const leadershipView = !isPractice && access?.is_leadership === true;
  if (tab === "walkthrough" && leadershipView) {
    return (
      <div className="space-y-4">
        <LeadershipWalkthroughs facilityId={facilityId} />
      </div>
    );
  }
  if (tab === "walkthrough") {
    return (
      <div className="space-y-4">
        <WalkthroughEntry facilityId={facilityId} isPractice={isPractice} careHome={careHome} />
        <PastWalkthroughs facilityId={facilityId} isPractice={isPractice} />
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <OverseerToday facilityId={facilityId} isPractice={isPractice} />
    </div>
  );
}
