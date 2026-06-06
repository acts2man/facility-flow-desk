/**
 * BillingStartPanel — inline panel inside BillingProfileSection showing billing start status,
 * go-live controls, and proration preview for a single profile.
 */
import React, { useState, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/use-toast";
import { PlayCircle, CalendarCheck, Info, AlertTriangle } from "lucide-react";
import { format } from "date-fns";
import { getBillingStartSummary, isBillingActive, calcProration } from "@/lib/billingStartLogic";

const safeFormat = (str, fmt = "MMM d, yyyy") => {
  if (!str) return "—";
  try {
    // Parse YYYY-MM-DD as local date to avoid UTC→local timezone shift
    const [y, m, d] = str.split("T")[0].split("-").map(Number);
    const date = new Date(y, m - 1, d);
    if (isNaN(date.getTime())) return "—";
    return format(date, fmt);
  } catch {
    return "—";
  }
};

export default function BillingStartPanel({ profile, residentMoveInDate, residentId }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showGoLive, setShowGoLive] = useState(false);
  const [goLiveDate, setGoLiveDate] = useState(profile.start_date || "");

  const summary = getBillingStartSummary(profile, residentMoveInDate);
  const isActive = isBillingActive(profile);

  // Proration preview — only relevant for daily/monthly rates on mid-cycle starts
  const prorationPreview = React.useMemo(() => {
    if (!profile.start_date || profile.rate_type !== "monthly" || !profile.rate_amount) return null;
    const d = new Date(profile.start_date);
    if (isNaN(d.getTime())) return null;
    if (d.getDate() === 1) return null; // full month — no proration needed
    const endOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    if (isNaN(endOfMonth.getTime())) return null;
    return calcProration(profile.rate_amount, profile.start_date, safeFormat(endOfMonth, "yyyy-MM-dd"));
  }, [profile.start_date, profile.rate_amount, profile.rate_type]);

  const activateMutation = useMutation({
    mutationFn: async () => {
      const user = await base44.auth.me();
      return base44.entities.BillingProfile.update(profile.id, {
        billing_active: true,
        start_date: goLiveDate,
        go_live_date: goLiveDate,
        last_edited_by: user?.email,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["billing-profiles", residentId] });
      setShowGoLive(false);
      toast({ title: "Billing activated", description: `Go-live date set to ${goLiveDate}` });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  if (!summary) return null;

  return (
    <div className={`rounded-lg border px-3 py-2.5 text-xs space-y-2 ${isActive ? "border-emerald-200 bg-emerald-50/50" : "border-amber-200 bg-amber-50/50"}`}>
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          {summary.mode === "imported" ? (
            <Badge variant="outline" className="text-xs bg-blue-50 text-blue-700 border-blue-200">
              <CalendarCheck className="w-3 h-3 mr-1" />Imported Resident
            </Badge>
          ) : (
            <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200">
              New Resident
            </Badge>
          )}
          {isActive ? (
            <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 border-emerald-200">
              Billing Active
            </Badge>
          ) : (
            <Badge variant="outline" className="text-xs bg-amber-50 text-amber-700 border-amber-200">
              <AlertTriangle className="w-3 h-3 mr-1" />Billing Inactive
            </Badge>
          )}
        </div>

        {/* Start Billing button — only for imported, inactive profiles */}
        {summary.mode === "imported" && !isActive && !showGoLive && (
          <Button size="sm" variant="outline" className="h-6 text-xs px-2 border-emerald-400 text-emerald-700 hover:bg-emerald-50"
            onClick={() => setShowGoLive(true)}>
            <PlayCircle className="w-3 h-3 mr-1" />Start Billing
          </Button>
        )}
      </div>

      {/* Info rows */}
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-muted-foreground">
        {summary.moveInDate && (
          <div>
            <span>Historical Move-In: </span>
            <span className="font-medium text-foreground">{safeFormat(summary.moveInDate)}</span>
          </div>
        )}
        {summary.billingStartDate && (
          <div>
            <span>Billing Start: </span>
            <span className="font-medium text-foreground">{safeFormat(summary.billingStartDate)}</span>
          </div>
        )}
        {summary.goLiveDate && (
          <div>
            <span>Go-Live Activated: </span>
            <span className="font-medium text-foreground">{safeFormat(summary.goLiveDate)}</span>
          </div>
        )}
      </div>

      {/* Proration preview */}
      {prorationPreview && !prorationPreview.isFullMonth && (
        <div className="flex items-start gap-1.5 border-t border-emerald-200 pt-2">
          <Info className="w-3 h-3 text-blue-500 mt-0.5 shrink-0" />
          <span className="text-muted-foreground">
            First invoice prorated: <strong className="text-foreground">${prorationPreview.proratedAmount.toFixed(2)}</strong>
            {" "}({prorationPreview.daysInPeriod} of {prorationPreview.totalDays} days at ${prorationPreview.dailyRate}/day)
          </span>
        </div>
      )}

      {/* Go-live date picker */}
      {showGoLive && (
        <div className="border-t border-amber-200 pt-2 space-y-2">
          <p className="font-medium text-amber-700">Set Go-Live / Billing Start Date</p>
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Label className="text-xs">Billing Start Date</Label>
              <Input type="date" value={goLiveDate} onChange={e => setGoLiveDate(e.target.value)} className="h-7 text-xs mt-0.5" />
            </div>
            <Button size="sm" className="h-7 text-xs"
              onClick={() => activateMutation.mutate()}
              disabled={!goLiveDate || activateMutation.isPending}>
              {activateMutation.isPending ? "Saving..." : "Activate"}
            </Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setShowGoLive(false)}>
              Cancel
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Historical move-in date is preserved. Billing will only generate invoices from this go-live date forward.
          </p>
        </div>
      )}
    </div>
  );
}