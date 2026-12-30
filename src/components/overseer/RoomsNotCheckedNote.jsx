import React from "react";
// Review step, a home with no Home Setup saved (owner rule 2026-12-29): the CRM cannot tell which rooms the home has, so it lists
// the rooms with no answer. A warning only; Submit is not stopped by it. Rules: roomsNotChecked() in src/lib/walkthroughSections.js.
export default function RoomsNotCheckedNote({ rooms }) {
  if (!rooms || !rooms.length) return null;
  return (
    <div role="status" data-testid="rooms-not-checked" className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-1">
      <p className="text-sm font-semibold text-amber-800">Home Setup is not saved for this home.</p>
      <p className="text-sm text-amber-800">
        The CRM cannot tell which rooms this home has. These rooms have no answers: {rooms.join(", ")}. If the home has one of them,
        go back and check it. Ask leadership to fill in Home Setup on the care home page.
      </p>
    </div>
  );
}
