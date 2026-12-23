import { useEffect } from "react";

// Phones only (mounted by the phone shell in Layout.jsx). A large figure in a
// stat tile ("$582,538.00") has no space to wrap at, so on a narrow tile it
// runs past the edge and is cut off. This shrinks such text, a pixel at a
// time, until it fits its box (never below MIN_PX). Text that already fits is
// never touched, so desktop and ordinary text are unchanged. Display only.
const SELECTOR = ":where(.text-xl, .text-2xl, .text-3xl, .text-4xl)";
const MIN_PX = 14;

function overflows(el) {
  const box = getComputedStyle(el).display === "inline" ? el.parentElement : el;
  if (!box) return false;
  return box.scrollWidth > box.clientWidth + 1;
}

export function fitLargeText(root) {
  for (const el of root.querySelectorAll(SELECTOR)) {
    if (el.closest('[data-phone-fit="off"]')) continue;
    if (!el.textContent || !overflows(el)) continue;
    let size = parseFloat(getComputedStyle(el).fontSize) || 0;
    while (size > MIN_PX && overflows(el)) {
      size -= 1;
      el.style.fontSize = `${size}px`;
      el.style.lineHeight = "1.2";
    }
    el.setAttribute("data-phone-fit", "shrunk");
  }
}

function resetShrunk(root) {
  for (const el of root.querySelectorAll('[data-phone-fit="shrunk"]')) {
    el.style.fontSize = "";
    el.style.lineHeight = "";
    el.removeAttribute("data-phone-fit");
  }
}

export default function PhoneFitText() {
  useEffect(() => {
    let frame = 0;
    const run = () => {
      frame = 0;
      fitLargeText(document.body);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(run);
    };
    const onResize = () => {
      resetShrunk(document.body);
      schedule();
    };
    schedule();
    // Figures arrive after data loads; watch content, not style (our own
    // font-size writes must not re-trigger the observer).
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener("resize", onResize);
    return () => {
      mo.disconnect();
      window.removeEventListener("resize", onResize);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return null;
}
