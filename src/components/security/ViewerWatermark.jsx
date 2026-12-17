import React, { useMemo } from "react";
import { useAuth } from "@/lib/AuthContext";
import { shouldWatermark, watermarkSvgUrl, viewerLabel } from "@/lib/viewerWatermark";

/**
 * A faint tiled watermark with the signed-in viewer's name, drawn over every
 * screen for the roles in WATERMARK_ROLES (Administrator Overseers). A web page
 * cannot stop a phone screenshot, so this makes any screenshot traceable. It
 * also hides the page when printing. Uses the real login, not "view as".
 */
export default function ViewerWatermark() {
  const { actualUser, actualFunctionalRole } = useAuth();
  const on = shouldWatermark(actualFunctionalRole);
  const label = viewerLabel(actualUser);
  const url = useMemo(() => (on ? watermarkSvgUrl(label) : ""), [on, label]);
  if (!on) return null;
  return (
    <>
      <style>{"@media print { body > * { display: none !important; } }"}</style>
      <div
        aria-hidden="true"
        data-testid="viewer-watermark"
        style={{
          position: "fixed", inset: 0, zIndex: 2147483000, pointerEvents: "none",
          backgroundImage: `url("${url}")`, backgroundRepeat: "repeat",
        }}
      />
    </>
  );
}
