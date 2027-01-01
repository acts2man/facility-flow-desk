import React, { useCallback, useEffect, useRef, useState } from "react";
import { X, Maximize2, Minimize2, ExternalLink, Undo2 } from "lucide-react";
import { createPortal } from "react-dom";
import { usePopupWindow } from "./ExternalWindowPortal";

const NARROW_BREAKPOINT_PX = 900;

// Minimum amount of the title bar (in px) that must remain inside the
// viewport when the user drags the window. This is what makes the window
// "always reachable" — you can never push it so far off-screen that you
// can't grab the title bar to drag it back.
const KEEP_VISIBLE_X = 80;
const KEEP_VISIBLE_Y = 40;

function useNarrow() {
  const [n, setN] = useState(() =>
    typeof window !== "undefined" && window.innerWidth < NARROW_BREAKPOINT_PX
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const h = () => setN(window.innerWidth < NARROW_BREAKPOINT_PX);
    window.addEventListener("resize", h);
    return () => window.removeEventListener("resize", h);
  }, []);
  return n;
}

/**
 * PopoutCompose
 *
 * Floating compose window inspired by Outlook / Gmail. Three layout modes:
 *   - floating: ~600x520, anchored bottom-right of the workspace by default,
 *     DRAGGABLE by title bar; NO backdrop so the user can still see and
 *     scroll the thread behind it.
 *   - fullscreen: centered overlay at 80% of the workspace size, dim
 *     backdrop. Drag position is preserved but ignored while expanded —
 *     returning to floating restores the last dragged position.
 *   - narrow: <900px viewports always render as a full-bleed sheet — a
 *     tiny floating window on a phone-sized screen would be unusable, and
 *     drag is disabled.
 *
 * Drag is implemented inline (no library) since the only interactive
 * surface is the title bar. mousedown on title-bar empty space starts a
 * drag; mousedown on a button bubbles to the button handler instead.
 * Position is clamped so at least KEEP_VISIBLE_X / KEEP_VISIBLE_Y of the
 * title bar always stay inside the viewport — the window can never be
 * pushed somewhere unreachable.
 */
