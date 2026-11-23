import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { QUEUED_INVOICES_KEY } from "@/lib/invoiceOperational";
import { fetchQueuedOperationalInvoices } from "@/lib/invoiceOperationalApi";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { SendHorizonal, CheckCircle2, XCircle, Loader2, Clock } from "lucide-react";
import { format, parseISO } from "date-fns";
import { formatCurrency } from "@/lib/financeUtils";
import { reportDeliveryFailure } from "@/lib/invoiceDeliveryErrors";
import { classifyFlushResult } from "@/lib/queuedFlushResult";

// Stuck queued invoices. ONE invoice at a time, per row — there is deliberately
// no bulk-send button: resendInvoice returns { success:false } (it does not
// throw) for a 409 guard, a 422, a parked invoice or a server error, so a blind
// loop used to mark every one of those a green "Sent". Each row now shows its
// own real result (Sent / Already emailed / Failed with the reason).
export default function QueuedInvoiceFlush() {
  const qc = useQueryClient();
  const { toast } = useToast();
  // { [invoice_id]: { state: 'sending'|'sent'|'already'|'failed', msg?: string } }
  const [rowStatus, setRowStatus] = useState({});

  const { data: invoices = [], isLoading, refetch } = useQuery({
    // The limited-data view, not the base table: this panel is on
    // /system-health, which it_department can open. `total` below is NULL
    // for a seat that fails can_read_billing_data() -- gated in SQL, not here.
    queryKey: QUEUED_INVOICES_KEY,
    queryFn: fetchQueuedOperationalInvoices,
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  const residentMap = React.useMemo(
    () => Object.fromEntries(residents.map(r => [r.id, r])),
    [residents]
  );

  const setRow = (id, state, msg) => setRowStatus(prev => ({ ...prev, [id]: { state, msg } }));

  const sendOne = async (invoice_id) => {
    setRow(invoice_id, "sending");
    try {
      const res = await base44.functions.invoke("resendInvoice", { invoice_id, sendNow: true });
      const { state, msg } = classifyFlushResult(res?.data);
      setRow(invoice_id, state, msg);
      if (state === "sent") refetch();
      else if (state === "failed") toast({ title: "Send failed", description: msg, variant: "destructive" });
    } catch (err) {
      const friendly = reportDeliveryFailure(err, "invoice flush");
      setRow(invoice_id, "failed", friendly);
      toast({ title: "Send failed", description: friendly, variant: "destructive" });
    }
  };

  if (isLoading) return null;
  if (invoices.length === 0) return null;

  return (
    <Card className="border-orange-200">
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-orange-600" />
          <CardTitle className="text-sm font-medium">Stuck Queued Invoices</CardTitle>
          <Badge className="bg-orange-100 text-orange-800 border-0">{invoices.length}</Badge>
        </div>
        <p className="text-xs text-muted-foreground mt-1">
          These invoices are stuck in <code className="bg-muted px-1 rounded">queued</code> state — the scheduler is disabled.
          Send invoices one at a time from each invoice so each result can be checked.
        </p>
      </CardHeader>
      <CardContent className="p-0 pb-2">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Invoice #</TableHead>
              <TableHead>Resident</TableHead>
              <TableHead>Amount</TableHead>
              <TableHead>Scheduled At</TableHead>
              <TableHead>Delivery Email</TableHead>
              <TableHead className="w-28"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invoices.map(inv => {
              const resident = residentMap[inv.resident_id];
              const row = rowStatus[inv.id] || {};
              const status = row.state;
              return (
                <TableRow key={inv.id} className={status === "sent" ? "opacity-50" : ""}>
                  <TableCell className="font-mono text-xs">{inv.number || "—"}</TableCell>
                  <TableCell className="text-xs font-medium">
                    {resident ? `${resident.first_name} ${resident.last_name}` : "—"}
                  </TableCell>
                  <TableCell className="text-xs font-mono">
                    {/* NULL for a seat without finance read access (the view
                        gates it in SQL). Show a dash, never a misleading $0. */}
                    {inv.total == null ? <span className="text-slate-400">—</span> : formatCurrency(inv.total)}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {inv.scheduled_send_at
                      ? format(parseISO(inv.scheduled_send_at), "MMM d, HH:mm")
                      : "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground truncate max-w-[160px]">
                    {inv.delivery_email || <span className="text-red-500 italic">No email</span>}
                  </TableCell>
                  <TableCell>
                    {status === "sent" && (
                      <span className="flex items-center gap-1 text-xs text-emerald-600 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />Sent
                      </span>
                    )}
                    {status === "already" && (
                      <span className="flex items-center gap-1 text-xs text-amber-600 font-medium" title={row.msg}>
                        <XCircle className="w-3.5 h-3.5" />{row.msg || "Already emailed"}
                      </span>
                    )}
                    {status === "failed" && (
                      <span className="flex items-center gap-1 text-xs text-red-600 font-medium" title={row.msg}>
                        <XCircle className="w-3.5 h-3.5" />Failed
                      </span>
                    )}
                    {status === "sending" && (
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />Sending...
                      </span>
                    )}
                    {!status && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs gap-1"
                        onClick={() => sendOne(inv.id)}
                      >
                        <SendHorizonal className="w-3 h-3" />Send Now
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
