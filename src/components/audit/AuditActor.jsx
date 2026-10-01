import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { auditActor, actorEmails, buildNameByEmail } from "@/lib/auditHistory";

/**
 * { lower(email) → "First Last" } for every actor on a page of audit rows —
 * ONE user_profile query ($in over the page's distinct emails), not one per row.
 * user_profile is readable by any authenticated user (policy authenticated_all).
 */
export function useActorNames(rows) {
  const emails = actorEmails(rows);
  const { data: profiles = [] } = useQuery({
    queryKey: ["audit-actor-names", emails.join(",")],
    queryFn: () => base44.entities.User.filter({ email: { $in: emails } }),
    enabled: emails.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  return React.useMemo(() => buildNameByEmail(profiles), [profiles]);
}

/**
 * The "who" cell. The LOGIN on the audit row decides it — the login owner's
 * full name (email in the tooltip), a gray "System" badge for automatic changes,
 * or "Unknown (no user recorded)". Never a name typed into a record.
 */
export default function AuditActor({ row, nameByEmail, className = "" }) {
  const actor = auditActor(row, nameByEmail);
  if (actor.kind === "unknown") {
    return <span className={`text-slate-500 italic ${className}`}>{actor.label}</span>;
  }
  const content = actor.kind === "system" ? (
    <span className="inline-flex items-center rounded-md bg-slate-200 text-slate-600 px-1.5 py-0.5 text-[11px] font-medium">
      System
    </span>
  ) : (
    <span className={`font-medium text-slate-900 break-words ${className}`}>{actor.label}</span>
  );
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} className="cursor-default">{content}</span>
        </TooltipTrigger>
        <TooltipContent>{actor.tooltip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
