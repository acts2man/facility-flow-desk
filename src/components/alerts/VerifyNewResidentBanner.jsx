import { getDualRoles } from "@/lib/dualRoles";
import React from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle, CheckCircle2 } from "lucide-react";

/**
 * VerifyNewResidentBanner
 *
 * Renders the per-role verification banner on a resident detail tab when
 * runBillingAlertSweep / ActivationWizard has fired one of the
 * verify-new-resident alerts for this resident.
 *
 * Props:
 *   - residentId        — required
 *   - kind              — "billing" | "setup"
 *     "billing"   → context_key verify_new_resident_billing_<id>,
 *                   visible to accounting_manager + admin, 3-item checklist
 *     "setup"     → context_key verify_new_resident_setup_<id>,
 *                   visible to resident_services_coordinator + admin
 *
 * Resolution: "Mark as Verified" updates the alert with
 *   resolved_at + resolved_by, invalidates the alert query, and unmounts
 *   the banner.
 */
const KIND_CONFIG = {
  billing: {
    contextKeyPrefix: "verify_new_resident_billing_",
    roles: new Set(["accounting_manager", "admin"]),
    title: "Accounting Verification Required",
    checklist: [
      "Billing profile is set up correctly for the payer alias",
      "First invoice has generated correctly",
      "Recurring billing is enabled",
    ],
    queryKey: "verify-new-resident-billing-alert",
  },
  setup: {
    contextKeyPrefix: "verify_new_resident_setup_",
    roles: new Set(["resident_services_coordinator", "admin"]),
    title: "RSC Verification Required",
    description: "Verify new resident setup is complete — assignment, insurance, LIC 602, PCP scheduling.",
    queryKey: "verify-new-resident-setup-alert",
  },
};

export default function VerifyNewResidentBanner({
  residentId,
  kind,
  // Billing-only props (ignored for kind="setup"): the real billing-checklist
  // status + hard gate. Defaults keep the setup variant's behavior unchanged.
  gateReady = false,
  doneCount = 0,
  applicableCount = 0,
  openItems = [],
}) {
  const cfg = KIND_CONFIG[kind];
  const { user, functionalRole } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const role = (functionalRole || user?.role || "").toLowerCase();
  const isAdmin = user?.role === "admin";
  const canSee = isAdmin || cfg.roles.has(role) || getDualRoles().some((r) => cfg.roles.has(r));

  const { data: alert } = useQuery({
    queryKey: [cfg.queryKey, residentId],
    queryFn: async () => {
      if (!residentId) return null;
      const rows = await base44.entities.SystemAlert.filter({
        context_key: `${cfg.contextKeyPrefix}${residentId}`,
        resolved_at: null,
      }).catch(() => []);
      return rows?.[0] || null;
    },
    enabled: !!residentId && canSee,
    staleTime: 15000,
  });

  const resolveMutation = useMutation({
    mutationFn: async () => {
      if (!alert?.id) throw new Error("No open alert to resolve");
      await base44.entities.SystemAlert.update(alert.id, {
        resolved_at: new Date().toISOString(),
        resolved_by: user?.email || user?.full_name || "manual_verify",
      });
      // Billing variant also records a durable verification stamp on the resident.
      if (kind === "billing") {
        await base44.entities.Resident.update(residentId, {
          accounting_verified_at: new Date().toISOString(),
          accounting_verified_by: user?.email || user?.full_name || "manual_verify",
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [cfg.queryKey, residentId] });
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
      if (kind === "billing") qc.invalidateQueries({ queryKey: ["residents"] });
      toast({ title: "Marked as verified" });
    },
    onError: (err) => toast({ title: "Could not mark verified", description: err.message, variant: "destructive" }),
  });

  if (!canSee || !alert) return null;

  const isCritical = alert.severity === "critical";
  const tone = isCritical
    ? "border-red-300 bg-red-50"
    : "border-amber-300 bg-amber-50";
  const badge = isCritical
    ? "bg-red-100 text-red-800 border-red-200"
    : "bg-amber-100 text-amber-800 border-amber-200";

  return (
    <Card className={`mb-4 ${tone}`}>
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className={`w-4 h-4 mt-0.5 shrink-0 ${isCritical ? "text-red-600" : "text-amber-600"}`} />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-sm font-semibold">{cfg.title}</p>
                <span className={`text-[10px] font-medium uppercase tracking-wide px-2 py-0.5 rounded-full border ${badge}`}>
                  {alert.severity}
                </span>
              </div>
              {kind === "billing" ? (
                <div className="mt-2 text-xs text-foreground space-y-1">
                  <p className="font-medium">Billing checklist: {doneCount} of {applicableCount} complete</p>
                  {gateReady ? (
                    <p className="flex items-start gap-2 text-emerald-700">
                      <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      <span>All billing items complete — ready to verify.</span>
                    </p>
                  ) : (
                    <>
                      <ul className="space-y-1">
                        {openItems.map((item, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 mt-0.5 shrink-0" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                      <p className="text-muted-foreground">
                        Resolve the remaining item{openItems.length === 1 ? "" : "s"} in the Billing checklist on this tab before verifying.
                      </p>
                    </>
                  )}
                </div>
              ) : cfg.checklist ? (
                <ul className="mt-2 text-xs text-foreground space-y-1">
                  {cfg.checklist.map((item, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-muted-foreground mt-0.5 shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-xs text-foreground">{cfg.description}</p>
              )}
            </div>
          </div>
          <Button
            size="sm"
            className="shrink-0"
            disabled={resolveMutation.isPending || (kind === "billing" && !gateReady)}
            onClick={() => resolveMutation.mutate()}
          >
            {resolveMutation.isPending ? "Saving…" : "Mark as Verified"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
