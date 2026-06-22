import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { FileText, CreditCard, XCircle, RotateCcw, Trash2, ExternalLink, Send } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { useToast } from "@/components/ui/use-toast";
import { friendlyDeliveryError, reportDeliveryFailure } from "@/lib/invoiceDeliveryErrors";

function fmt(n) {
  return "$" + (n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Display-layer guard ONLY. A single non-invoice row with a null/empty or
// unparseable date (payment/credit/adjustment) must never crash the whole
// report. Returns a benign fallback instead of throwing "Invalid time value".
// Does NOT repair or write back the source data — that is a separate
// data-quality item.
function safeDate(v) {
  if (!v) return "—";
  const d = parseISO(v);
  return isNaN(d.getTime()) ? "—" : format(d, "MMM d, yyyy");
}

// A "Send Now" button appears on every OPEN invoice row. It is clickable only
// when the invoice is queued with a resolved delivery email; otherwise it is
// shown disabled with a reason. This mirrors the Send Now flow on the resident
// detail billing screen (InvoiceDeliveryActions.handleSendNow).
function canSendInvoice(row) {
  return (
    row.source === "invoice" &&
    row.status === "open" &&
    row.delivery_status === "queued" &&
    !!row.delivery_email
  );
}

// Specific reason shown in the tooltip when the button is not clickable.
function sendDisabledReason(row) {
  switch (row.delivery_status) {
    case "manual_delivery_required":
      return "No email on file — manual delivery required";
    case "portal_required":
      return "Portal upload required — cannot email";
    case "sent":
      return "Already sent";
    case "failed":
      return "Delivery failed — retry from the resident billing screen";
    case "not_sent":
      return "Not queued yet — open resident billing to schedule";
    case "queued":
      return "No resolved email — manual delivery required";
    default:
      return "Not ready to send";
  }
}

const TYPE_MAP = {
  invoice:     { label: "Invoice",      cls: "bg-blue-50 text-blue-700 border-blue-200",       Icon: FileText },
  payment:     { label: "Payment",      cls: "bg-emerald-50 text-emerald-700 border-emerald-200", Icon: CreditCard },
  credit_memo: { label: "Credit Memo",  cls: "bg-purple-50 text-purple-700 border-purple-200", Icon: RotateCcw },
  void:        { label: "Void",         cls: "bg-red-50 text-red-700 border-red-200",           Icon: XCircle },
  deleted:     { label: "Deleted",      cls: "bg-gray-100 text-gray-600 border-gray-300",       Icon: Trash2 },
};

const STATUS_MAP = {
  draft:       "bg-gray-100 text-gray-600",
  open:        "bg-blue-50 text-blue-700",
  paid:        "bg-emerald-50 text-emerald-700",
  void:        "bg-red-50 text-red-700",
  overdue:     "bg-red-100 text-red-700",
  credit_memo: "bg-purple-50 text-purple-700",
  completed:   "bg-emerald-50 text-emerald-700",
  pending:     "bg-amber-50 text-amber-700",
  failed:      "bg-red-50 text-red-700",
};

function TypeChip({ displayType }) {
  const cfg = TYPE_MAP[displayType] || TYPE_MAP.invoice;
  const Icon = cfg.Icon;
  return (
    <Badge variant="outline" className={`gap-1 text-xs ${cfg.cls}`}>
      <Icon className="w-3 h-3" />{cfg.label}
    </Badge>
  );
}

function StatusChip({ status }) {
  return (
    <Badge variant="outline" className={`text-xs capitalize ${STATUS_MAP[status] || "bg-gray-100 text-gray-600"}`}>
      {(status || "—").replace("_", " ")}
    </Badge>
  );
}

export default function ReportResultsTable({ rows, isLoading, hasRun }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const deleteMutation = useMutation({
    mutationFn: async (row) => {
      if (row.source === "invoice") {
        await base44.entities.AccountingInvoice.delete(row.id);
      } else if (row.source === "payment") {
        await base44.entities.AccountingPayment.delete(row.id);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      qc.invalidateQueries({ queryKey: ["accounting-payments"] });
      toast({ title: "Record deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Send Now — identical flow to InvoiceDeliveryActions.handleSendNow:
  // resendInvoice with sendNow:true, same toast text and error helpers, and
  // invalidates ["accounting-invoices"] so the row refreshes.
  const sendNowMutation = useMutation({
    mutationFn: (row) =>
      base44.functions.invoke("resendInvoice", { invoice_id: row.id, sendNow: true }),
    onSuccess: (res) => {
      if (res.data?.success) {
        toast({ title: "Invoice sent" });
        qc.invalidateQueries({ queryKey: ["accounting-invoices"] });
      } else {
        const friendly = friendlyDeliveryError(res.data?.error);
        // eslint-disable-next-line no-console
        console.error("[invoice send] failed:", res.data?.error);
        toast({ title: "Send failed", description: friendly, variant: "destructive" });
      }
    },
    onError: (err) => {
      const friendly = reportDeliveryFailure(err, "invoice send");
      toast({ title: "Send failed", description: friendly, variant: "destructive" });
    },
  });

  if (!hasRun) {
    return (
      <Card>
        <CardContent className="py-16 text-center text-muted-foreground text-sm">
          <FileText className="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">No report generated yet.</p>
          <p className="text-xs mt-1">Set your filters above and click <strong>Run Report</strong>.</p>
        </CardContent>
      </Card>
    );
  }

  if (isLoading) {
    return (
      <Card>
        <CardContent className="py-16 flex justify-center">
          <div className="w-7 h-7 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </CardContent>
      </Card>
    );
  }

  if (rows.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-muted-foreground text-sm">
          No transactions matched your filters.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="p-0">
        <div className="px-4 py-2 border-b text-xs text-muted-foreground">
          {rows.length} record{rows.length !== 1 ? "s" : ""} found
        </div>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Date</TableHead>
                <TableHead className="text-xs">Resident</TableHead>
                <TableHead className="text-xs hidden md:table-cell">Payer</TableHead>
                <TableHead className="text-xs hidden lg:table-cell">Facility</TableHead>
                <TableHead className="text-xs hidden lg:table-cell">LLC</TableHead>
                <TableHead className="text-xs">Type</TableHead>
                <TableHead className="text-xs hidden sm:table-cell">Reference</TableHead>
                <TableHead className="text-xs text-right">Amount</TableHead>
                <TableHead className="text-xs text-right hidden md:table-cell">Balance</TableHead>
                <TableHead className="text-xs">Status</TableHead>
                <TableHead className="text-xs w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(row => (
                <TableRow key={`${row.source}-${row.id}`} className="text-xs">
                  <TableCell className="text-muted-foreground whitespace-nowrap">
                    {safeDate(row.date)}
                  </TableCell>
                  <TableCell>
                    {row.residentName && row.resident_id
                      ? <a href={`/residents/${row.resident_id}?tab=billing`} className="font-medium text-primary hover:underline">{row.residentName}</a>
                      : <span className="text-muted-foreground italic">{row.residentName || "—"}</span>}
                  </TableCell>
                  <TableCell className="hidden md:table-cell text-muted-foreground">{row.payerName || "—"}</TableCell>
                  <TableCell className="hidden lg:table-cell text-muted-foreground">{row.facilityName || "—"}</TableCell>
                  <TableCell className="hidden lg:table-cell text-muted-foreground">{row.llcName || "—"}</TableCell>
                  <TableCell>
                    {row.resident_id && row.source !== "audit" ? (
                      <a href={`/residents/${row.resident_id}?tab=billing`} className="hover:opacity-80">
                        <TypeChip displayType={row.displayType} />
                      </a>
                    ) : (
                      <TypeChip displayType={row.displayType} />
                    )}
                  </TableCell>
                  <TableCell className="hidden sm:table-cell font-mono text-muted-foreground">{row.reference || "—"}</TableCell>
                  <TableCell className="text-right font-semibold">{fmt(row.amount)}</TableCell>
                  <TableCell className={`text-right font-semibold hidden md:table-cell ${(row.balance || 0) > 0 ? "text-orange-600" : "text-muted-foreground"}`}>
                    {fmt(row.balance)}
                  </TableCell>
                  <TableCell>
                    {row.resident_id && row.source !== "audit" ? (
                      <a href={`/residents/${row.resident_id}?tab=billing`} className="hover:opacity-80">
                        <StatusChip status={row.status} />
                      </a>
                    ) : (
                      <StatusChip status={row.status} />
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      {row.source === "invoice" && row.status === "open" && (() => {
                        const enabled = canSendInvoice(row);
                        const tip = enabled ? "Send invoice now" : sendDisabledReason(row);
                        return (
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span
                                  role="button"
                                  tabIndex={enabled ? 0 : -1}
                                  aria-disabled={!enabled}
                                  onClick={() => {
                                    if (enabled && !sendNowMutation.isPending) sendNowMutation.mutate(row);
                                  }}
                                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md ${
                                    enabled
                                      ? "text-primary hover:bg-primary/10 cursor-pointer"
                                      : "text-muted-foreground/40 cursor-not-allowed"
                                  }`}
                                >
                                  <Send className="w-3.5 h-3.5" />
                                </span>
                              </TooltipTrigger>
                              <TooltipContent>{tip}</TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        );
                      })()}
                      {row.resident_id && row.source !== "audit" && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-primary hover:text-primary hover:bg-primary/10"
                          onClick={() => navigate(`/residents/${row.resident_id}?tab=billing`)}
                          title="Open resident billing"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </Button>
                      )}
                      {row.source !== "audit" && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-destructive hover:text-destructive hover:bg-destructive/10"
                          onClick={() => {
                            if (window.confirm(`Delete this ${row.displayType}?`)) {
                              deleteMutation.mutate(row);
                            }
                          }}
                          disabled={deleteMutation.isPending}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}