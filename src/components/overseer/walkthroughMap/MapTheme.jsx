import React, { useEffect, useState } from "react";
import { OVERSEER_ACTION_BAR_BOTTOM } from "../OverseerActionBar";

// Colours, sizes and the "flash" from the Option B mockup Troy approved on 2026-12-18 (canvas boards B2-Map, B2-ResidentCheck,
// OptionB-Section). Kept in one place so the map, the section and the resident panels look like one screen.
export const C = {
  page: "#EFEBE3",
  navy: "#13294B",
  navySoft: "#1F3A5F",
  navyText: "#BFD3EE",
  navyText2: "#DCE6F4",
  yellow: "#FACC15",
  line: "#CBD5E1",
  green: "#15803D",
  greenDark: "#14532D",
  greenBg: "#F0FDF4",
  amberBg: "#FDE68A",
  amberEdge: "#D97706",
  amber: "#F59E0B",
  red: "#B91C1C",
  slate: "#334155",
};

/** Bar colours for one section on the map. */
export const SEG_BG = { done: "#4ADE80", started: C.yellow, open: "rgba(255,255,255,.22)" };

/** The "Everything else is met" box flashes (owner rule 2026-12-18) with this animation, four times. */
export const NUDGE_CLASS = "wt-nudge";
export function MapStyles() {
  return (
    <style>{`
@keyframes wtNudge{0%,100%{box-shadow:inset 0 0 0 0 rgba(245,158,11,0);background:${C.greenBg}}50%{box-shadow:inset 0 0 0 4px ${C.amber};background:#FEF3C7}}
.${NUDGE_CLASS}{animation:wtNudge .7s ease-in-out 4;background:#FEF3C7 !important;box-shadow:inset 0 0 0 3px ${C.amber}}
`}</style>
  );
}

/** A tick box drawn like the mockup's (26px, rounded). `tone`: null (empty), "met", "needs_attention", "not_met", "na". */
const BOX_TONE = {
  met: { background: C.green, borderColor: C.green },
  needs_attention: { background: "#B45309", borderColor: "#B45309" },
  not_met: { background: C.red, borderColor: C.red },
  na: { background: C.slate, borderColor: C.slate },
};
export function TickBox({ tone = null }) {
  return (
    <span
      aria-hidden="true"
      className="flex-none flex h-[26px] w-[26px] items-center justify-center rounded-[7px] border-[2.5px] border-slate-500 bg-white box-border"
      style={tone ? BOX_TONE[tone] : undefined}
    >
      {tone && (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
      )}
    </span>
  );
}

/** Tag under a ticked item. */
export const TAG_STYLE = {
  needs_attention: { background: C.amberBg, color: "#451A03" },
  not_met: { background: C.red, color: "#FFFFFF" },
  na: { background: C.slate, color: "#FFFFFF" },
};

/** Forms (Stage 4 mockup B3-Forms): Missing red, Out of date amber, Worn light amber with a brown edge, N/A slate. */
export const FORM_ON = {
  missing: { background: C.red, borderColor: "#7F1D1D", color: "#FFFFFF" },
  out_of_date: { background: C.amber, borderColor: "#B45309", color: "#451A03" },
  worn: { background: C.amberBg, borderColor: "#B45309", color: "#451A03" },
  na: { background: C.slate, borderColor: "#1E293B", color: "#FFFFFF" },
};
export const FORM_TAG_STYLE = {
  missing: { background: C.red, color: "#FFFFFF" },
  out_of_date: { background: C.amber, color: "#451A03" },
  worn: { background: C.amberBg, color: "#451A03", border: "1px solid #B45309" },
};

/**
 * The bottom bar of the map and of a section. On a phone it sits on top of the bottom tab bar (like OverseerActionBar);
 * elsewhere it is part of the page.
 */
/** How long after the last scroll the bottom bar comes back (owner decision 2026-12-18: hide while scrolling, back when stopped). */
export const FOOTER_RETURN_MS = 350;

/** true while the page is being scrolled; false again FOOTER_RETURN_MS after the last scroll. Off = always false. */
export function useScrolling(on) {
  const [scrolling, setScrolling] = useState(false);
  useEffect(() => {
    if (!on) return undefined;
    let t = null;
    const onScroll = () => {
      setScrolling(true);
      clearTimeout(t);
      t = setTimeout(() => setScrolling(false), FOOTER_RETURN_MS);
    };
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => { window.removeEventListener("scroll", onScroll, { capture: true }); clearTimeout(t); };
  }, [on]);
  return on && scrolling;
}

/** The bottom bar. On a phone it is pinned above the tab bar, slides away while she scrolls and comes back when she stops. */
export function MapFooter({ mobile, children }) {
  const hidden = useScrolling(!!mobile);
  return (
    <div
      data-testid="wt-map-footer"
      data-hidden={hidden ? "true" : "false"}
      aria-hidden={hidden || undefined}
      className={`${mobile ? "fixed inset-x-0 z-40 transition-transform duration-200 ease-out" : "rounded-2xl"} bg-white border-t border-[#D6DCE4] px-[14px] pt-3 pb-3 flex gap-[10px]`}
      style={mobile
        ? {
          bottom: OVERSEER_ACTION_BAR_BOTTOM,
          boxShadow: "0 -6px 16px rgba(15,23,42,.08)",
          transform: hidden ? "translateY(calc(100% + 120px))" : "translateY(0)",
          pointerEvents: hidden ? "none" : undefined,
        }
        : { boxShadow: "0 -6px 16px rgba(15,23,42,.08)" }}
    >
      {children}
    </div>
  );
}
