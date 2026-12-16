import React from "react";
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { overseerCanOpen } from "@/lib/overseerRoutes";

/**
 * A full-width, 48px-tall tap target for the Administrator Overseer's phone screens.
 * It renders NOTHING when the link is not one the overseer may open (overseerCanOpen), so a phone screen
 * can never show her a link that ends on "Access Denied".
 */
export default function OverseerLinkCard({ to, children, testId }) {
  if (!overseerCanOpen(to)) return null;
  return (
    <Link
      to={to}
      data-testid={testId}
      className="flex w-full items-center gap-3 rounded-xl border border-border bg-card px-4 min-h-[48px] text-sm font-medium text-foreground active:bg-accent/60"
    >
      <span className="flex-1 min-w-0 truncate">{children}</span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}
