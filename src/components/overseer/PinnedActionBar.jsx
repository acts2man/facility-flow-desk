import React from "react";
import { cn } from "@/lib/utils";

/**
 * A bar pinned to the bottom of the screen on phones that holds the page's main action button, or two. Owner: Stamp chat (phone rules audit,
 * Troy 2026-12-03). No new dependency: plain Tailwind classes and CSS env().
 *
 * WHERE IT SITS. The phone shell (Layout.jsx, below Tailwind `md`) has a fixed bottom tab bar, 64px tall plus env(safe-area-inset-bottom), at
 * z-40, and pads <main> by that same amount. This bar is fixed directly ABOVE it: bottom = 64px + env(safe-area-inset-bottom). It is z-30, so
 * the tab bar, the drawer and sheets (z-40 and up) stay above it. From `md` up there is no tab bar and nothing is pinned or resized: the bar renders in the
 * page flow, where it is placed, and its buttons keep their own size.
 *
 * HOW MUCH ROOM IT TAKES. The bar is exactly 65px (8px padding + 48px buttons + 8px padding + 1px top border). It renders a spacer of the same
 * height first (phones only), so put it as the LAST thing inside the page content and nothing scrolls out of reach underneath it. The
 * 64px + safe-area padding the shell already adds for the tab bar is not repeated here.
 *
 * WHAT GOES IN IT. One or two <Button>s. Each child shares the width equally (flex-1) and is forced to 48px (h-12) with 16px text, so a caller
 * cannot drop a 36px button into it by accident. Anything taller than one row of 48px buttons does not fit the spacer: do not put it here.
 *
 * Props: children, className? (added to the bar), label? (aria-label, default "Main actions"), data-testid? (on the bar).
 */
export const PINNED_BAR_HEIGHT_PX = 65;
export const TAB_BAR_HEIGHT_PX = 64;

export default function PinnedActionBar({ children, className, label = "Main actions", "data-testid": testId = "pinned-action-bar" }) {
  return (
    <>
      {/* Matching room for the page content (phones only). It is empty, so it is hidden from screen readers. */}
      <div aria-hidden="true" data-testid={`${testId}-spacer`} className="md:hidden" style={{ height: PINNED_BAR_HEIGHT_PX }} />
      <div
        role="group"
        aria-label={label}
        data-testid={testId}
        className={cn(
          "flex gap-2",
          // Phones only (below md): pinned above the tab bar, children forced to 48px. From md up none of this applies and the bar is plain flow.
          "max-md:fixed max-md:inset-x-0 max-md:z-30 max-md:border-t max-md:border-border max-md:bg-card max-md:p-2",
          "max-md:[&>*]:!h-12 max-md:[&>*]:flex-1 max-md:[&>*]:text-base",
          className,
        )}
        style={{ bottom: `calc(${TAB_BAR_HEIGHT_PX}px + env(safe-area-inset-bottom))` }}
      >
        {children}
      </div>
    </>
  );
}
