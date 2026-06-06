import { useEffect, useState } from "react";

// Tailwind default breakpoints; mobile activates BELOW md (768px).
// See MOBILE_CHANGELOG.md / Phase 1 notes for why the cutoff moved from `lg` to `md`.
const MOBILE_MAX = 767;
const TABLET_MAX = 1023;

function readViewport() {
  if (typeof window === "undefined") {
    return { width: 0, height: 0, isMobile: false, isTablet: false, isDesktop: true, orientation: "landscape" };
  }
  const width = window.innerWidth;
  const height = window.innerHeight;
  return {
    width,
    height,
    isMobile: width <= MOBILE_MAX,
    isTablet: width > MOBILE_MAX && width <= TABLET_MAX,
    isDesktop: width > TABLET_MAX,
    orientation: width >= height ? "landscape" : "portrait",
  };
}

// Returns { isMobile, isTablet, isDesktop, width, height, orientation }.
// One listener per mount; debounced via requestAnimationFrame to avoid layout thrash.
export function useViewport() {
  const [viewport, setViewport] = useState(() => readViewport());

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setViewport(readViewport()));
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    setViewport(readViewport());
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, []);

  return viewport;
}
