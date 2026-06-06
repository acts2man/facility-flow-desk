import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { differenceInDays, parseISO } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Upload, FileText, ChevronRight, CheckCircle2 } from "lucide-react";
import { base44 } from "@/api/base44Client";

function ageDays(dateStr) {
  if (!dateStr) return 0;
  return Math.max(0, differenceInDays(new Date(), parseISO(dateStr)));
}

function bucketColors(count, oldestDays) {
  if (count === 0) return null;
  if (oldestDays > 7) return "bg-red-50 border-red-300 text-red-800";
  if (oldestDays >= 3) return "bg-orange-50 border-orange-300 text-orange-800";
  return "bg-amber-50 border-amber-300 text-amber-800";
}

function QueueCard({ to, label, icon: Icon, count, oldestDays }) {
  const colors = bucketColors(count, oldestDays);
  return (
    <Link to={to}>
      <Card className={`border ${colors || "border-border"} hover:shadow transition-shadow`}>
        <CardContent className="p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className={`p-2.5 rounded-lg ${count === 0 ? "bg-emerald-100" : "bg-white/60"}`}>
                <Icon className={`w-4 h-4 ${count === 0 ? "text-emerald-600" : "text-foreground"}`} />
              </div>
              <div>
                <p className="text-xs uppercase tracking-wider opacity-70">{label}</p>
                <p className="text-2xl font-bold">{count}</p>
                <p className="text-xs mt-0.5">
                  {count === 0 ? "All caught up" : `Oldest ${oldestDays}d old`}
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 opacity-60" />
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}

export default function DeliveryQueuesWidget() {
  const { data: portal = [] } = useQuery({
    queryKey: ["delivery-widget-portal"],
    queryFn: () => base44.entities.AccountingInvoice.filter({ delivery_status: "portal_required" }),
    staleTime: 2 * 60 * 1000,
  });
  const { data: manual = [] } = useQuery({
    queryKey: ["delivery-widget-manual"],
    queryFn: () => base44.entities.AccountingInvoice.filter({ delivery_status: "manual_delivery_required" }),
    staleTime: 2 * 60 * 1000,
  });

  const portalOldest = useMemo(() => {
    return portal.reduce((max, inv) => Math.max(max, ageDays(inv.created_date || inv.date)), 0);
  }, [portal]);
  const manualOldest = useMemo(() => {
    return manual.reduce((max, inv) => Math.max(max, ageDays(inv.created_date || inv.date)), 0);
  }, [manual]);

  if (portal.length === 0 && manual.length === 0) {
    return (
      <Card className="border-emerald-200 bg-emerald-50">
        <CardContent className="p-4 flex items-center gap-3">
          <CheckCircle2 className="w-5 h-5 text-emerald-600" />
          <p className="text-sm font-medium text-emerald-800">All deliveries up to date</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <QueueCard
        to="/billing-portal-queue"
        label="Portal Uploads Pending"
        icon={Upload}
        count={portal.length}
        oldestDays={portalOldest}
      />
      <QueueCard
        to="/manual-delivery-queue"
        label="Manual Deliveries Pending"
        icon={FileText}
        count={manual.length}
        oldestDays={manualOldest}
      />
    </div>
  );
}