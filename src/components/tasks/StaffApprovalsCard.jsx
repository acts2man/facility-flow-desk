import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { ShieldCheck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { approvalCategoryLabel, formatApprovalAmount } from "@/lib/taskApprovals";
import { HISTORY_STATUSES, historyStatus } from "@/lib/approvalHistory";
import { listApprovalsAboutStaff } from "@/lib/approvalHistoryApi";

const STATUS_STYLE = { waiting: "bg-amber-100 text-amber-800", approved: "bg-emerald-100 text-emerald-800", declined: "bg-red-100 text-red-700" };
const day = (v) => {
  try { return format(parseISO(String(v)), "MMM d, yyyy"); } catch { return ""; }
};

/** Staff record: approval requests about this person. Draws nothing when there are none the viewer may read. */
export default function StaffApprovalsCard({ staffId }) {
  const { data: rows = [] } = useQuery({
    queryKey: ["staff-approvals", staffId],
    queryFn: () => listApprovalsAboutStaff(staffId),
    enabled: !!staffId,
    staleTime: 30000,
  });
  if (!rows.length) return null;
  return (
    <Card className="mb-4">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2"><ShieldCheck className="w-4 h-4" /> Approval requests about this person</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {rows.map((t) => {
          const st = historyStatus(t);
          return (
            <Link key={t.id} to={`/tasks?task=${t.id}`} className="block rounded-md border p-2 hover:bg-slate-50">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge className={`${STATUS_STYLE[st]} border-0`}>{HISTORY_STATUSES.find((s) => s.value === st)?.label}</Badge>
                <span className="font-medium">{t.title}</span>
                <span className="text-muted-foreground">{approvalCategoryLabel(t.approval_category)}</span>
                {t.approval_amount != null && <span className="font-semibold">{formatApprovalAmount(t.approval_amount, t.approval_recurrence)}</span>}
              </div>
              <p className="text-xs text-muted-foreground">
                Submitted by {t.submitted_by_name || "Unknown"} on {day(t.created_at)}
                {st === "approved" && ` · Approved by ${t.approved_by_name || "Unknown"} on ${day(t.closed_at)}`}
                {t.own_day_rate != null && ` · Holiday pay: $${Number(t.own_day_rate).toFixed(2)} total for the day on ${(t.approval_pay_dates || []).map((d) => day(d)).join(", ")}`}
              </p>
            </Link>
          );
        })}
      </CardContent>
    </Card>
  );
}
