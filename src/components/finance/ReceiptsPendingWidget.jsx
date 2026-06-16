import React, { useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { formatCurrency } from "@/lib/financeUtils";
import { AlertTriangle, Clock, ChevronRight } from "lucide-react";

export default function ReceiptsPendingWidget() {
  const { data: receiptsPending = [] } = useQuery({
    queryKey: ["receipts-pending"],
    queryFn: () => base44.entities.ReceiptPending.filter({ status: { $in: ["pending", "submitted"] } }),
    staleTime: 2 * 60 * 1000,
  });

  const { data: cardholders = [] } = useQuery({
    queryKey: ["cardholders-all"],
    queryFn: () => base44.entities.CardHolder.list(),
    staleTime: 5 * 60 * 1000,
  });

  const cardholderMap = useMemo(() => Object.fromEntries(cardholders.map(c => [c.id, c])), [cardholders]);

  const now = new Date();
  const overdue = useMemo(() => 
    receiptsPending.filter(r => new Date(r.due_date) < now && r.status !== "approved"),
    [receiptsPending, now]
  );

  const dueToday = useMemo(() =>
    receiptsPending.filter(r => {
      const due = new Date(r.due_date);
      return due.toDateString() === now.toDateString();
    }),
    [receiptsPending, now]
  );

  const topOldest = useMemo(() =>
    receiptsPending
      .filter(r => r.status !== "approved")
      .sort((a, b) => new Date(a.due_date) - new Date(b.due_date))
      .slice(0, 5),
    [receiptsPending]
  );

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm flex items-center justify-between">
          Receipts Pending
          {overdue.length > 0 && <Badge className="bg-red-100 text-red-700">{overdue.length} overdue</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {overdue.length > 0 && (
          <Alert className="border-red-200 bg-red-50">
            <AlertTriangle className="h-4 w-4 text-red-600" />
            <AlertDescription className="text-red-700 text-xs">
              {overdue.length} receipt{overdue.length > 1 ? "s" : ""} overdue
            </AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-3 gap-2 text-center">
          <div>
            <p className="text-xs text-muted-foreground">Overdue</p>
            <p className="text-lg font-bold text-red-600">{overdue.length}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Due Today</p>
            <p className="text-lg font-bold text-amber-600">{dueToday.length}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Pending</p>
            <p className="text-lg font-bold text-blue-600">{receiptsPending.length}</p>
          </div>
        </div>

        {topOldest.length > 0 && (
          <div className="space-y-2 pt-2 border-t">
            <p className="text-xs font-semibold text-muted-foreground">Top 5 Oldest Pending</p>
            {topOldest.map(r => {
              const cardholder = cardholderMap[r.cardholder_id];
              const isOverdue = new Date(r.due_date) < now;
              return (
                <Link
                  key={r.id}
                  to="/receipts-review"
                  className={`block text-xs p-2 rounded border hover:ring-1 hover:ring-primary/40 transition ${isOverdue ? "border-red-200 bg-red-50" : "border-amber-200 bg-amber-50"}`}
                >
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="font-medium">{cardholder?.name || "Unknown"}</p>
                      <p className="text-muted-foreground">{r.vendor_name}</p>
                    </div>
                    <p className="font-semibold text-right">{formatCurrency(r.amount)}</p>
                  </div>
                  <p className={`text-xs mt-1 ${isOverdue ? "text-red-700" : "text-amber-700"}`}>
                    Due: {new Date(r.due_date).toLocaleDateString()}
                  </p>
                </Link>
              );
            })}
          </div>
        )}

        <Link
          to="/receipts-review"
          className="flex items-center justify-between text-xs text-primary hover:text-primary/80 pt-2"
        >
          View all receipts <ChevronRight className="w-3 h-3" />
        </Link>
      </CardContent>
    </Card>
  );
}