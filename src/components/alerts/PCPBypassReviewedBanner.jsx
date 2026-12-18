import { getDualRoles } from "@/lib/dualRoles";
import React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { AlertTriangle } from "lucide-react";

// Humanized labels for the bypass category enum (kept in sync with
// base44/entities/Resident.jsonc pcp_override_reason_category enum).
const CATEGORY_LABELS = {
  hospice: "Hospice",
  external_doctor: "External Doctor",
  family_declined: "Family Declined",
  resident_refused: "Resident Refused",
  other: "Other",
};

/**
 * PCPBypassReviewedBanner
 *
 * Mounted on the resident detail page above the PCP section. Shows when ALL of:
 *   - resident.pcp_status === 'override' (resident is on bypass)
 *   - An open SystemAlert exists with alert_type='pcp_override' for this resident
 *   - Current user has functionalRole 'resident_services_coordinator' OR is admin
 *
 * Click "Mark as Reviewed" resolves the alert with:
 *   resolved_by: <user email/name>
 *   resolved_notes: 'PCP bypass reviewed and approved by RSC'
 *
 * Separate from VerifyNewResidentBanner because the bypass alert can recur
 * if the resident's pcp_status flips override → not-override → override
 * again, whereas verify alerts are one-shot per resident.
 */
export default function PCPBypassReviewedBanner({ resident }) {
  const { user, functionalRole } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const role = (functionalRole || user?.role || "").toLowerCase();
  const isAdmin = user?.role === "admin";
  const canSee = isAdmin || role === "resident_services_coordinator" || getDualRoles().includes("resident_services_coordinator");

  // Find the most recent OPEN pcp_override alert for this resident.
  const { data: openAlert, isLoading } = useQuery({
    queryKey: ["pcp-override-open-alert", resident?.id],
    queryFn: async () => {
      if (!resident?.id) return null;
      const rows = await base44.entities.SystemAlert
        .filter({
          alert_type: "pcp_override",
          resident_id: resident.id,
          resolved_at: null,
        })
        .catch(() => []);
      return rows?.[0] || null;
    },
    enabled: !!resident?.id && canSee && resident?.pcp_status === "override",
    staleTime: 15000,
  });

  const resolveMutation = useMutation({
    mutationFn: async () => {
      if (!openAlert?.id) throw new Error("No open pcp_override alert to resolve");
      await base44.entities.SystemAlert.update(openAlert.id, {
        resolved_at: new Date().toISOString(),
        resolved_by: user?.email || user?.full_name || "unknown",
        resolved_notes: "PCP bypass reviewed and approved by RSC",
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pcp-override-open-alert", resident?.id] });
      qc.invalidateQueries({ queryKey: ["system-alerts-full"] });
      toast({ title: "PCP bypass marked as reviewed" });
    },
    onError: (err) => toast({
      title: "Could not mark reviewed",
      description: err.message,
      variant: "destructive",
    }),
  });

  if (!canSee) return null;
  if (resident?.pcp_status !== "override") return null;
  if (isLoading) return null;
  if (!openAlert) return null;

  const categoryLabel =
    CATEGORY_LABELS[resident.pcp_override_reason_category] ||
    resident.pcp_override_reason_category ||
    "Not specified";

  const expiresLabel = resident.pcp_override_expires_at
    ? new Date(resident.pcp_override_expires_at + "T00:00:00").toLocaleDateString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "Permanent";

  return (
    <Card className="mb-4 border-red-300 bg-red-50">
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-sm font-semibold">PCP Bypass — Review Required</p>
                <span className="text-[10px] font-medium uppercase tracking-wide px-2 py-0.5 rounded-full border bg-red-100 text-red-800 border-red-200">
                  critical
                </span>
              </div>
              <ul className="mt-2 text-xs text-foreground space-y-0.5">
                <li>This resident has been placed on PCP bypass.</li>
                <li>
                  <span className="text-muted-foreground">Category:</span>{" "}
                  <span className="font-medium">{categoryLabel}</span>
                </li>
                <li>
                  <span className="text-muted-foreground">Expires:</span>{" "}
                  <span className="font-medium">{expiresLabel}</span>
                </li>
              </ul>
            </div>
          </div>
          <div className="shrink-0 flex flex-col items-end gap-1">
            <Button
              size="sm"
              disabled={resolveMutation.isPending}
              onClick={() => resolveMutation.mutate()}
            >
              {resolveMutation.isPending ? "Saving…" : "Mark as Reviewed"}
            </Button>
            <p className="text-[10px] text-muted-foreground max-w-[180px] text-right">
              Confirming the bypass is correct will close this alert.
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
