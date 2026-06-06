import React, { useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { formatDistanceToNow } from "date-fns";
import { AlertCircle, AlertTriangle, ShieldCheck, ExternalLink } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";

// Which alert types each role sees
const ROLE_ALERT_TYPES = {
  resident_services_coordinator: null, // sees all (filtered by notify_roles)
  accounting_manager: ["resident_no_billing_profile", "missing_secondary_profile", "recurring_no_rate", "duplicate_primary", "discontinued_payer_alias", "missing_billing_contact", "invoice_delivery_failed", "recuperative_expiring"],
  compliance_manager: null, // sees all
  app_manager: null, // sees all
  executive_director: null, // sees all
  home_admin: ["invoice_delivery_failed"], // minimal
};

const SEVERITY_ORDER = ["critical", "warning", "info"];

export default function BillingAlertsSection() {
  const qc = useQueryClient();
  const { functionalRole, user } = useAuth();
  const role = functionalRole || (user?.role === "admin" ? "app_manager" : null);

  const { data: alerts = [], isLoading } = useQuery({
    queryKey: ["system-alerts-open", role],
    staleTime: 60_000,
    queryFn: async () => {
      const all = await base44.entities.SystemAlert.filter({ resolved_at: null }, "-triggered_at", 100);
      if (!role || role === "app_manager" || role === "compliance_manager" || role === "executive_director") {
        return all;
      }
      // Filter: show if notify_roles includes this role OR notify_roles is empty/null
      return all.filter(a => {
        if (!a.notify_roles || a.notify_roles.length === 0) return true;
        if (!Array.isArray(a.notify_roles)) return true;
        return a.notify_roles.includes(role);
      });
    },
  });

  // Auto-refresh every 60 seconds
  useEffect(() => {
    const interval = setInterval(() => {
      qc.invalidateQueries({ queryKey: ["system-alerts-open"] });
    }, 60_000);
    return () => clearInterval(interval);
  }, [qc]);

  const sorted = [...alerts].sort((a, b) => {
    const ai = SEVERITY_ORDER.indexOf(a.severity);
    const bi = SEVERITY_ORDER.indexOf(b.severity);
    return ai - bi;
  });

  const criticalCount = alerts.filter(a => a.severity === "critical").length;
  const totalCount = alerts.length;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          {totalCount === 0
            ? <ShieldCheck className="w-4 h-4 text-emerald-500" />
            : <AlertTriangle className="w-4 h-4 text-amber-500" />}
          Open Billing Alerts
          {totalCount > 0 && (
            <Badge className="ml-auto bg-red-100 text-red-700 border-0">{totalCount}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-4">
            <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : totalCount === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-2">All billing alerts clear.</p>
        ) : (
          <div className="space-y-2">
            {sorted.map(alert => {
              const isCritical = alert.severity === "critical";
              return (
                <div
                  key={alert.id}
                  className={`border-l-4 rounded-r-lg px-4 py-3 flex items-start gap-3 ${
                    isCritical
                      ? "border-l-red-500 bg-red-50"
                      : alert.severity === "warning"
                        ? "border-l-amber-500 bg-amber-50"
                        : "border-l-blue-500 bg-blue-50"
                  }`}
                >
                  {isCritical
                    ? <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-500" />
                    : <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-500" />}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground">{alert.title}</p>
                    {alert.description && (
                      <p className="text-xs text-muted-foreground mt-0.5">{alert.description}</p>
                    )}
                    <p className="text-xs text-muted-foreground mt-1">
                      {formatDistanceToNow(new Date(alert.triggered_at), { addSuffix: true })}
                    </p>
                  </div>
                  {alert.action_url && (
                    <Link to={alert.action_url}>
                      <Button size="sm" variant="outline" className="shrink-0 h-7 text-xs gap-1">
                        <ExternalLink className="w-3 h-3" />View
                      </Button>
                    </Link>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}