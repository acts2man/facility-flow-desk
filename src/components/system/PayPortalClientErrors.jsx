// ============================================================================
// PayPortalClientErrors — what payers saw go wrong on the hosted pay page.
//
// A plain, read-only list of pay_portal_client_error rows: when, which LLC,
// which invoice (or PNI account), which stage of the flow, and the EXACT
// message the payer was shown. Rows are written by pay-portal's `client_error`
// action from the payer's browser; nothing here writes anything. The table
// holds no payer identity by design — do not add name/email lookups to this
// list, the invoice number and resident id are as far as it goes.
// ============================================================================

import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { fetchOperationalInvoicesByIds } from "@/lib/invoiceOperationalApi";
import { useQuery } from "@tanstack/react-query";
import { MonitorX, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";
import { format, parseISO } from "date-fns";

const STAGE_LABEL = {
  load: "Page load",
  quote: "Quote",
  prepare: "Prepare",
  confirm: "Confirm",
  stripe_elements: "Stripe form",
  next_action: "Bank / 3DS",
  receipt: "Receipt",
  render: "Page crash",
  unknown: "Unknown",
};

function when(ts) {
  if (!ts) return "—";
  try {
    return format(parseISO(ts), "MMM d, h:mm a");
  } catch {
    return ts;
  }
}

export default function PayPortalClientErrors() {
  const [limit, setLimit] = useState(50);

  const { data: rows = [], isLoading, isFetching, refetch } = useQuery({
    queryKey: ["pay-portal-client-errors", limit],
    staleTime: 60_000,
    queryFn: () => base44.entities.PayPortalClientError.list("-created_at", limit),
  });

  const invoiceIds = [...new Set(rows.map((r) => r.invoice_id).filter(Boolean))];
  const { data: invoices = [] } = useQuery({
    queryKey: ["pay-portal-client-errors-invoices", invoiceIds.join(",")],
    enabled: invoiceIds.length > 0,
    staleTime: 60_000,
    // Limited-data view -- only inv.number is read below.
    queryFn: () => fetchOperationalInvoicesByIds(invoiceIds),
  });
  const invoiceById = Object.fromEntries(invoices.map((i) => [i.id, i]));

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <MonitorX className="w-4 h-4 text-red-500" />
            Pay page errors (last {limit})
            {rows.length > 0 ? (
              <Badge className="bg-red-100 text-red-700 border-0">{rows.length}</Badge>
            ) : null}
          </span>
          <span className="flex items-center gap-1">
            {rows.length >= limit ? (
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setLimit(limit + 100)}>
                Show more
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" className="h-7 text-xs gap-1" onClick={() => refetch()} disabled={isFetching}>
              <RefreshCw className={`w-3 h-3 ${isFetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </span>
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Reported from the payer's browser at the moment an error was shown on /pay or /pay-pni. The
          message column is the exact text the payer read.
        </p>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No pay page errors reported.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="py-1.5 pr-3 font-medium whitespace-nowrap">When</th>
                  <th className="py-1.5 pr-3 font-medium">LLC</th>
                  <th className="py-1.5 pr-3 font-medium">Invoice</th>
                  <th className="py-1.5 pr-3 font-medium">Stage</th>
                  <th className="py-1.5 pr-3 font-medium">Message</th>
                  <th className="py-1.5 font-medium">Code</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const inv = r.invoice_id ? invoiceById[r.invoice_id] : null;
                  return (
                    <tr key={r.id} className="border-b last:border-0 align-top">
                      <td className="py-1.5 pr-3 whitespace-nowrap">{when(r.created_at)}</td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{r.llc_id || "—"}</td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">
                        {!r.token_id ? (
                          <span className="text-red-600">link not resolved</span>
                        ) : (
                          <>
                            {inv ? (inv.number || inv.id) : r.payable_type === "pni" ? "PNI account" : (r.invoice_id || "—")}
                            {r.resident_id ? (
                              <>
                                {" "}
                                <Link to={`/residents/${r.resident_id}`} className="text-primary underline">resident</Link>
                              </>
                            ) : null}
                          </>
                        )}
                      </td>
                      <td className="py-1.5 pr-3 whitespace-nowrap">{STAGE_LABEL[r.stage] || r.stage}</td>
                      <td className="py-1.5 pr-3 break-words max-w-md">{r.message}</td>
                      <td className="py-1.5 font-mono text-[11px] break-all">{r.error_code || ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