export default function PopoutCompose({
  open,
  title,
  fullScreen,
  onToggleFullScreen,
  onAttemptClose,
  children,
  themeClass = "",
}) {
  const narrow = useNarrow();
  const effectiveFullScreen = fullScreen || narrow;

  // `null` = use the default bottom-right anchor. Once the user drags the
  // window we switch to absolute (top/left) positioning and remember the
  // dragged position across fullscreen toggles. We deliberately do NOT
  // persist this across reloads or thread switches — that would surprise
  // the user more than it would help.
  const [dragPos, setDragPos] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const windowRef = useRef(null);
  const dragStateRef = useRef(null);

  // "Open in its own window" (second screen). The composer is drawn through a
  // portal into ONE host element that we move between this page and the new
  // window, so it is never remounted: typed text, attachments and the
  // Protected box stay exactly as they are.
  const [popped, setPopped] = useState(false);
  const [host] = useState(() => {
    const el = document.createElement("div");
    el.style.cssText = "flex:1;min-height:0;display:flex;flex-direction:column;";
    return el;
  });
  const inlineRef = useRef(null);
  const popupRoot = usePopupWindow(popped, { title: title || "New message", onClosed: () => setPopped(false) });
  useEffect(() => {
    if (popped && popupRoot) {
      popupRoot.className = themeClass;
      popupRoot.style.background = "hsl(var(--card))";
    }
    const target = popped && popupRoot ? popupRoot : inlineRef.current;
    if (target && host.parentNode !== target) target.appendChild(host);
  });

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") onAttemptClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onAttemptClose]);

  // Clamp an absolute (top, left) so the title bar always remains reachable
  // inside the current viewport. Pure function — no side effects.
  const clampPos = useCallback((x, y, w) => {
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const vh = typeof window !== "undefined" ? window.innerHeight : 768;
    const minX = KEEP_VISIBLE_X - w;
    const maxX = vw - KEEP_VISIBLE_X;
    const minY = 0;
    const maxY = vh - KEEP_VISIBLE_Y;
    return {
      x: Math.min(maxX, Math.max(minX, x)),
      y: Math.min(maxY, Math.max(minY, y)),
    };
  }, []);

  // If the user shrinks the viewport while the window is parked off in a
  // corner the position can suddenly violate the clamp. Re-clamp on every
  // resize so the title bar is never lost. Skipped while fullscreen/narrow
  // because position isn't applied in those modes.
  useEffect(() => {
    if (!open || effectiveFullScreen || !dragPos) return;
    const onResize = () => {
      const el = windowRef.current;
      const w = el ? el.getBoundingClientRect().width : 620;
      setDragPos(prev => prev ? clampPos(prev.x, prev.y, w) : prev);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open, effectiveFullScreen, dragPos, clampPos]);

  function onTitleMouseDown(e) {
    // Ignore right/middle button drags and any mousedown that originated on
    // a control inside the title bar (close, expand, pop-out). Without this
    // check the buttons would still fire their click — mouseup unblocks the
    // click event — but the cursor would briefly read as `move`, and any
    // tiny mouse movement would trigger a drag that the user didn't intend.
    if (e.button !== 0) return;
    if (e.target.closest && e.target.closest("button")) return;
    if (effectiveFullScreen) return;
    const el = windowRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragStateRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      initialX: rect.left,
      initialY: rect.top,
      width: rect.width,
    };
    setIsDragging(true);
    e.preventDefault();

    const onMove = (ev) => {
      const ds = dragStateRef.current;
      if (!ds) return;
      const nx = ds.initialX + (ev.clientX - ds.startX);
      const ny = ds.initialY + (ev.clientY - ds.startY);
      setDragPos(clampPos(nx, ny, ds.width));
    };
    const onUp = () => {
      dragStateRef.current = null;
      setIsDragging(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  if (!open) return null;

  // ─── Floating mode: anchored bottom-right by default, draggable. ────────
  // Once the user has dragged it we drop the bottom/right anchor and
  // position via top/left so the dragged spot wins.
  const floatingStyle = {
    position: "fixed",
    ...(dragPos
      ? { top: `${dragPos.y}px`, left: `${dragPos.x}px` }
      : { bottom: "1.25rem", right: "1.5rem" }),
    width: "min(620px, calc(100vw - 3rem))",
    height: "min(540px, calc(100vh - 5rem))",
    zIndex: 70,
    display: "flex", flexDirection: "column",
    background: "hsl(var(--card))",
    border: "1px solid var(--comms-hairline, hsl(var(--border)))",
    borderRadius: "12px",
    boxShadow: "var(--comms-elev, 0 20px 50px rgba(0,0,0,0.30))",
    overflow: "hidden",
  };

  // ─── Fullscreen mode: centered ~80%, dim backdrop ───────────────────────
  // Ignores dragPos by design — when the user expands, they want the
  // window centered. The dragged position is restored when they un-expand.
  const fullScreenStyle = {
    position: "fixed",
    top: "50%", left: "50%",
    transform: "translate(-50%, -50%)",
    width: "min(1100px, 92vw)",
    height: "min(820px, 88vh)",
    zIndex: 71,
    display: "flex", flexDirection: "column",
    background: "hsl(var(--card))",
    border: "1px solid var(--comms-hairline, hsl(var(--border)))",
    borderRadius: "16px",
    boxShadow: "var(--comms-elev, 0 30px 80px rgba(0,0,0,0.40))",
    overflow: "hidden",
  };

  // ─── Narrow mode: full-bleed sheet ──────────────────────────────────────
  const narrowSheetStyle = {
    position: "fixed",
    top: 0, left: 0, right: 0, bottom: 0,
    zIndex: 71,
    display: "flex", flexDirection: "column",
    background: "hsl(var(--card))",
    overflow: "hidden",
  };

  const windowStyle = narrow ? narrowSheetStyle : (effectiveFullScreen ? fullScreenStyle : floatingStyle);
  // Faint accent ring while dragging so the user sees the grab landed.
  if (isDragging) {
    windowStyle.boxShadow = "0 24px 64px rgba(0,0,0,0.40), 0 0 0 1px hsl(var(--foreground)/0.25)";
  }

  // The title bar is the grab handle on floating mode. In fullscreen /
  // narrow modes there's nothing to drag, so the cursor stays default and
  // mousedown is a no-op (early-return inside onTitleMouseDown).
  const titleCursor = effectiveFullScreen ? "default" : (isDragging ? "grabbing" : "move");

  return (
    <>
      {/* Backdrop — only in fullscreen / narrow modes. Floating mode skips
          the dim so the reading pane remains visible and scrollable. */}
      {(effectiveFullScreen) && (
        <div
          onClick={onAttemptClose}
          style={{
            position: "fixed", inset: 0,
            background: "rgba(0,0,0,0.45)",
            zIndex: 70,
          }}
        />
      )}

      <div
        ref={windowRef}
        role="dialog"
        aria-label="Compose message"
        aria-modal={effectiveFullScreen ? "true" : "false"}
        className={themeClass}
        style={windowStyle}
      >
        {/* Ambient sheen — faint luminous edge along the top of the window */}
        <div aria-hidden style={{ height: "1px", flexShrink: 0, background: "var(--comms-ambient)" }} />
        {/* Title bar — drag handle on floating mode. */}
        <div
          onMouseDown={onTitleMouseDown}
          style={{
            display: "flex", alignItems: "center", gap: "0.5rem",
            padding: "0.5rem 0.75rem",
            background: "hsl(var(--card))",
            borderBottom: "1px solid hsl(var(--border))",
            flexShrink: 0,
            userSelect: "none",
            cursor: titleCursor,
          }}
        >
          <span style={{
            flex: 1, minWidth: 0,
            fontSize: "0.8125rem", fontWeight: "600",
            color: "hsl(var(--foreground))",
            overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            pointerEvents: "none",
          }}>
            {title || "New message"}
          </span>

          <button
            type="button"
            onClick={() => setPopped(p => !p)}
            title={popped ? "Bring back into this window" : "Pop out: open in its own window you can drag to another screen"}
            aria-label={popped ? "Bring back into this window" : "Open in its own window"}
            style={{ ...titleBtnStyle, width: "auto", padding: "0 0.5rem", color: "hsl(var(--primary))" }}
            onMouseEnter={(e) => e.currentTarget.style.background = "hsl(var(--muted)/0.5)"}
            onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}
          >
            {popped
              ? <Undo2 style={{ width: "0.9rem", height: "0.9rem" }} />
              : <ExternalLink style={{ width: "0.9rem", height: "0.9rem" }} />}
            <span style={{ marginLeft: "0.25rem", fontSize: "0.75rem", fontWeight: 600 }}>{popped ? "Bring back" : "Pop out"}</span>
          </button>

          {!narrow && (
            <button
              type="button"
              onClick={onToggleFullScreen}
              title={effectiveFullScreen ? "Restore" : "Expand"}
              aria-label={effectiveFullScreen ? "Restore window" : "Expand to full screen"}
              style={titleBtnStyle}
              onMouseEnter={(e) => e.currentTarget.style.background = "hsl(var(--muted)/0.5)"}
              onMouseLeave={(e) => e.currentTarget.style.background = "transparent"}
            >
              {effectiveFullScreen
                ? <Minimize2 style={{ width: "0.9rem", height: "0.9rem" }} />
                : <Maximize2 style={{ width: "0.9rem", height: "0.9rem" }} />}
            </button>
          )}

          <button
            type="button"
            onClick={onAttemptClose}
            title="Close"
            aria-label="Close compose window"
            style={titleBtnStyle}
            onMouseEnter={(e) => { e.currentTarget.style.background = "hsl(var(--destructive)/0.15)"; e.currentTarget.style.color = "hsl(var(--destructive))"; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "hsl(var(--muted-foreground))"; }}
          >
            <X style={{ width: "1rem", height: "1rem" }} />
          </button>
        </div>

        {/* Body */}
        <div ref={inlineRef} style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          {popped && (
            <div style={{ padding: "1rem", fontSize: "0.8125rem", color: "hsl(var(--muted-foreground))" }}>
              This message is open in its own window.{" "}
              <button type="button" onClick={() => setPopped(false)} style={{ textDecoration: "underline", cursor: "pointer", background: "none", border: "none", color: "inherit" }}>
                Bring it back
              </button>
            </div>
          )}
        </div>
        {createPortal(children, host)}
      </div>
      {/* Light "email canvas" rules for any composer editor rendered inside
          the popout. Mirror of the block in ThreadComposer / ComposeEmailModal
          so the shell itself carries the rule — any future composer dropped
          in here that opts in with `className="composer-editor-light"` picks
          it up. Container styling only; nothing here lands in innerHTML. */}
      <style>{`
        .composer-editor-light { background: #ffffff !important; color: #1a1a1a !important; }
        .composer-editor-light[data-placeholder]:empty:before { color: #6b7280 !important; }
        .composer-editor-light p { margin: 0.5rem 0; }
        .composer-editor-light a { text-decoration: underline; color: #0b57d0; }
        .composer-editor-light img { max-width: 100%; height: auto; border-radius: 0.25rem; }
        .composer-editor-light blockquote { border-left: 4px solid #dadce0; padding-left: 0.75rem; color: #5f6368; }
        .composer-editor-light table { max-width: 100%; }
        .composer-editor-light th,
        .composer-editor-light td,
        .composer-editor-light h1,
        .composer-editor-light h2,
        .composer-editor-light h3,
        .composer-editor-light li { color: #1a1a1a; }
      `}</style>
    </>
  );
}

const titleBtnStyle = {
  width: "28px", height: "28px",
  display: "flex", alignItems: "center", justifyContent: "center",
  background: "transparent", border: "none",
  borderRadius: "0.375rem",
  color: "hsl(var(--muted-foreground))",
  // Override the title bar's `cursor: move` so the buttons clearly read
  // as clickable controls rather than grab handles.
  cursor: "pointer",
  transition: "background 120ms ease, color 120ms ease",
  padding: 0,
};
