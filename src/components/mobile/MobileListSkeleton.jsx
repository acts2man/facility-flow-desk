// Skeleton placeholder for any mobile list / dashboard while data loads.
//
// Replaces the inline pattern that was repeated 6+ times across Phase 1–6:
//
//   <ul className="space-y-2 animate-pulse">
//     {Array.from({ length: 4 }).map((_, i) => (
//       <li key={i} className="h-20 bg-muted rounded-xl" />
//     ))}
//   </ul>
//
// Use:
//   <MobileListSkeleton />                       // 4 rows, h-20 each
//   <MobileListSkeleton rows={6} height="h-14"/> // custom

// @param {object} props
// @param {number} [props.rows]     number of skeleton rows (default 4)
// @param {string} [props.height]   Tailwind height class for each row (default "h-20")
// @param {string} [props.className] optional extra class on the wrapper
export default function MobileListSkeleton({ rows = 4, height = "h-20", className = "" }) {
  return (
    <ul className={`space-y-2 animate-pulse ${className}`} aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => (
        <li key={i} className={`${height} bg-muted rounded-xl`} />
      ))}
    </ul>
  );
}
