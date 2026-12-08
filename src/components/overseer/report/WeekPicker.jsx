import React from "react";
import { addDays, fmtWeek } from "./reportLogic";

/** Read-only week control: Earlier / Later buttons and a dropdown of Mondays. `options` is newest first. */
export default function WeekPicker({ week, options, onChange }) {
  const shown = options.includes(week) ? options : [week, ...options];
  const newest = options[0];
  return (
    <>
      <button type="button" className="text-sm underline" data-testid="week-prev" onClick={() => onChange(addDays(week, -7))}>
        Earlier week
      </button>
      <select
        aria-label="Week" className="border rounded-md px-2 py-1 text-sm bg-background"
        value={week} onChange={(e) => onChange(e.target.value)} data-testid="week-select"
      >
        {shown.map((w) => <option key={w} value={w}>{fmtWeek(w)}</option>)}
      </select>
      <button
        type="button" className="text-sm underline disabled:opacity-40 disabled:no-underline" data-testid="week-next"
        disabled={week >= newest} onClick={() => onChange(addDays(week, 7))}
      >
        Later week
      </button>
    </>
  );
}
