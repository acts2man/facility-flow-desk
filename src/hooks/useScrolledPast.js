import { useEffect, useState } from "react";

/**
 * True once the observed element has scrolled UP and out of view — i.e. the
 * user has scrolled past its bottom edge.
 *
 * Implemented with IntersectionObserver, deliberately NOT a scroll listener +
 * getBoundingClientRect(): the observer fires only on threshold crossings, so
 * there is no per-frame layout read on a page as heavy as the resident detail.
 *
 * The default root (viewport) is correct here even though the page scrolls
 * inside Layout's `<main overflow-y-auto>`: the intersection rect is clipped by
 * every ancestor's clip rect before it is compared to the root, so an element
 * scrolled out of that overflow container reports isIntersecting === false.
 *
 * The extra `boundingClientRect.top < 0` check distinguishes "scrolled past
 * upward" from "not yet reached, below the fold" — only the former should pin a
 * condensed header.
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
        setScrolledPast(!entry.isIntersecting && entry.boundingClientRect.top < 0);
      },
      { threshold: 0 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, enabled]);

  return scrolledPast;
}

export default useScrolledPast;
