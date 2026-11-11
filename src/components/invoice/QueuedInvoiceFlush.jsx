import React, { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/components/ui/use-toast";
import { Send, SendHorizonal, CheckCircle2, XCircle, Loader2, Clock } from "lucide-react";
import { format, parseISO } from "date-fns";
import { formatCurrency } from "@/lib/financeUtils";
import { reportDeliveryFailure } from "@/lib/invoiceDeliveryErrors";

export default function QueuedInvoiceFlush() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [rowStatus, setRowStatus] = useState({}); // { [invoice_id]: 'sending' | 'sent' | 'failed' }
  const [sendingAll, setSendingAll] = useState(false);

  const { data: invoices = [], isLoading, refetch } = useQuery({
    queryKey: ["accounting-invoices", "queued"],
    queryFn: () => base44.entities.AccountingInvoice.filter({ delivery_status: "queued" }),
  });

  const { data: residents = [] } = useQuery({
    queryKey: ["residents", "all"],
    queryFn: () => base44.entities.Resident.list(),
  });

  const residentMap = React.useMemo(
    () => Object.fromEntries(residents.map(r => [r.id, r])),
    [residents]
  );

  const sendOne = async (invoice_id) => {
    setRowStatus(prev => ({ ...prev, [invoice_id]: "sending" }));
    try {
      const res = await base44.functions.invoke("resendInvoice", { invoice_id, sendNow: true });
      if (res?.data?.code === "already_sent") {
        // Repeat-send guard refused a duplicate (no confirm_resend here). Leave
        // the row alone and say so plainly rather than marking it freshly sent.
        setRowStatus(prev => ({ ...prev, [invoice_id]: "already" }));
        toast({ title: "Not sent", description: res.data?.error || "Already emailed — not sent again." });
        return;
      }
      setRowStatus(prev => ({ ...prev, [invoice_id]: "sent" }));
    } catch (err) {
      setRowStatus(prev => ({ ...prev, [invoice_id]: "failed" }));
      const friendly = reportDeliveryFailure(err, "invoice flush");
      toast({ title: "Send failed", description: friendly, variant: "destructive" });
    }
  };

  const sendAll = async () => {
    setSendingAll(true);
    let sent = 0;
    let failed = 0;
    for (const inv of invoices) {
      if (rowStatus[inv.id] === "sent") continue;
      setRowStatus(prev => ({ ...prev, [inv.id]: "sending" }));
      try {
        const res = await base44.functions.invoke("resendInvoice", { invoice_id: inv.id, sendNow: true });
        if (res?.data?.code === "already_sent") {
          setRowStatus(prev => ({ ...prev, [inv.id]: "already" }));
        } else {
          setRowStatus(prev => ({ ...prev, [inv.id]: "sent" }));
          sent++;
        }
      } catch {
        setRowStatus(prev => ({ ...prev, [inv.id]: "failed" }));
        failed++;
      }
    }
    setSendingAll(false);
    toast({
      title: `Flush complete — ${sent} sent${failed > 0 ? `, ${failed} failed` : ""}`,
    });
    qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
    refetch();
  };

  const pendingCount = invoices.filter(inv => rowStatus[inv.id] !== "sent").length;

  if (isLoading) return null;
  if (invoices.length === 0) return null;

  return (
    <Card className="border-orange-200">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-orange-600" />
            <CardTitle className="text-sm font-medium">Stuck Queued Invoices</CardTitle>
            <Badge className="bg-orange-100 text-orange-800 border-0">{invoices.length}</Badge>
          </div>
          <Button
            size="sm"
            disabled={sendingAll || pendingCount === 0}
            onClick={sendAll}
            className="h-7 text-xs gap-1.5"
          >
            {sendingAll ? (
              <><Loader2 className="w-3 h-3 animate-spin" />Sending...</>
            ) : (
              <><Send className="w-3 h-3" />Send All ({pendingCount})</>
            )}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground mt-1">
          These invoices are stuck in <code className="bg-muted px-1 rounded">queued</code> state — the scheduler is disabled. Use "Send Now" per row or "Send All" to flush them.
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
              const status = rowStatus[inv.id];
              return (
                <TableRow key={inv.id} className={status === "sent" ? "opacity-50" : ""}>
                  <TableCell className="font-mono text-xs">{inv.number || "—"}</TableCell>
                  <TableCell className="text-xs font-medium">
                    {resident ? `${resident.first_name} ${resident.last_name}` : "—"}
                  </TableCell>
                  <TableCell className="text-xs font-mono">{formatCurrency(inv.total)}</TableCell>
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
                    {status === "failed" && (
                      <span className="flex items-center gap-1 text-xs text-red-600 font-medium">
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
                        disabled={sendingAll}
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