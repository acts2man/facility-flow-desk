import React from 'react';

// A loud, unmistakable "2× DOUBLE SHIFT" badge shown anywhere a timecard is
// displayed, so it is obvious in review and on the payroll dashboard WHY one
// work_date paid two daily rates. The approval reason is surfaced on hover
// (native title tooltip) and read out for assistive tech.
//
// Renders nothing unless the timecard is actually flagged double_shift, so it is
// safe to drop into any timecard row/card unconditionally: <DoubleShiftBadge tc={tc} />.
export default function DoubleShiftBadge({ tc, className = '' }) {
  if (!tc?.double_shift) return null;
  const reason = (tc.double_shift_reason || '').trim();
  const hover = reason ? `Double shift approved — 2× daily rate. Reason: ${reason}` : 'Double shift approved — 2× daily rate';
  return (
    <span
      title={hover}
      aria-label={hover}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-orange-100 text-orange-800 border border-orange-300 dark:bg-orange-950 dark:text-orange-200 dark:border-orange-800 ${className}`}
    >
      2× Double shift
    </span>
  );
}
