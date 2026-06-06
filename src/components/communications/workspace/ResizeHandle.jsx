import React, { useState } from "react";

/**
 * 4px-wide vertical drag handle for column resizing. The visible track stays
 * subtle until hovered/active, then picks up the accent color. We render an
 * invisible 8px hit zone underneath so the handle is easier to grab without
 * cluttering the seam.
 */
export default function ResizeHandle({ onMouseDown, ariaLabel = "Resize column" }) {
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
    </div>
  );
}
