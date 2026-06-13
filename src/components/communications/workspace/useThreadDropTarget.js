import { useState } from "react";

// Shared native HTML5 drop target for thread rows in the comms left rail.
//
// Spread `dropProps` onto a row element and use `dragOver` to drive a
// drop-highlight. When `onDropThreads` is not provided the row stays inert
// (empty props), so existing non-target rows are unaffected. Desktop only —
// touch devices keep using the "Move to" menu.
//
// onDropThreads receives the parsed array of thread ids being dropped.
export function useThreadDropTarget(onDropThreads) {
  const [dragOver, setDragOver] = useState(false);

  if (!onDropThreads) return { dragOver: false, dropProps: {} };

  return {
    dragOver,
    dropProps: {
      onDragOver: (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDragOver(true);
      },
      onDragLeave: () => setDragOver(false),
      onDrop: (e) => {
        e.preventDefault();
        setDragOver(false);
        try {
          const raw =
            e.dataTransfer.getData("application/x-thread-ids") ||
            e.dataTransfer.getData("text/plain") ||
            "[]";
          const ids = JSON.parse(raw);
          if (Array.isArray(ids) && ids.length) onDropThreads(ids);
        } catch {
          /* ignore malformed drag payloads */
        }
      },
    },
  };
}
