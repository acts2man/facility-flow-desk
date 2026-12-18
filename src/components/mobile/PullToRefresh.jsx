import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

// Threshold (px) the user must pull past to trigger a refresh.
const TRIGGER = 72;
// Max visual offset, even if the user pulls further.
const MAX_OFFSET = 96;

// Lightweight pull-to-refresh wrapper for mobile screens.
// Detects a downward touch drag at the top of a scrollable container and
// calls onRefresh() when the user releases past the threshold. No external
// dependency — uses raw touch events.
//
// Usage:
//   <PullToRefresh onRefresh={() => qc.invalidateQueries()}>
//     <div>...scrollable content...</div>
//   </PullToRefresh>
//
// The wrapper itself is the scroll container (overflow-y: auto). Place it
// inside a parent that constrains its height (e.g., the mobile shell main).
export default function PullToRefresh({ onRefresh, children, className = "" }) {
  const ref = useRef(null);
  const startY = useRef(null);
  const pulling = useRef(false);
  const [offset, setOffset] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;

    const handleTouchStart = (e) => {
      if (refreshing) return;
      // Only start a pull gesture when we're already scrolled to the very top.
      if (el.scrollTop > 0) {
        startY.current = null;
        return;
      }
      startY.current = e.touches[0].clientY;
      pulling.current = false;
    };

    const handleTouchMove = (e) => {
      if (refreshing || startY.current == null) return;
      const dy = e.touches[0].clientY - startY.current;
      if (dy <= 0) {
        // Upward drag — let normal scrolling happen.
        setOffset(0);
        pulling.current = false;
        return;
      }
      // Downward drag at top: enter pull-to-refresh.
      pulling.current = true;
      // Resistance: divide by 2 so it feels weighty.
      const next = Math.min(dy / 2, MAX_OFFSET);
      setOffset(next);
      // Prevent the OS rubber-banding on iOS while we're handling the gesture.
      if (e.cancelable) e.preventDefault();
    };

    const handleTouchEnd = async () => {
      if (refreshing || !pulling.current) {
        startY.current = null;
        pulling.current = false;
        setOffset(0);
        return;
      }
      const shouldRefresh = offset >= TRIGGER;
      startY.current = null;
      pulling.current = false;

      if (shouldRefresh) {
        setRefreshing(true);
        // Pin the indicator while the refresh runs.
        setOffset(TRIGGER);
        try {
          await onRefresh?.();
        } catch (err) {
          console.error("PullToRefresh refresh failed:", err);
        } finally {
          setRefreshing(false);
          setOffset(0);
        }
      } else {
        setOffset(0);
      }
    };

    el.addEventListener("touchstart", handleTouchStart, { passive: true });
    el.addEventListener("touchmove", handleTouchMove, { passive: false });
    el.addEventListener("touchend", handleTouchEnd);
    el.addEventListener("touchcancel", handleTouchEnd);
    return () => {
      el.removeEventListener("touchstart", handleTouchStart);
      el.removeEventListener("touchmove", handleTouchMove);
      el.removeEventListener("touchend", handleTouchEnd);
      el.removeEventListener("touchcancel", handleTouchEnd);
    };
  }, [onRefresh, offset, refreshing]);

  // The indicator floats above the content, fading in as the user pulls.
  const indicatorOpacity = Math.min(offset / TRIGGER, 1);
  const triggerReady = offset >= TRIGGER || refreshing;

  return (
    <div
      ref={ref}
      className={`relative h-full overflow-y-auto mobile-scroll ${className}`}
      style={{
        // Transform the content downward while pulling; reset when released.
        // No transform at rest: a transform (or will-change: transform) makes this box the frame for every "fixed" bar inside it,
        // so those bars scrolled away with the page instead of staying on screen.
        transform: refreshing ? `translateY(${TRIGGER}px)` : offset > 0 ? `translateY(${offset}px)` : undefined,
        transition: pulling.current ? "none" : "transform 0.2s ease-out",
      }}
    >
      {(offset > 0 || refreshing) ? (
        <div
          aria-hidden="true"
          className="absolute left-0 right-0 flex items-center justify-center pointer-events-none"
          style={{
            top: `-${TRIGGER}px`,
            height: `${TRIGGER}px`,
            opacity: indicatorOpacity,
          }}
        >
          <Loader2
            className={`w-5 h-5 text-primary ${refreshing ? "animate-spin" : ""} ${triggerReady ? "" : "opacity-60"}`}
          />
        </div>
      ) : null}

      {children}
    </div>
  );
}
