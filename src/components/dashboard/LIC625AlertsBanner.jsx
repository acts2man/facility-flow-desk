import React from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { Link } from "react-router-dom";
import { FileWarning, X, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { format } from "date-fns";

const LIC625_ALERT_ROLES = new Set([
  "resident_services_coordinator",
  "compliance_manager",
  "home_admin",
  "home_director",
  "app_manager",
  "executive_director",
]);

const ALERT_LABELS = {
  expiring_30:      { label: "Expiring in 30 days", level: "info" },
  expiring_15:      { label: "Expiring in 15 days", level: "warning" },
  expiring_7:       { label: "Expiring in 7 days",  level: "warning" },
  expiring_3:       { label: "Expiring in 3 days",  level: "critical" },
  expiring_1:       { label: "Expiring TOMORROW",   level: "critical" },
  expired:          { label: "EXPIRED",             level: "critical" },
  admin_escalation: { label: "Escalation — Upload Required", level: "critical" },
};

const LEVEL_STYLES = {
  info:     "border-l-blue-500  bg-blue-50  text-blue-800",
  warning:  "border-l-amber-500 bg-amber-50 text-amber-800",
  critical: "border-l-red-500   bg-red-50   text-red-800",
};

const BADGE_STYLES = {
  info:     "bg-blue-100  text-blue-700",
  warning:  "bg-amber-100 text-amber-700",
  critical: "bg-red-100   text-red-700",
};

export default function LIC625AlertsBanner() {
  const { user, functionalRole } = useAuth();
  const qc = useQueryClient();

  const showAlerts = functionalRole
    ? LIC625_ALERT_ROLES.has(functionalRole)
    : user?.role === "admin";

  const { data: alerts = [] } = useQuery({
    queryKey: ["lic625-alerts", functionalRole || user?.role],
    queryFn: async () => {
      if (!showAlerts) return [];
      if (functionalRole === "app_manager" || functionalRole === "executive_director") {
        return base44.entities.LIC625Alert.filter({ is_read: false });
      }
      return base44.entities.LIC625Alert.filter({ target_role: functionalRole, is_read: false });
    },
    enabled: !!user,
  });

  const dismissMutation = useMutation({
    mutationFn: (id) => base44.entities.LIC625Alert.update(id, { is_read: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["lic625-alerts"] }),
  });

  if (alerts.length === 0) return null;

  return (
    <div className="mb-6 space-y-2">
      <div className="flex items-center gap-2 mb-2">
        <FileWarning className="w-4 h-4 text-orange-500" />
        <span className="text-sm font-semibold text-foreground">LIC 625 Alerts</span>
        <Badge className="bg-orange-100 text-orange-700 border-0 text-xs">{alerts.length}</Badge>
      </div>
      {alerts.map((alert) => {
        const meta  = ALERT_LABELS[alert.alert_type] || { label: alert.alert_type, level: "info" };
        const level = meta.level;
        return (
          <div
            key={alert.id}
            className={`border-l-4 rounded-r-lg px-4 py-3 flex items-center justify-between gap-3 ${LEVEL_STYLES[level]}`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <FileWarning className="w-4 h-4 shrink-0 opacity-70" />
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-sm font-medium">{alert.resident_name}</p>
                  <Badge className={`text-xs border-0 ${BADGE_STYLES[level]}`}>{meta.label}</Badge>
                </div>
                <p className="text-xs opacity-80 mt-0.5">
                  LIC 625
                  {alert.expiration_date && (
                    <> · Expires {format(new Date(alert.expiration_date), "MMM d, yyyy")}</>
                  )}
                  {(meta.level === "critical") && (
                    <span className="ml-1 font-semibold">— Upload new document required</span>
                  )}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <Link to={`/residents/${alert.resident_id}?tab=compliance`}>
                <Button variant="ghost" size="icon" className="h-7 w-7">
                  <ChevronRight className="w-3.5 h-3.5" />
                </Button>
              </Link>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 opacity-60 hover:opacity-100"
                onClick={() => dismissMutation.mutate(alert.id)}
              >
                <X className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}