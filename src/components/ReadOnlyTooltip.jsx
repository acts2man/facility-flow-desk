import React from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useReadOnlyMode } from "@/lib/AuthContext";

export const READ_ONLY_MESSAGE = "View-only mode — exit View As to send";

/**
 * Wrap an action button. When impersonation is active, intercepts pointer
 * events with a tooltip explaining the disabled state. The wrapped child is
 * rendered with `aria-disabled` and visually dimmed but kept in place so the
 * UI doesn't reflow.
 */
export default function ReadOnlyTooltip({ children, message = READ_ONLY_MESSAGE }) {
  const isReadOnly = useReadOnlyMode();
  if (!isReadOnly) return children;
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span style={{ display: "inline-flex", cursor: "not-allowed", opacity: 0.55 }}>
            <span
              style={{ pointerEvents: "none", display: "inline-flex" }}
              aria-disabled="true"
            >
              {children}
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{message}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
