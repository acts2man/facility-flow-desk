import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { canReviewTimeOff, canReviewAllHomesTimeOff } from "@/lib/permissions";
import {
  fetchTimeOffQueue,
  approveTimeOff,
  denyTimeOff,
} from "@/lib/timeOffQueue";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import {
  Calendar, Home, Clock, CheckCircle2, XCircle, AlertCircle, ShieldAlert, Loader2, User,
} from "lucide-react";

// ── Date/time formatting (UTC-safe for DATE columns; local for timestamps) ───
// starts_on / ends_on are DATE columns — format them in UTC so they never slip
// a day. requested_at / decided_at are timestamptz — show them in Pacific.
function fmtDate(iso) {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
function fmtRange(startsOn, endsOn) {
  if (!endsOn || endsOn === startsOn) return fmtDate(startsOn);
  return `${fmtDate(startsOn)} – ${fmtDate(endsOn)}`;
}
function fmtWhen(ts) {
  if (!ts) return "—";
  const normalized = String(ts).endsWith("Z") || /[+-]\d\d:?\d\d$/.test(ts) ? ts : `${ts}Z`;
  try {
    return new Date(normalized).toLocaleString("en-US", {
      timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    });
  } catch {
    return "—";
  }
}
const prettyVia = (via) => {
  if (!via) return "—";
  if (via === "caregiver_link") return "Caregiver link";
  if (via === "caregiver_portal") return "Caregiver portal";
  return String(via).replace(/_/g, " ");
};
const titleCase = (s) => (s ? String(s).replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "—");

const STATUS_META = {
  pending: { label: "Pending", cls: "bg-yellow-100 text-yellow-800 border-yellow-200 dark:bg-yellow-950 dark:text-yellow-300", Icon: AlertCircle },
  approved: { label: "Approved", cls: "bg-green-100 text-green-800 border-green-200 dark:bg-green-950 dark:text-green-300", Icon: CheckCircle2 },
  denied: { label: "Denied", cls: "bg-red-100 text-red-800 border-red-200 dark:bg-red-950 dark:text-red-300", Icon: XCircle },
};

// ── Decision dialog (Approve = note optional, Deny = note REQUIRED) ───────────
function DecisionDialog({ row, mode, onClose, onDecided }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const denying = mode === "deny";

  const submit = async () => {
    if (denying && !note.trim()) {
      toast({ variant: "destructive", title: "Reason required", description: "A note is required to deny a request." });
      return;
    }
    setSaving(true);
    try {
      const args = { decidedBy: user?.id || null, decisionNote: note };
      if (denying) await denyTimeOff(row.id, args);
      else await approveTimeOff(row.id, args);
      toast({ title: denying ? "Request denied" : "Request approved", description: `${row.staffName || "Caregiver"} · ${fmtRange(row.starts_on, row.ends_on)}` });
      onDecided();
    } catch (e) {
      toast({ variant: "destructive", title: "Could not save decision", description: String(e?.message || e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{denying ? "Deny time off" : "Approve time off"}</DialogTitle>
          <DialogDescription>
            {row.staffName || "Caregiver"}{row.homeName ? ` · ${row.homeName}` : ""} · {fmtRange(row.starts_on, row.ends_on)}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <label className="text-sm font-medium">
            {denying ? "Reason for denial (required)" : "Note (optional)"}
          </label>
          <Textarea
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={denying ? "Explain why this request can't be approved…" : "Add an optional note for the caregiver…"}
          />
          {denying && (
            <p className="text-xs text-muted-foreground">The caregiver sees this reason on their request.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button
            onClick={submit}
            disabled={saving}
            className={denying ? "bg-red-600 hover:bg-red-700 text-white" : ""}
          >
            {saving ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" />Saving…</> : denying ? "Deny request" : "Approve request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RequestCard({ row, canDecide, onApprove, onDeny }) {
  const meta = STATUS_META[row.status] || STATUS_META.pending;
  return (
    <Card>
      <CardContent className="pt-5">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-semibold text-foreground">
              <User className="w-4 h-4 text-muted-foreground shrink-0" />
              <span className="truncate">{row.staffName || <span className="text-muted-foreground italic">Unlinked staff</span>}</span>
            </div>
            {row.homeName && (
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-0.5">
                <Home className="w-3.5 h-3.5" />{row.homeName}
              </div>
            )}
          </div>
          <Badge variant="outline" className={`${meta.cls} text-xs flex items-center gap-1 shrink-0`}>
            <meta.Icon className="w-3 h-3" />{meta.label}
          </Badge>
        </div>

        <div className="flex items-center gap-2 text-sm font-medium mb-2">
          <Calendar className="w-4 h-4 text-muted-foreground" />
          {fmtRange(row.starts_on, row.ends_on)}
        </div>

        <div className="flex flex-wrap gap-1.5 mb-2">
          {row.scope && <Badge variant="secondary" className="text-xs">{titleCase(row.scope)}</Badge>}
          {row.reason && <Badge variant="outline" className="text-xs">{row.reason}</Badge>}
        </div>

        {row.note && <p className="text-sm text-muted-foreground mb-2 line-clamp-3">{row.note}</p>}

        <div className="text-xs text-muted-foreground space-y-0.5 mb-3">
          <p className="flex items-center gap-1"><Clock className="w-3 h-3" />Requested {fmtWhen(row.requested_at || row.created_at)} · via {prettyVia(row.requested_via)}</p>
          {row.status !== "pending" && row.decided_at && (
            <p>Decision {fmtWhen(row.decided_at)}{row.decision_note ? ` — “${row.decision_note}”` : ""}</p>
          )}
        </div>

        {row.status === "pending" && canDecide && (
          <div className="flex gap-2">
            <Button size="sm" className="bg-green-600 hover:bg-green-700 text-white" onClick={() => onApprove(row)}>
              <CheckCircle2 className="w-4 h-4 mr-1" />Approve
            </Button>
            <Button size="sm" variant="outline" className="border-red-300 text-red-700 hover:bg-red-50 dark:hover:bg-red-950" onClick={() => onDeny(row)}>
              <XCircle className="w-4 h-4 mr-1" />Deny
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function QueueGrid({ rows, isLoading, emptyText, canDecide, onApprove, onDeny }) {
  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-48">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!rows.length) {
    return (
      <div className="flex flex-col items-center justify-center h-48 text-muted-foreground">
        <Calendar className="w-10 h-10 mb-2 opacity-40" />
        <p>{emptyText}</p>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      {rows.map((row) => (
        <RequestCard key={row.id} row={row} canDecide={canDecide} onApprove={onApprove} onDeny={onDeny} />
      ))}
    </div>
  );
}

export default function TimeOff() {
  const { user, functionalRole, isReadOnly } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState("pending");
  const [decision, setDecision] = useState(null); // { row, mode }

  const isReviewer = canReviewTimeOff(functionalRole, user?.role);
  const seeAllHomes = canReviewAllHomesTimeOff(functionalRole, user?.role);

  // Home scope for non-Executive reviewers: their UserFacilityAccess facility
  // ids. Executive Director / super-roles see every home (null = unrestricted).
  const { data: allowedHomeIds = null } = useQuery({
    queryKey: ["timeoff-reviewer-homes", user?.email],
    enabled: isReviewer && !seeAllHomes && !!user?.email,
    queryFn: async () => {
      const rows = await base44.entities.UserFacilityAccess.filter({ user_email: user.email });
      return (Array.isArray(rows) ? rows : []).map((r) => r.facility_id).filter(Boolean);
    },
  });

  const pendingQ = useQuery({ queryKey: ["timeoff-queue", "pending"], queryFn: () => fetchTimeOffQueue(["pending"]), enabled: isReviewer });
  const approvedQ = useQuery({ queryKey: ["timeoff-queue", "approved"], queryFn: () => fetchTimeOffQueue(["approved"]), enabled: isReviewer });
  const deniedQ = useQuery({ queryKey: ["timeoff-queue", "denied"], queryFn: () => fetchTimeOffQueue(["denied"]), enabled: isReviewer });

  // Scope a fetched set to the reviewer's homes (Executive Director = all).
  // Scoped reviewers never see requests whose staff has no assigned home.
  const scope = useMemo(() => {
    if (seeAllHomes) return (rows) => rows;
    const set = new Set(allowedHomeIds || []);
    return (rows) => rows.filter((r) => r.homeId && set.has(r.homeId));
  }, [seeAllHomes, allowedHomeIds]);

  const pendingRows = useMemo(() => scope(pendingQ.data || []), [pendingQ.data, scope]);
  const approvedRows = useMemo(() => scope(approvedQ.data || []), [approvedQ.data, scope]);
  const deniedRows = useMemo(() => scope(deniedQ.data || []), [deniedQ.data, scope]);

  const refreshAll = () => qc.invalidateQueries({ queryKey: ["timeoff-queue"] });
  const canDecide = isReviewer && !isReadOnly;

  if (!isReviewer) {
    return (
      <>
        <PageHeader title="PTO Review Queue" description="Approve or deny caregiver time-off requests" />
        <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
          <ShieldAlert className="w-12 h-12 mb-3 opacity-40" />
          <p className="text-lg font-semibold text-foreground">No access to the review queue</p>
          <p className="text-sm">Only Executive Directors, Home Directors, and Office Managers can review requests.</p>
          <p className="text-sm mt-1">Caregivers can submit and track their own requests from the Timesheets page.</p>
        </div>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="PTO Review Queue"
        description={seeAllHomes ? "Approve or deny caregiver time-off requests across all homes" : "Approve or deny time-off requests for your homes"}
      />

      {isReadOnly && (
        <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-2 text-xs text-amber-800 dark:text-amber-300 mb-4">
          You're viewing as another user — decisions are disabled.
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="pending" className="gap-1.5">
            Pending
            {pendingRows.length > 0 && (
              <span className="ml-1 rounded-full bg-yellow-500 text-white text-[10px] font-bold px-1.5 py-0.5 leading-none">{pendingRows.length}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value="approved">Approved</TabsTrigger>
          <TabsTrigger value="denied">Denied</TabsTrigger>
        </TabsList>

        <TabsContent value="pending" className="mt-4">
          <QueueGrid
            rows={pendingRows}
            isLoading={pendingQ.isLoading}
            emptyText="No pending requests."
            canDecide={canDecide}
            onApprove={(row) => setDecision({ row, mode: "approve" })}
            onDeny={(row) => setDecision({ row, mode: "deny" })}
          />
        </TabsContent>
        <TabsContent value="approved" className="mt-4">
          <QueueGrid rows={approvedRows} isLoading={approvedQ.isLoading} emptyText="No approved requests yet." canDecide={false} />
        </TabsContent>
        <TabsContent value="denied" className="mt-4">
          <QueueGrid rows={deniedRows} isLoading={deniedQ.isLoading} emptyText="No denied requests." canDecide={false} />
        </TabsContent>
      </Tabs>

      {decision && (
        <DecisionDialog
          row={decision.row}
          mode={decision.mode}
          onClose={() => setDecision(null)}
          onDecided={() => { setDecision(null); refreshAll(); }}
        />
      )}
    </>
  );
}
