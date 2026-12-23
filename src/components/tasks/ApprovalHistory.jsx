import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Search, CalendarDays } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { approvalCategoryLabel, formatApprovalAmount } from "@/lib/taskApprovals";
import {
  HISTORY_STATUSES, REGARDING_KINDS, historyStatus, filterApprovalHistory, historyFilterOptions,
  regardingKindLabel, regardingName, PAY_STATUS_LABELS, payWorkers,
} from "@/lib/approvalHistory";
import { getApprovalPayPreview, listStaffForApprovals, staffDisplayName } from "@/lib/approvalHistoryApi";

const STATUS_STYLE = {
  waiting: "bg-amber-100 text-amber-800",
  approved: "bg-emerald-100 text-emerald-800",
  declined: "bg-red-100 text-red-700",
};

function fmtDate(v) {
  if (!v) return "";
  try { return format(parseISO(String(v)), "MMM d, yyyy h:mm a"); } catch { return String(v); }
}

function Chip({ active, onClick, children }) {
  return (
    <Button type="button" size="sm" variant={active ? "default" : "outline"} className="h-7 rounded-full px-3 text-xs" onClick={onClick}>
      {children}
    </Button>
  );
}

/** Per-day holiday pay status, read from the server (it hides amounts from non-payroll seats). */
export function DayPayStatus({ taskId }) {
  const staffNameFor = useApprovalStaffNames(!!taskId);
  const { data, isLoading, error } = useQuery({
    queryKey: ["approval-pay-preview", taskId],
    queryFn: () => getApprovalPayPreview(taskId),
    enabled: !!taskId,
    staleTime: 15000,
  });
  if (!taskId) return null;
  if (isLoading) return <p className="text-xs text-muted-foreground">Checking holiday pay…</p>;
  if (error) return <p className="text-xs text-muted-foreground">Holiday pay status is not available.</p>;
  if (!data) return null;
  const multi = (data.workers || []).length > 1;
  return (
    <div className="mt-2 rounded-md border bg-slate-50 p-2 text-xs space-y-1">
      <p className="font-medium flex items-center gap-1"><CalendarDays className="w-3.5 h-3.5" /> Holiday pay by day</p>
      {data.approved && data.approver_is_executive === false && (
        <p className="text-amber-700">Approved by someone who is not an executive, so nothing is added to the payout.</p>
      )}
      {(data.dates || []).map((d) => (
        <div key={`${d.staff_id || ""}-${d.work_date}`} className="flex flex-wrap gap-x-2">
          {multi && <span className="font-medium">{staffNameFor(d.staff_id) || "Worker"}</span>}
          <span className="font-medium">{format(parseISO(d.work_date), "EEE MMM d")}</span>
          <span>{PAY_STATUS_LABELS[d.status] || d.status}</span>
          {d.amount != null && <span className="text-emerald-700">+${Number(d.amount).toFixed(2)}</span>}
          {d.paid === true && <span className="text-muted-foreground">(paid out)</span>}
        </div>
      ))}
    </div>
  );
}

/** Staff names for "who it is about" (cached; non-pay columns only). */
export function useApprovalStaffNames(enabled = true) {
  const { data: staff = [] } = useQuery({
    queryKey: ["approval-staff"],
    queryFn: listStaffForApprovals,
    enabled,
    staleTime: 5 * 60 * 1000,
  });
  return useMemo(() => {
    const m = new Map(staff.map((s) => [s.id, staffDisplayName(s)]));
    return (id) => m.get(id) || "";
  }, [staff]);
}

/** "About: Caregiver · Name" line for the task detail view. Draws nothing when the request is about nobody. */
export function ApprovalAboutLine({ task, nameFor, residentNameFor }) {
  const staffNameFor = useApprovalStaffNames(!!task?.regarding_staff_id);
  if (!task?.regarding_kind && !task?.regarding_staff_id && !task?.regarding_user_id) return null;
  const who = regardingName(task, { staffNameFor, userNameFor: nameFor, residentNameFor });
  return (
    <p><span className="font-medium">About:</span> {[regardingKindLabel(task.regarding_kind), who].filter(Boolean).join(" · ")}</p>
  );
}

/**
 * The approval requests this person can see, with quick-click filters and search.
 * `approvals` is already limited to what the login may see (task visibility rules).
 */
