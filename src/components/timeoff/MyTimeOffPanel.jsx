import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import {
  getMyStaffRecord,
  fetchMyTimeOff,
  createCaregiverTimeOff,
} from "@/lib/timeOffQueue";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { CalendarPlus, Loader2, CheckCircle2, XCircle, AlertCircle, Info } from "lucide-react";

// Leave categories offered to caregivers. Stored on time_off.scope (a NOT NULL
// column); free-text reason/note carry the detail.
const SCOPE_OPTIONS = [
  { value: "vacation", label: "Vacation" },
  { value: "sick", label: "Sick" },
  { value: "personal", label: "Personal" },
  { value: "bereavement", label: "Bereavement" },
  { value: "family", label: "Family / caregiving" },
  { value: "jury_duty", label: "Jury duty" },
  { value: "unpaid", label: "Unpaid leave" },
  { value: "other", label: "Other" },
];

function fmtDate(iso) {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
function fmtRange(a, b) {
  if (!b || b === a) return fmtDate(a);
  return `${fmtDate(a)} – ${fmtDate(b)}`;
}
const titleCase = (s) => (s ? String(s).replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "—");

const STATUS_META = {
  pending: { label: "Pending", cls: "bg-yellow-100 text-yellow-800 dark:bg-yellow-950 dark:text-yellow-300", Icon: AlertCircle },
  approved: { label: "Approved", cls: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300", Icon: CheckCircle2 },
  denied: { label: "Denied", cls: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300", Icon: XCircle },
};

function RequestModal({ staffId, onClose, onSaved }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [scope, setScope] = useState("vacation");
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!startsOn || !endsOn) { toast({ variant: "destructive", title: "Dates required", description: "Pick a start and end date." }); return; }
    if (endsOn < startsOn) { toast({ variant: "destructive", title: "Invalid range", description: "The end date can't be before the start date." }); return; }
    setSaving(true);
    try {
      await createCaregiverTimeOff({
        staffId, scope, reason, startsOn, endsOn, note, createdBy: user?.id || null,
      });
      toast({ title: "Request submitted", description: `${fmtRange(startsOn, endsOn)} — pending approval.` });
      onSaved();
    } catch (e) {
      toast({ variant: "destructive", title: "Could not submit", description: String(e?.message || e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Request time off</DialogTitle>
          <DialogDescription>Your request goes to your Home Director for approval.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label className="text-xs">Type of time off</Label>
            <Select value={scope} onValueChange={setScope}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {SCOPE_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Start date</Label><Input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></div>
            <div><Label className="text-xs">End date</Label><Input type="date" value={endsOn} min={startsOn || undefined} onChange={(e) => setEndsOn(e.target.value)} /></div>
          </div>
          <div>
            <Label className="text-xs">Reason (optional)</Label>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Short reason…" />
          </div>
          <div>
            <Label className="text-xs">Note (optional)</Label>
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything your director should know…" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving}>
            {saving ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" />Submitting…</> : "Submit request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Self-contained "my time off" card: resolves the logged-in user's staff record
// by email, lets them submit a request, and lists their own requests + status.
// Shows nothing but a clear message when the account isn't linked to a staff
// record (so it can't request on anyone's behalf). A caregiver only ever sees
// their OWN requests here — the list is filtered to their staff_id.
export default function MyTimeOffPanel() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [showModal, setShowModal] = useState(false);

  const staffQ = useQuery({
    queryKey: ["my-staff-record", user?.email],
    queryFn: () => getMyStaffRecord(user.email),
    enabled: !!user?.email,
    staleTime: 5 * 60 * 1000,
  });
  const myStaff = staffQ.data || null;

  const requestsQ = useQuery({
    queryKey: ["my-time-off", myStaff?.id],
    queryFn: () => fetchMyTimeOff(myStaff.id),
    enabled: !!myStaff?.id,
  });
  const requests = requestsQ.data || [];

  const refresh = () => qc.invalidateQueries({ queryKey: ["my-time-off", myStaff?.id] });

  return (
    <Card>
      <CardHeader className="pb-3 flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base flex items-center gap-2">
          <CalendarPlus className="w-4 h-4 text-primary" />My Time Off
        </CardTitle>
        <Button size="sm" onClick={() => setShowModal(true)} disabled={!myStaff?.id}>
          <CalendarPlus className="w-4 h-4 mr-1" />Request Time Off
        </Button>
      </CardHeader>
      <CardContent className="pt-0">
        {staffQ.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
            <Loader2 className="w-4 h-4 animate-spin" />Loading your record…
          </div>
        ) : !myStaff?.id ? (
          <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 p-2 text-xs text-amber-800 dark:text-amber-300">
            <Info className="w-4 h-4 shrink-0 mt-0.5" />
            <span>Your login isn't linked to a staff record yet, so time-off requests can't be submitted here. Ask an administrator to set your email on your staff profile.</span>
          </div>
        ) : requestsQ.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
            <Loader2 className="w-4 h-4 animate-spin" />Loading your requests…
          </div>
        ) : requests.length === 0 ? (
          <p className="text-sm text-muted-foreground py-1">You have no time-off requests. Use the button above to submit one.</p>
        ) : (
          <ul className="divide-y divide-border">
            {requests.map((r) => {
              const meta = STATUS_META[r.status] || STATUS_META.pending;
              return (
                <li key={r.id} className="py-2 flex items-center justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium">{fmtRange(r.starts_on, r.ends_on)}</div>
                    <div className="text-xs text-muted-foreground truncate">
                      {titleCase(r.scope)}{r.reason ? ` · ${r.reason}` : ""}
                      {r.status === "denied" && r.decision_note ? ` — “${r.decision_note}”` : ""}
                    </div>
                  </div>
                  <Badge variant="secondary" className={`${meta.cls} text-xs flex items-center gap-1 shrink-0`}>
                    <meta.Icon className="w-3 h-3" />{meta.label}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>

      {showModal && myStaff?.id && (
        <RequestModal
          staffId={myStaff.id}
          onClose={() => setShowModal(false)}
          onSaved={() => { setShowModal(false); refresh(); }}
        />
      )}
    </Card>
  );
}
