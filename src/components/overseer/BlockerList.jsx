import React from "react";
// Everything that is stopping Submit, one tappable line each. Tapping a line takes her to that item (or that person row).
// Phone rule: each line is a full-width 44px tap target. The plain reason is written under the item's name.
export function blockerHeading(n) {
  return n === 1 ? "1 thing to fix before you can send this:" : `${n} things to fix before you can send this:`;
}

export default function BlockerList({ blockers, onJump }) {
  if (!blockers || !blockers.length) return null;
  return (
    <div role="alert" data-testid="blocker-list" className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2">
      <p className="text-sm font-semibold text-red-700">{blockerHeading(blockers.length)}</p>
      <ul className="space-y-1">
        {blockers.map((b) => (
          <li key={`${b.item.id}:${b.rowKey || ""}`}>
            <button
              type="button"
              data-testid="blocker-jump"
              onClick={() => onJump(b)}
              className="w-full min-h-[44px] text-left rounded-md bg-white border border-red-200 px-3 py-2 text-sm"
            >
              <span className="font-medium text-foreground">{b.item.label}{b.rowKey ? ` (${b.rowLabel || "new row"})` : ""}</span>
              <span className="block text-xs text-red-700">{b.message}</span>
              <span className="block text-xs text-muted-foreground underline">Tap to go there</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
