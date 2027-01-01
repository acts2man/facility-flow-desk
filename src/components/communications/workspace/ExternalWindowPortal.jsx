import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Opens a separate browser window (for a second screen) while `active` is true
 * and returns the element inside it to draw into (null until it is ready).
 * The page's stylesheets are copied across so it looks the same. `onClosed`
 * fires when the person closes that window, or when it could not open (a
 * popup blocker), so the caller can bring the content back inline.
 */
export function usePopupWindow(active, { title = "CRM", width = 760, height = 820, onClosed } = {}) {
  const [root, setRoot] = useState(null);
  const closedRef = useRef(onClosed);
  closedRef.current = onClosed;

  useEffect(() => {
    if (!active) return undefined;
    const left = Math.max(0, (window.screenX || 0) + 60);
    const top = Math.max(0, (window.screenY || 0) + 60);
    const win = window.open("", "", `popup=yes,width=${width},height=${height},left=${left},top=${top}`);
    if (!win) { closedRef.current?.("blocked"); return undefined; }
    win.document.title = title;
    win.document.documentElement.className = document.documentElement.className;
    win.document.body.style.margin = "0";
    document.querySelectorAll('link[rel="stylesheet"], style').forEach((node) => {
      win.document.head.appendChild(node.cloneNode(true));
    });
    const el = win.document.createElement("div");
    el.style.height = "100vh";
    el.style.display = "flex";
    el.style.flexDirection = "column";
    win.document.body.appendChild(el);
    setRoot(el);
    let done = false;
    const finish = () => { if (!done) { done = true; closedRef.current?.("closed"); } };
    const timer = setInterval(() => { if (win.closed) { clearInterval(timer); finish(); } }, 500);
    win.addEventListener("pagehide", finish);
    return () => {
      clearInterval(timer);
      done = true;
      setRoot(null);
      if (!win.closed) win.close();
    };
    // Open once each time `active` turns on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  return root;
}

/**
 * Renders its children inside a separate browser window. The children stay
 * part of THIS React tree, so state, the Protected box and every rule keep
 * working exactly as in the main window.
 */
export default function ExternalWindowPortal({ title, width, height, onClosed, children }) {
  const root = usePopupWindow(true, { title, width, height, onClosed });
  return root ? createPortal(children, root) : null;
}
