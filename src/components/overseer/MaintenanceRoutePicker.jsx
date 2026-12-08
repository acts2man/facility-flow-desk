import React from "react";
import { MAINTENANCE_ROUTES, ROUTE_LABELS, ROUTE_PROMPT } from "@/lib/overseerWalkthroughLogic";

/**
 * "Who handles this repair?" for one maintenance finding (Needs attention / Not met).
 * Two tick boxes that work as one choice: ticking one unticks the other, and unticking the ticked one leaves nothing picked.
 * NEITHER is ticked until the overseer ticks it. The row (and the server) refuse to move on while nothing is picked.
 * Props: value ("self" | "refer" | null), onChange(value | null), disabled.
 * Kept separate from WalkthroughItemRow so the screen rewrites in flight can take it in unchanged.
 */
export default function MaintenanceRoutePicker({ value = null, onChange, disabled = false }) {
  return (
    <fieldset
      className={`rounded-md border p-3 space-y-1 ${value ? "border-slate-200" : "border-amber-300 bg-amber-50"}`}
      data-testid="maintenance-route"
    >
      <legend className="px-1 text-sm font-semibold">{ROUTE_PROMPT}</legend>
      {MAINTENANCE_ROUTES.map((route) => (
        <label key={route} className="flex items-center gap-3 text-sm max-md:min-h-[44px]">
          <input
            type="checkbox"
            className="h-5 w-5"
            checked={value === route}
            disabled={disabled}
            onChange={(e) => onChange?.(e.target.checked ? route : null)}
          />
          {ROUTE_LABELS[route]}
        </label>
      ))}
    </fieldset>
  );
}
