import React, { useState } from "react";
import { ChevronRight, ChevronLeft } from "lucide-react";

/**
 * 4px-wide vertical drag handle for column resizing. The visible track stays
 * subtle until hovered/active, then picks up the accent color. We render an
 * invisible 8px hit zone underneath so the handle is easier to grab without
 * cluttering the seam.
 */
export default function ResizeHandle({ onMouseDown, ariaLabel = "Resize column", onToggle, toggleLabel, toggleDirection = "right" }) {
  const [hover, setHover] = useState(false);
  const [active, setActive] = useState(false);

  const handleDown = (e) => {
    setActive(true);
    onMouseDown(e);
    const release = () => {
      setActive(false);
      window.removeEventListener("mouseup", release);
    };
    window.addEventListener("mouseup", release);
  };

  return (
    <div
      role="separator"
      aria-label={ariaLabel}
      aria-orientation="vertical"
      onMouseDown={handleDown}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        position: "relative",
        width: "4px",
        flexShrink: 0,
        cursor: "col-resize",
        background: (active || hover)
          ? "hsl(var(--foreground)/0.18)"
          : "hsl(var(--border))",
        transition: "background 120ms ease",
        zIndex: 5,
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 0, bottom: 0,
          left: "-2px", right: "-2px",
        }}
      />
      {onToggle && (
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={onToggle}
          title={toggleLabel}
          aria-label={toggleLabel}
          style={{
            position: "absolute", top: "50%", left: "50%",
            transform: "translate(-50%, -50%)",
            width: "18px", height: "44px", padding: 0,
            display: "flex", alignItems: "center", justifyContent: "center",
            borderRadius: "9px",
            border: "1px solid hsl(var(--border))",
            background: "hsl(var(--card))",
            color: "hsl(var(--foreground))",
            cursor: "pointer", zIndex: 6,
          }}
        >
          {toggleDirection === "right" ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
        </button>
      )}
    </div>
  );
}
