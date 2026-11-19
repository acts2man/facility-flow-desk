import React from "react";
import { pipelineChip } from "@/lib/mcLongTermTrackView";

// The MasterCare Long-Term chip on a pipeline card / Work-list row.
//
// It renders for a MasterCare Long-Term lead and for nothing else: `isMcLt`
// false returns null, so a Recuperative lead, a private-pay lead and a lead
// with no payer look exactly as they did before this PR. The rule itself lives
// in pipelineChip() (pure, in mcLongTermTrackView.js) — this file only paints
// it.
//
// Two looks, deliberately different in weight:
//   • teal, named stage — the track is running;
//   • quiet grey "MC-LT: not started" — the lead is on MasterCare Long-Term but
//     its track has not been started, which is itself the thing to do.
//
// `leadStatus` suppresses only that second one on a FINISHED lead (Placed /
// Closed – Lost): there is nothing left to start there. A lead that HAS a track
// keeps its stage chip whatever its status. The rule is in pipelineChip().
//
// This chip NEVER shows a navigator name, phone, email or any note: those are
// not in mc_lt_track_list's result at all (see that migration's header).
const STYLES = {
  stage: "bg-teal-50 text-teal-700 border-teal-200",
  not_started: "bg-muted text-muted-foreground border-border",
};

export default function McLtStageChip({ isMcLt, entry, leadStatus = null, className = "" }) {
  const chip = pipelineChip({ isMcLt, entry, leadStatus });
  if (chip.kind === "none") return null;

  return (
    <span
      title={chip.title || undefined}
      className={`inline-flex items-center shrink-0 max-w-full truncate rounded-full border px-2 py-0.5 text-[11px] font-medium ${STYLES[chip.kind]} ${className}`}
    >
      {chip.text}
    </span>
  );
}
