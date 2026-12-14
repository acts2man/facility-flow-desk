import React from "react";
import { Badge } from "@/components/ui/badge";
import { EXPIRATION_LEVELS, daysLeftText } from "@/lib/adminCertificates";

/**
 * The coloured expiration chip. Everything it shows comes from expirationStatus() (src/lib/adminCertificates.js), the one
 * shared rule; this component only paints it. `status` is that function's return value.
 */
export default function ExpirationBadge({ status, showDays = false }) {
  if (!status || status.level === EXPIRATION_LEVELS.NO_DATE) return <span className="text-muted-foreground">—</span>;
  if (status.level === EXPIRATION_LEVELS.NO_SETTINGS) return <span className="text-xs text-muted-foreground">Settings not loaded</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {status.label && (
        <Badge variant="outline" className={`text-xs ${status.tone}`} data-level={status.level}>{status.label}</Badge>
      )}
      {status.lateFee && (
        <Badge variant="outline" className="text-xs bg-red-600 text-white border-red-700" data-testid="late-fee-badge">
          {status.lateFee} late fee
        </Badge>
      )}
      {showDays && <span className="text-xs text-muted-foreground">{daysLeftText(status.daysLeft)}</span>}
    </span>
  );
}
