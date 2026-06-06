import { useCallback, useEffect, useRef, useState } from "react";

const STORAGE_KEY = "comms_layout_widths_v1";

function readStored() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeStored(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* localStorage unavailable / quota — silently drop */
  }
}

/**
 * Lightweight column-resize state for the Communications workspace.
 *
 * Tracks three named widths (folderRail, messageList, contactPanel) and a
 * matching collapsed map. The reading pane is implicit — it consumes the
 * remaining horizontal space — so it has no width entry. Widths are persisted
 * to localStorage so the layout survives reloads per browser.
 */
export function useResizableColumns(defaults) {
  const [widths, setWidths] = useState(() => {
    const stored = readStored();
    return { ...defaults.widths, ...(stored?.widths || {}) };
  });
  const [collapsed, setCollapsed] = useState(() => {
    const stored = readStored();
    return { ...defaults.collapsed, ...(stored?.collapsed || {}) };
  });

  useEffect(() => {
    writeStored({ widths, collapsed });
  }, [widths, collapsed]);

  const dragRef = useRef(null);

  const startDrag = useCallback((key, e, options = {}) => {
    e.preventDefault();
    const min = options.min ?? 160;
    const max = options.max ?? 720;
    const startX = e.clientX;
    const startWidth = widths[key];
    dragRef.current = { key, startX, startWidth, min, max };

    const onMove = (ev) => {
      if (!dragRef.current) return;
      const { key: k, startX: sx, startWidth: sw, min: mn, max: mx } = dragRef.current;
      const next = Math.min(mx, Math.max(mn, sw + (ev.clientX - sx)));
      setWidths(prev => prev[k] === next ? prev : { ...prev, [k]: next });
    };
    const onUp = () => {
      dragRef.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [widths]);

  const toggleCollapsed = useCallback((key) => {
    setCollapsed(prev => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const setCollapsedExplicit = useCallback((key, value) => {
    setCollapsed(prev => prev[key] === value ? prev : { ...prev, [key]: value });
  }, []);

  return { widths, collapsed, startDrag, toggleCollapsed, setCollapsed: setCollapsedExplicit };
}
