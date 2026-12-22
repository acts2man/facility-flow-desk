import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { X } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { REGARDING_KINDS, dayPayFormError } from "@/lib/approvalHistory";
import { listStaffForApprovals, staffDisplayName } from "@/lib/approvalHistoryApi";

const displayName = (u) =>
  u?.display_name || [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.email || "Unknown";

/**
 * Approval request form: "Who is this about?" and, for a worker, an optional
 * holiday / special day rate for named days. Once an executive approves the
 * request, the database adds the difference to that worker's payout for each
 * of those days whose time report is approved (approval_pay_rate_sync).
 */
export default function ApprovalRegardingFields({ form, set, activeUsers = [], residentSelected = false, StaffPicker }) {
  const [newDate, setNewDate] = useState("");
  const kind = form.regarding_kind || "";
  const meta = REGARDING_KINDS.find((k) => k.value === kind);
  const pickStaff = meta && meta.picks !== "resident";
  const { data: staff = [] } = useQuery({
    queryKey: ["approval-staff"],
    queryFn: listStaffForApprovals,
    enabled: !!pickStaff,
    staleTime: 5 * 60 * 1000,
  });
  const staffOptions = staff.filter((s) => s.status !== "inactive" || s.id === form.regarding_staff_id);
  const dates = form.approval_pay_dates || [];
  const err = dayPayFormError({ rate: form.approval_day_rate, dates, staffId: form.regarding_staff_id });

  const setKind = (v) => {
    const next = v === "none" ? "" : v;
    set("regarding_kind", next);
    const nextMeta = REGARDING_KINDS.find((k) => k.value === next);
    if (!nextMeta || nextMeta.picks === "resident") {
      set("regarding_staff_id", "");
      set("approval_day_rate", "");
      set("approval_pay_dates", []);
    }
    if (next !== "leadership") set("regarding_user_id", "");
  };
  const addDate = () => {
    if (!newDate || dates.includes(newDate)) return;
    set("approval_pay_dates", [...dates, newDate].sort());
    setNewDate("");
  };

  return (
    <div className="space-y-3 rounded-md border p-3">
      <div>
        <Label>Who is this about? (optional)</Label>
        <Select value={kind || "none"} onValueChange={setKind}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Nobody in particular</SelectItem>
            {REGARDING_KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>)}
          </SelectContent>
        </Select>
        {kind === "resident" && !residentSelected && (
          <p className="text-xs text-muted-foreground mt-1">Pick the resident in the Resident box above.</p>
        )}
      </div>

      {pickStaff && StaffPicker && (
        <div>
          <Label>Staff member</Label>
          <StaffPicker
            users={staffOptions}
            value={form.regarding_staff_id || ""}
            onChange={(id) => set("regarding_staff_id", id)}
            nameFor={staffDisplayName}
            noneLabel="Not picked"
          />
          <p className="text-xs text-muted-foreground mt-1">The request shows on this person's record.</p>
        </div>
      )}

      {kind === "leadership" && !form.regarding_staff_id && (
        <div>
          <Label>Or a CRM login</Label>
          <Select value={form.regarding_user_id || "none"} onValueChange={(v) => set("regarding_user_id", v === "none" ? "" : v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Not picked</SelectItem>
              {activeUsers.map((u) => <SelectItem key={u.id} value={u.id}>{displayName(u)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      )}

      {pickStaff && form.regarding_staff_id && (
        <div className="space-y-2">
          <Label>Holiday / special day pay (optional)</Label>
          <div className="flex gap-2 items-center">
            <span className="text-sm">$</span>
            <Input
              type="number" min="0" step="0.01" inputMode="decimal" className="w-32"
              placeholder="Day rate" value={form.approval_day_rate}
              onChange={(e) => set("approval_day_rate", e.target.value)}
            />
            <span className="text-sm text-muted-foreground">a day, for these days:</span>
          </div>
          <div className="flex gap-2 items-center">
            <Input type="date" className="w-44" value={newDate} onChange={(e) => setNewDate(e.target.value)} />
            <Button type="button" variant="outline" size="sm" onClick={addDate} disabled={!newDate}>Add day</Button>
          </div>
          {dates.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {dates.map((d) => (
                <Badge key={d} variant="outline" className="gap-1">
                  {format(parseISO(d), "EEE MMM d, yyyy")}
                  <button type="button" aria-label={`Remove ${d}`} onClick={() => set("approval_pay_dates", dates.filter((x) => x !== d))}>
                    <X className="w-3 h-3" />
                  </button>
                </Badge>
              ))}
            </div>
          )}
          {err ? (
            <p className="text-xs text-red-500">{err}</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Once an executive approves, the CRM adds the difference between this rate and the person's usual
              day rate to their payout for each of these days, as soon as that day's time report is approved.
              Team Leads do not need to add an adjustment by hand.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
