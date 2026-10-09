import React from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/lib/AuthContext";
import { listReviewDueItems } from "@/lib/legalCasesData";
import { REVIEW_SOURCES } from "@/lib/reviewDueSources";

/**
 * "Due for Monday review" — one tile, one card per SOURCE the viewer may see.
 * Sources and their access rules live in src/lib/reviewDueSources.js; the
 * database (review_due_items) enforces the same rules, so a seat that fails a
 * source's rule gets no rows and no count for it.
 */
const MAX_ROWS = 5;

export default function ReviewDueTile({ className = "mb-8" }) {
  const { functionalRole } = useAuth();
  const sources = REVIEW_SOURCES.filter((s) => s.canView({ functionalRole }));
  const { data: rows = [], isSuccess } = useQuery({
    queryKey: ["review-due-items"],
    queryFn: listReviewDueItems,
    enabled: sources.length > 0,
    staleTime: 60 * 1000,
  });
  if (sources.length === 0 || !isSuccess) return null;

  return (
    <div className={`grid grid-cols-1 lg:grid-cols-2 gap-4 ${className}`}>
      {sources.map((src) => {
        const items = rows.filter((r) => r.source === src.key);
        const overdue = items.filter((r) => r.is_overdue).length;
        return (
          <Card key={src.key}>
            <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <CalendarClock className="w-4 h-4" /> Due for Monday review — {src.title}
              </CardTitle>
              <Link to={src.viewAllHref} className="text-xs text-primary hover:underline">View all</Link>
            </CardHeader>
            <CardContent>
              <div className="flex items-baseline gap-2 mb-2">
                <span className={`text-3xl font-bold ${overdue ? "text-red-600" : ""}`}>{items.length}</span>
                <span className="text-xs text-muted-foreground">
                  due today or earlier{overdue ? ` · ${overdue} overdue` : ""}
                </span>
              </div>
              {items.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing due.</p>
              ) : (
                <ul className="divide-y">
                  {items.slice(0, MAX_ROWS).map((r) => (
                    <li key={r.item_id}>
                      <Link to={src.itemHref(r)} className="block py-2 hover:bg-muted/40 rounded px-1">
                        <div className="flex items-center gap-2">
                          <span className={`text-sm font-medium ${r.is_overdue ? "text-red-600" : ""}`}>{r.label}</span>
                          <Badge variant="secondary" className="text-[10px]">{src.subtitle(r)}</Badge>
                        </div>
                        {r.status_summary && <p className="text-xs text-muted-foreground truncate">{r.status_summary}</p>}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
