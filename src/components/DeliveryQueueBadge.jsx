import React, { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Badge } from "@/components/ui/badge";

/**
 * DeliveryQueueBadge
 * Counts AccountingInvoice rows in a given delivery_status. Used by the sidebar
 * for Portal Queue and Manual Delivery Queue entries. Mirrors AlertBadge styling.
 *
 * Props:
 *   - deliveryStatus: "portal_required" | "manual_delivery_required"
 */
export default function DeliveryQueueBadge({ deliveryStatus }) {
  const qc = useQueryClient();

  const { data: count = 0 } = useQuery({
    queryKey: ["accounting-invoices", "queue-count", deliveryStatus],
    queryFn: async () => {
      if (!deliveryStatus) return 0;
      const rows = await base44.entities.AccountingInvoice.filter({
        delivery_status: deliveryStatus,
      });
      return (rows || []).length;
    },
    staleTime: 5000,
  });

  useEffect(() => {
    const unsub = base44.entities.AccountingInvoice.subscribe(() => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
    });
    return unsub;
  }, [qc, deliveryStatus]);

  if (!count) return null;

  return (
    <Badge className="text-xs border-0 ml-auto bg-amber-100 text-amber-700">
      {count}
    </Badge>
  );
}
