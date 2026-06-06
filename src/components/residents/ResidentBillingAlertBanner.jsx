import React, { useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, ExternalLink } from "lucide-react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";

export default function ResidentBillingAlertBanner({ residentId }) {
  const qc = useQueryClient();

  const { data: alerts = [] } = useQuery({
    queryKey: ["resident-billing-alerts", residentId],
    queryFn: () => base44.entities.SystemAlert.filter({ resident_id: residentId, resolved_at: null }, "-triggered_at", 20),
    enabled: !!residentId,
    staleTime: 30000,
  });

  useEffect(() => {
    if (!residentId) return;
    const interval = setInterval(() => {
      qc.invalidateQueries({ queryKey: ["resident-billing-alerts", residentId] });
    }, 60_000);
    return () => clearInterval(interval);
  }, [qc, residentId]);

  if (alerts.length === 0) return null;

  const hasCritical = alerts.some(a => a.severity === "critical");
  const isCritical = hasCritical;

  const shown = alerts.slice(0, 3);
  const extra = alerts.length - shown.length;

  const bgClass = isCritical
    ? "bg-red-50 border-red-300 text-red-900"
    : "bg-amber-50 border-amber-300 text-amber-900";

  const Icon = isCritical ? AlertCircle : AlertTriangle;
  const iconClass = isCritical ? "text-red-500" : "text-amber-500";

  return (
    <div className={`border rounded-lg px-3 py-2 mb-4 flex items-start gap-2.5 ${bgClass}`}>
      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconClass}`} />
      <div className="flex-1 min-w-0 text-xs">
        <span className="font-semibold mr-1.5">
          {alerts.length} billing alert{alerts.length !== 1 ? "s" : ""}
          {isCritical ? " — Action required" : ""}:
        </span>
        {shown.map((alert, i) => (
          <span key={alert.id}>
            {alert.action_url ? (
              <Link to={alert.action_url} className="underline hover:opacity-80">
                {alert.title}
              </Link>
            ) : (
              <span>{alert.title}</span>
            )}
            {(i < shown.length - 1 || extra > 0) && <span className="mx-1">·</span>}
          </span>
        ))}
        {extra > 0 && <span className="opacity-70">+{extra} more</span>}
        <Link to="/system-health" className="ml-2 inline-flex items-center gap-0.5 underline opacity-70 hover:opacity-100">
          View All <ExternalLink className="w-3 h-3" />
        </Link>
      </div>
    </div>
  );
}