import React from "react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * Renders a link to a payer's billing portal.
 *
 * These are plain links only — never credentials, never auto-login. The URL
 * comes from `payer_alias.portal_url` (DB CHECK enforces it starts with
 * https://). All links open in a new tab with rel="noopener noreferrer".
 *
 * Variants:
 *   - "icon"  : compact external-link icon button with a tooltip (payer alias list rows)
 *   - "button": full "Open portal" button with visible label (queues, edit form)
 *
 * When `portal_url` is null:
 *   - variant "icon" shows a muted "No portal link" hint IF
 *     `requires_manual_portal_upload` is true (these are the ones still needing a URL);
 *     otherwise it renders nothing.
 *   - variant "button" renders nothing.
 */
export default function PortalLinkButton({ alias, variant = "icon", className = "" }) {
  const url = alias?.portal_url;
  const label = alias?.portal_label || alias?.alias || "portal";

  if (!url) {
    if (variant === "icon" && alias?.requires_manual_portal_upload) {
      return (
        <span className={`text-xs text-muted-foreground italic ${className}`}>
          No portal link
        </span>
      );
    }
    return null;
  }

  if (variant === "button") {
    return (
      <Button
        asChild
        size="sm"
        variant="outline"
        className={`h-7 text-xs ${className}`}
      >
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          title={label}
        >
          <ExternalLink className="w-3 h-3 mr-1" />Open portal
        </a>
      </Button>
    );
  }

  // variant === "icon"
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={label}
            className={`inline-flex items-center justify-center h-7 w-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors ${className}`}
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