export default function ApprovalHistory({ approvals, nameFor, staffNameFor, residentNameFor, onOpen }) {
  const [status, setStatus] = useState("all");
  const [category, setCategory] = useState("all");
  const [submittedBy, setSubmittedBy] = useState("all");
  const [approvedBy, setApprovedBy] = useState("all");
  const [regardingKind, setRegardingKind] = useState("all");
  const [search, setSearch] = useState("");

  const names = useMemo(() => ({ nameFor, staffNameFor, userNameFor: nameFor, residentNameFor }), [nameFor, staffNameFor, residentNameFor]);
  const options = useMemo(() => historyFilterOptions(approvals, nameFor), [approvals, nameFor]);
  const rows = useMemo(
    () => filterApprovalHistory(approvals, { status, category, submittedBy, approvedBy, regardingKind, search }, names),
    [approvals, status, category, submittedBy, approvedBy, regardingKind, search, names],
  );
  const anyFilter = status !== "all" || category !== "all" || submittedBy !== "all" || approvedBy !== "all" || regardingKind !== "all" || search;

  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="p-3 space-y-2">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search a name, staff member, resident or subject" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-1.5 items-center">
            <span className="text-xs text-muted-foreground w-16">Status</span>
            {HISTORY_STATUSES.map((s) => (
              <Chip key={s.value} active={status === s.value} onClick={() => setStatus(s.value)}>{s.label}</Chip>
            ))}
          </div>
          <div className="flex flex-wrap gap-1.5 items-center">
            <span className="text-xs text-muted-foreground w-16">About</span>
            <Chip active={regardingKind === "all"} onClick={() => setRegardingKind("all")}>Anyone</Chip>
            {REGARDING_KINDS.map((k) => (
              <Chip key={k.value} active={regardingKind === k.value} onClick={() => setRegardingKind(k.value)}>{k.label}</Chip>
            ))}
          </div>
          {options.categories.length > 0 && (
            <div className="flex flex-wrap gap-1.5 items-center">
              <span className="text-xs text-muted-foreground w-16">Type</span>
              <Chip active={category === "all"} onClick={() => setCategory("all")}>All types</Chip>
              {options.categories.map((c) => (
                <Chip key={c.value} active={category === c.value} onClick={() => setCategory(c.value)}>{c.label}</Chip>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2 items-center">
            <Select value={submittedBy} onValueChange={setSubmittedBy}>
              <SelectTrigger className="h-8 w-56 text-xs"><SelectValue placeholder="Submitted by" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Submitted by: anyone</SelectItem>
                {options.submitters.map((o) => <SelectItem key={o.value} value={o.value}>Submitted by {o.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={approvedBy} onValueChange={setApprovedBy}>
              <SelectTrigger className="h-8 w-56 text-xs"><SelectValue placeholder="Approved by" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Approved by: anyone</SelectItem>
                {options.approvers.map((o) => <SelectItem key={o.value} value={o.value}>Approved by {o.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {anyFilter && (
              <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={() => {
                setStatus("all"); setCategory("all"); setSubmittedBy("all"); setApprovedBy("all"); setRegardingKind("all"); setSearch("");
              }}>Clear filters</Button>
            )}
            <span className="text-xs text-muted-foreground ml-auto">{rows.length} of {approvals.length}</span>
          </div>
        </CardContent>
      </Card>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground py-6 text-center">No approval requests match.</p>
      ) : rows.map((t) => {
        const st = historyStatus(t);
        const about = regardingName(t, names);
        const amount = t.approval_amount != null ? formatApprovalAmount(t.approval_amount, t.approval_recurrence) : "";
        return (
          <Card key={t.id} className="cursor-pointer hover:bg-slate-50" onClick={() => onOpen?.(t.id)}>
            <CardContent className="p-3 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className={`${STATUS_STYLE[st]} border-0`}>{HISTORY_STATUSES.find((s) => s.value === st)?.label}</Badge>
                <span className="font-medium text-sm">{t.title}</span>
                <Badge variant="outline" className="text-xs">{approvalCategoryLabel(t.approval_category)}</Badge>
                {amount && <span className="text-sm font-semibold">{amount}</span>}
              </div>
              <div className="text-xs text-muted-foreground flex flex-wrap gap-x-4">
                <span>Submitted by {nameFor(t.assigned_by) || "Unknown"} on {fmtDate(t.created_at)}</span>
                {st === "approved" && <span className="text-emerald-700">Approved by {nameFor(t.approved_by) || "Unknown"} on {fmtDate(t.closed_at)}</span>}
                {st === "declined" && t.review_note && <span className="text-red-700">Declined: {t.review_note}</span>}
                {(t.regarding_kind || about) && <span>About: {[regardingKindLabel(t.regarding_kind), about].filter(Boolean).join(" · ")}</span>}
              </div>
              {t.approval_day_rate != null && (
                <p className="text-xs">
                  Holiday pay on {(t.approval_pay_dates || []).map((d) => format(parseISO(d), "MMM d")).join(", ")}:{" "}
                  {payWorkers(t).map((w) => `${staffNameFor?.(w.staff_id) || "Worker"} $${w.rate.toFixed(2)} total a day`).join(" · ")}
                </p>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
