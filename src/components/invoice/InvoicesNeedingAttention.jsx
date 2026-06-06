import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AlertTriangle, Mail, Upload, HandCoins } from "lucide-react";
import { formatCurrency } from "@/lib/financeUtils";
import DeliveryStatusBadge from "./DeliveryStatusBadge";
import InvoiceDeliveryActions from "./InvoiceDeliveryActions";

/**
 * InvoicesNeedingAttention
 * Shows invoices with delivery_status: failed, not_sent, portal_required,
 * or manual_delivery_required.
 * Appears on dashboard and in reports.
 */
export default function InvoicesNeedingAttention({ llcId, facilityId, onNavigateToInvoice }) {
  const { data: invoices = [] } = useQuery({
    queryKey: ["accounting-invoices", "needs-attention", llcId, facilityId],
    queryFn: async () => {
      let query = {};
      if (llcId) query.llc_id = llcId;
      if (facilityId) query.facility_id = facilityId;
      
      const allInvoices = await base44.entities.AccountingInvoice.filter(query);
      return allInvoices.filter(inv =>
        ["failed", "not_sent", "portal_required", "manual_delivery_required"].includes(inv.delivery_status)
      );
    },
  });

  const grouped = useMemo(() => {
    const groups = {
      failed: [],
      portal_required: [],
      not_sent: [],
      manual_delivery_required: [],
    };
    invoices.forEach(inv => {
      if (inv.delivery_status === "failed") groups.failed.push(inv);
      else if (inv.delivery_status === "portal_required") groups.portal_required.push(inv);
      else if (inv.delivery_status === "not_sent") groups.not_sent.push(inv);
      else if (inv.delivery_status === "manual_delivery_required") groups.manual_delivery_required.push(inv);
    });
    return groups;
  }, [invoices]);

  const totalCount = invoices.length;
  if (totalCount === 0) return null;

  return (
    <Card className="border-amber-200 bg-amber-50/30">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-amber-600" />
            <CardTitle className="text-base text-amber-900">Invoices Requiring Attention</CardTitle>
          </div>
          <Badge variant="outline" className="bg-amber-100 text-amber-800">{totalCount} items</Badge>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {/* Failed */}
        {grouped.failed.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-red-700 uppercase tracking-wide flex items-center gap-1">
              <Mail className="w-4 h-4" />
              Failed Sends ({grouped.failed.length})
            </p>
            {grouped.failed.map(inv => (
              <div key={inv.id} className="flex items-center justify-between gap-3 p-2 bg-white rounded border border-red-100">
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium">{inv.number}</p>
                  <p className="text-xs text-muted-foreground truncate">{inv.delivery_email || "No email"}</p>
                </div>
                <span className="text-xs font-mono text-red-600">{formatCurrency(inv.total)}</span>
                <InvoiceDeliveryActions invoice={inv} onActionComplete={() => {}} />
              </div>
            ))}
          </div>
        )}

        {/* Portal Required */}
        {grouped.portal_required.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide flex items-center gap-1">
              <Upload className="w-4 h-4" />
              Portal Upload Required ({grouped.portal_required.length})
            </p>
            {grouped.portal_required.map(inv => (
              <div key={inv.id} className="flex items-center justify-between gap-3 p-2 bg-white rounded border border-amber-100">
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium">{inv.number}</p>
                  <p className="text-xs text-muted-foreground">Manual portal upload required</p>
                </div>
                <span className="text-xs font-mono text-amber-600">{formatCurrency(inv.total)}</span>
                <InvoiceDeliveryActions invoice={inv} onActionComplete={() => {}} />
              </div>
            ))}
          </div>
        )}

        {/* Manual Delivery Required */}
        {grouped.manual_delivery_required.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-blue-700 uppercase tracking-wide flex items-center gap-1">
              <HandCoins className="w-4 h-4" />
              Manual Delivery Required ({grouped.manual_delivery_required.length})
            </p>
            {grouped.manual_delivery_required.map(inv => (
              <div key={inv.id} className="flex items-center justify-between gap-3 p-2 bg-white rounded border border-blue-100">
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium">{inv.number}</p>
                  <p className="text-xs text-muted-foreground">{inv.delivery_email || "No email — deliver in person, by mail, or add an email"}</p>
                </div>
                <span className="text-xs font-mono text-blue-600">{formatCurrency(inv.total)}</span>
                <InvoiceDeliveryActions invoice={inv} onActionComplete={() => {}} />
              </div>
            ))}
          </div>
        )}

        {/* Not Sent */}
        {grouped.not_sent.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide">Not Sent ({grouped.not_sent.length})</p>
            {grouped.not_sent.map(inv => (
              <div key={inv.id} className="flex items-center justify-between gap-3 p-2 bg-white rounded border border-gray-100">
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium">{inv.number}</p>
                  <p className="text-xs text-muted-foreground">{inv.delivery_email || "No email configured"}</p>
                </div>
                <span className="text-xs font-mono text-gray-600">{formatCurrency(inv.total)}</span>
                <InvoiceDeliveryActions invoice={inv} onActionComplete={() => {}} />
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}