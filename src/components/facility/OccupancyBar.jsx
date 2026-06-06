import React from "react";
import { Progress } from "@/components/ui/progress";

export default function OccupancyBar({ total, occupied, showCounts = true }) {
  const pct = total > 0 ? Math.round((occupied / total) * 100) : 0;

  const color =
    pct >= 90 ? "bg-red-500" :
    pct >= 70 ? "bg-amber-500" :
    "bg-emerald-500";

  return (
    <div className="space-y-1">
      <div className="relative h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={`h-full rounded-full transition-all ${color}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {showCounts && (
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>{occupied} occupied</span>
          <span>{pct}%</span>
        </div>
      )}
    </div>
  );
}