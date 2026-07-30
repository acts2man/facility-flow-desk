import { useEffect, useState } from "react";

/**
 * Nearest ancestor that actually scrolls, or null for the viewport.
 *
 * Used as the IntersectionObserver root so that "out of view" and the
 * scrolled-past direction check are both measured against the box the content
 * really scrolls in (Layout's `<main overflow-y-auto>`), not the viewport.
 */
function nearestScrollableAncestor(el) {
  let node = el.parentElement;
  while (node) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return node;
    node = node.parentElement;
  }
  return null;
}

/**
 * True once the observed element has scrolled UP and out of view — i.e. the
 * user has scrolled past its bottom edge.
 *
 * Implemented with IntersectionObserver, deliberately NOT a scroll listener +
 * getBoundingClientRect(): the observer fires only on threshold crossings, so
 * there is no per-frame layout read on a page as heavy as the resident detail.
 *
 * ── Why the root and the comparison must both be root-relative ──────────────
 * The direction check exists to distinguish "scrolled past upward" (pin the
 * bar) from "not reached yet, below the fold" (do not pin). It cannot compare
 * against viewport 0: this page scrolls inside `<main overflow-y-auto>`, whose
 * top edge sits ~64px down the viewport under the app header. An element that
 * has just scrolled out of that container still reports a POSITIVE
 * boundingClientRect.top (it is behind the app header, above the scrollport but
 * below viewport 0). Because IntersectionObserver only fires on threshold
 * crossings, the entry then latches at that positive value and a `top < 0` test
 * never becomes true — the bar would simply never appear. Verified in Chromium:
 * a sentinel at scrollTop 300 reported isIntersecting=false with top=+19.
 *
 * So: observe against the scroll container as root, and compare the target's
 * top to `rootBounds.top` rather than to 0. Same guard, correct frame of
 * reference. (With no scrollable ancestor, rootBounds.top is 0 and this reduces
 * to the plain viewport comparison.)
 *
 * Works with a zero-height sentinel — confirmed in Chromium that a 0px-tall
 * target still reports isIntersecting true/false across the boundary.
 *
 * @param {React.RefObject<Element>} ref  element to observe
 * @param {boolean} [enabled=true]        skip observing (e.g. while loading)
 * @returns {boolean}
 */
export function useScrolledPast(ref, enabled = true) {
  const [scrolledPast, setScrolledPast] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) {
      setScrolledPast(false);
      return undefined;
    }
    if (typeof IntersectionObserver === "undefined") return undefined;

    const observer = new IntersectionObserver(
      ([entry]) => {
        // rootBounds is null in some cross-origin cases; 0 is the viewport-root
        // equivalent and keeps the comparison well-defined.
        const rootTop = entry.rootBounds ? entry.rootBounds.top : 0;
        setScrolledPast(!entry.isIntersecting && entry.boundingClientRect.top < rootTop);
      },
      { root: nearestScrollableAncestor(el), threshold: 0 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, enabled]);

  return scrolledPast;
}

export default useScrolledPast;
