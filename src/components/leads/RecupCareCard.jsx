import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HeartPulse, Loader2, Building2, AlertTriangle, Check } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import RecupHomesDialog from "@/components/leads/RecupHomesDialog";
import {
  getTrack, saveTrack, saveAuthorization, recordDuty, recordDischarge,
} from "@/lib/recupTrackApi";
import {
  HOME_KINDS, AUTH_KINDS, AUTH_STATUSES, DISCHARGE_KINDS, TRACK_STATUSES, DUE_KINDS, EVENT_LABELS,
  CAP_LIMIT_DAYS, dueTone, capTone, authSpanDays, authFormError, explainRecupError,
} from "@/lib/recupTrack";

// ─────────────────────────────────────────────────────────────────────────────
// Anthem Recuperative Care: the card on the lead page.
//
// Shown only when the lead's primary payer is Anthem Recuperative Care AND the signed-in seat may use the track
// (LeadDetail passes `enabled`; false = null and no request). Recuperative Care is contracted directly with Anthem,
// not MasterCare, and shares nothing with the MasterCare card. Billing is not built here (phase 4).
// Every write is an RPC; each one returns the whole track, which replaces the cached copy.
// ─────────────────────────────────────────────────────────────────────────────

const selectClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring";

const TONE = {
  overdue: "bg-red-50 border-red-200 text-red-800",
  today: "bg-amber-50 border-amber-200 text-amber-800",
  soon: "bg-amber-50 border-amber-100 text-amber-800",
  later: "bg-slate-50 border-slate-200 text-slate-700",
};

const fmt = (d) => {
  if (!d) return "-";
  const [y, m, day] = String(d).slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};

export const recupTrackQueryKey = (leadId) => ["recup-track", leadId];

export default function RecupCareCard({ leadId, enabled }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [homesOpen, setHomesOpen] = useState(false);
  const key = recupTrackQueryKey(leadId);

  const q = useQuery({ queryKey: key, queryFn: () => getTrack(leadId), enabled: !!enabled && !!leadId });

  const run = useMutation({
    mutationFn: (fn) => fn(),
    onSuccess: (data) => {
      if (data && typeof data === "object") qc.setQueryData(key, (old) => ({ ...(old || {}), ...data }));
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast({ title: "Not saved", description: explainRecupError(e), variant: "destructive" }),
  });

  if (!enabled) return null;
  if (q.isLoading) {
    return <Card><CardContent className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Loading Recuperative Care…</CardContent></Card>;
  }
  if (q.isError) {
    return <Card><CardContent className="p-4 text-sm text-red-700">{explainRecupError(q.error)}</CardContent></Card>;
  }

  const d = q.data || {};
  const track = d.track;
  const today = d.today;
  const busy = run.isPending;

  return (
    <Card className="border-teal-200">
      <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base flex items-center gap-2">
          <HeartPulse className="w-4 h-4 text-teal-600" /> Anthem Recuperative Care
          {track && <Badge variant="outline">{TRACK_STATUSES[track.status] || track.status}</Badge>}
        </CardTitle>
        <Button size="sm" variant="outline" onClick={() => setHomesOpen(true)}>
          <Building2 className="w-4 h-4 mr-1" /> Outside homes
        </Button>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        <p className="text-xs text-muted-foreground">
          Contract held by Sacramento Senior Care directly with Anthem (not MasterCare). Billing to Anthem is not built in the CRM yet.
        </p>

        <DetailsSection d={d} track={track} busy={busy} onSave={(p) => run.mutate(() => saveTrack(leadId, p))} />

        {track && (
          <>
            <DueSection due={track ? d.due || [] : []} today={today} />
            <CapSection track={track} />
            <AuthSection auths={d.authorizations || []} busy={busy}
              onSave={(p) => run.mutate(() => saveAuthorization(leadId, p))} />
            <RecordSection track={track} today={today} busy={busy}
              onRecord={(kind, on, notes) => run.mutate(() => recordDuty(leadId, kind, on || null, notes || null))}
              onDischarge={(date, kind, notes) => run.mutate(() => recordDischarge(leadId, date, kind, notes || null))} />
            <EventsSection events={d.events || []} />
          </>
        )}
      </CardContent>
      <RecupHomesDialog open={homesOpen} onOpenChange={(o) => { setHomesOpen(o); if (!o) qc.invalidateQueries({ queryKey: key }); }} />
    </Card>
  );
}

function DetailsSection({ d, track, busy, onSave }) {
  const [f, setF] = useState({});
  useEffect(() => {
    setF({
      home_kind: track?.home_kind || "",
      facility_id: track?.facility_id || "",
      recup_home_id: track?.recup_home_id || "",
      intake_date: track?.intake_date || "",
      admission_date: track?.admission_date || "",
      prior_cap_days: track?.prior_cap_days ?? "",
    });
  }, [track?.id, track?.updated_at]);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const homeMissing = (f.home_kind === "our_home" && !f.facility_id) || (f.home_kind === "outside_home" && !f.recup_home_id);

  const save = () => {
    const p = {
      home_kind: f.home_kind || null,
      facility_id: f.home_kind === "our_home" ? f.facility_id : null,
      recup_home_id: f.home_kind === "outside_home" ? f.recup_home_id : null,
      intake_date: f.intake_date || null,
      admission_date: f.admission_date || null,
    };
    if (String(f.prior_cap_days) !== String(track?.prior_cap_days ?? "")) p.prior_cap_days = f.prior_cap_days === "" ? 0 : Number(f.prior_cap_days);
    onSave(p);
  };

  return (
    <section className="space-y-3">
      <h4 className="font-medium">Where and when</h4>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <Label className="text-xs">Home</Label>
          <select className={selectClass} value={f.home_kind || ""} onChange={set("home_kind")}>
            <option value="">Not chosen yet</option>
            {Object.entries(HOME_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        {f.home_kind === "our_home" && (
          <div>
            <Label className="text-xs">Which of our homes</Label>
            <select className={selectClass} value={f.facility_id || ""} onChange={set("facility_id")}>
              <option value="">Choose…</option>
              {(d.homes || []).map((h) => <option key={h.id} value={h.id}>{h.home_number ? `#${h.home_number} ` : ""}{h.name}</option>)}
            </select>
          </div>
        )}
        {f.home_kind === "outside_home" && (
          <div>
            <Label className="text-xs">Which outside home</Label>
            <select className={selectClass} value={f.recup_home_id || ""} onChange={set("recup_home_id")}>
              <option value="">Choose…</option>
              {(d.outside_homes || []).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </select>
            {!(d.outside_homes || []).length && <p className="text-xs text-muted-foreground mt-1">No outside homes yet. Add one under Outside homes.</p>}
          </div>
        )}
        <div>
          <Label className="text-xs">Intake assessment date</Label>
          <Input type="date" value={f.intake_date || ""} onChange={set("intake_date")} />
        </div>
        <div>
          <Label className="text-xs">Move-in (admission) date</Label>
          <Input type="date" value={f.admission_date || ""} onChange={set("admission_date")} />
        </div>
        <div>
          <Label className="text-xs">Recuperative days already used in the last 12 months (from Anthem / TMV)</Label>
          <Input type="number" min="0" max={CAP_LIMIT_DAYS} value={f.prior_cap_days} onChange={set("prior_cap_days")} />
        </div>
      </div>
      {f.home_kind === "our_home" && (
        <p className="text-xs text-muted-foreground">Our home: convert the lead to a resident and run the activation wizard as usual once the member moves in.</p>
      )}
      {f.home_kind === "outside_home" && (
        <p className="text-xs text-muted-foreground">Outside home: the member is not a resident and does not count toward occupancy. This record ends at discharge.</p>
      )}
      <Button size="sm" disabled={busy || homeMissing} onClick={save}>
        {busy && <Loader2 className="w-4 h-4 mr-1 animate-spin" />}{track ? "Save" : "Start Recuperative Care track"}
      </Button>
    </section>
  );
}

function DueSection({ due, today }) {
  return (
    <section className="space-y-2">
      <h4 className="font-medium">Due to Anthem</h4>
      {!due.length && <p className="text-xs text-muted-foreground">Nothing due right now.</p>}
      {due.map((x) => {
        const tone = dueTone(x.due_date, today);
        return (
          <div key={`${x.kind}-${x.due_date}`} className={`border rounded-md px-3 py-2 flex items-center justify-between ${TONE[tone]}`}>
            <span>{DUE_KINDS[x.kind] || x.label}</span>
            <span className="text-xs font-medium">{tone === "overdue" ? "Overdue, was due " : "Due "}{fmt(x.due_date)}</span>
          </div>
        );
      })}
    </section>
  );
}

function CapSection({ track }) {
  const used = track.cap_used ?? 0;
  const tone = capTone(used);
  return (
    <section className={`rounded-md border px-3 py-2 ${tone === "over" ? "bg-red-50 border-red-200 text-red-800" : tone === "near" ? "bg-amber-50 border-amber-200 text-amber-800" : "bg-slate-50"}`}>
      <div className="flex items-center gap-2">
        {tone !== "ok" && <AlertTriangle className="w-4 h-4" />}
        <span>Global cap: <b>{used}</b> of {CAP_LIMIT_DAYS} days used in the 12 months ending at the latest authorization.</span>
      </div>
      {tone === "over" && <p className="text-xs mt-1">Over the cap. Email Anthem ("Urgent - Room and Board Global Cap Inquiry") before going on.</p>}
    </section>
  );
}

const blankAuth = { kind: "initial", auth_number: "", submitted_on: "", status: "pending", start_date: "", end_date: "", notes: "" };

function AuthSection({ auths, busy, onSave }) {
  const [f, setF] = useState(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const err = f ? authFormError(f) : null;
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Authorizations (Care Central)</h4>
        {!f && <Button size="sm" variant="outline" onClick={() => setF({ ...blankAuth, kind: auths.length ? "reauth" : "initial" })}>Add</Button>}
      </div>
      {!auths.length && !f && <p className="text-xs text-muted-foreground">None yet.</p>}
      {auths.map((a) => (
        <div key={a.id} className="border rounded-md px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <Badge variant="outline">{AUTH_KINDS[a.kind]}</Badge>
          <span>{fmt(a.start_date)} to {fmt(a.end_date)} ({authSpanDays(a.start_date, a.end_date)} days)</span>
          <Badge className={a.status === "approved" ? "bg-green-100 text-green-800" : a.status === "denied" ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-700"}>{AUTH_STATUSES[a.status]}</Badge>
          {a.auth_number && <span className="text-xs text-muted-foreground">#{a.auth_number}</span>}
          <Button size="sm" variant="ghost" className="ml-auto h-7" onClick={() => setF({ ...blankAuth, ...a, submitted_on: a.submitted_on || "", auth_number: a.auth_number || "", notes: a.notes || "" })}>Edit</Button>
        </div>
      ))}
      {f && (
        <div className="border rounded-md p-3 space-y-2 bg-slate-50">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <div><Label className="text-xs">Kind</Label>
              <select className={selectClass} value={f.kind} onChange={set("kind")}>{Object.entries(AUTH_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div><Label className="text-xs">Status</Label>
              <select className={selectClass} value={f.status} onChange={set("status")}>{Object.entries(AUTH_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div><Label className="text-xs">Authorization #</Label><Input value={f.auth_number} onChange={set("auth_number")} /></div>
            <div><Label className="text-xs">Submitted on</Label><Input type="date" value={f.submitted_on} onChange={set("submitted_on")} /></div>
            <div><Label className="text-xs">Start</Label><Input type="date" value={f.start_date} onChange={set("start_date")} /></div>
            <div><Label className="text-xs">End</Label><Input type="date" value={f.end_date} onChange={set("end_date")} /></div>
          </div>
          <Textarea rows={2} placeholder="Notes (optional)" value={f.notes} onChange={set("notes")} />
          {err && <p className="text-xs text-red-700">{err}</p>}
          {f.kind === "reauth" && <p className="text-xs text-muted-foreground">File the reauthorization as a new referral with Anthem's Reauthorization Form, no earlier than 30 days before the current authorization ends.</p>}
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || !!err} onClick={() => { onSave(f); setF(null); }}>Save</Button>
            <Button size="sm" variant="ghost" onClick={() => setF(null)}>Cancel</Button>
          </div>
        </div>
      )}
    </section>
  );
}

function RecordSection({ track, today, busy, onRecord, onDischarge }) {
  const [on, setOn] = useState("");
  const [note, setNote] = useState("");
  const [exit, setExit] = useState({ date: "", kind: "planned", notes: "" });
  const discharged = !!track.discharge_date;
  const btn = (kind, label, show = true, done = false) => show && (
    <Button key={kind} size="sm" variant={done ? "ghost" : "outline"} disabled={busy} onClick={() => onRecord(kind, on, null)}>
      {done && <Check className="w-4 h-4 mr-1 text-green-600" />}{label}
    </Button>
  );
  return (
    <section className="space-y-3">
      <h4 className="font-medium">Record what was sent</h4>
      <div className="flex flex-wrap items-end gap-2">
        <div><Label className="text-xs">Date sent (blank = today)</Label><Input type="date" max={today || undefined} value={on} onChange={(e) => setOn(e.target.value)} className="w-40" /></div>
        {btn("htns_referral", track.htns_referral_on ? `HTNS referral sent ${fmt(track.htns_referral_on)}` : "HTNS referral sent", !!track.intake_date, !!track.htns_referral_on)}
        {btn("progress_update", "Progress update sent", !!track.admission_date && !discharged)}
        {btn("unplanned_notice", track.unplanned_notice_at ? "Unplanned exit notice sent" : "Unplanned exit notice sent", discharged && track.discharge_kind === "unplanned", !!track.unplanned_notice_at)}
        {btn("discharge_summary", "Discharge summary sent", discharged, !!track.discharge_summary_at)}
      </div>
      <div className="flex gap-2">
        <Input placeholder="Add a note" value={note} onChange={(e) => setNote(e.target.value)} />
        <Button size="sm" variant="outline" disabled={busy || !note.trim()} onClick={() => { onRecord("note", null, note); setNote(""); }}>Add note</Button>
      </div>
      {!discharged && (
        <div className="border rounded-md p-3 space-y-2">
          <p className="font-medium text-sm">Record the exit</p>
          <div className="flex flex-wrap gap-2 items-end">
            <div><Label className="text-xs">Exit date</Label><Input type="date" max={today || undefined} value={exit.date} onChange={(e) => setExit({ ...exit, date: e.target.value })} className="w-40" /></div>
            <div><Label className="text-xs">Kind</Label>
              <select className={selectClass} value={exit.kind} onChange={(e) => setExit({ ...exit, kind: e.target.value })}>
                {Object.entries(DISCHARGE_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></div>
            <Button size="sm" variant="outline" disabled={busy || !exit.date} onClick={() => onDischarge(exit.date, exit.kind, exit.notes)}>Record exit</Button>
          </div>
          <p className="text-xs text-muted-foreground">Then send the discharge summary by secure email within 1 business day{exit.kind === "unplanned" ? ", and the unplanned exit notice within 24 hours" : ""}.</p>
        </div>
      )}
      {discharged && <p className="text-xs text-muted-foreground">Exited {fmt(track.discharge_date)} ({DISCHARGE_KINDS[track.discharge_kind]}).</p>}
    </section>
  );
}

function EventsSection({ events }) {
  if (!events.length) return null;
  return (
    <section className="space-y-1">
      <h4 className="font-medium">History</h4>
      <ul className="text-xs space-y-1 max-h-48 overflow-y-auto">
        {events.map((e) => (
          <li key={e.id} className="flex gap-2">
            <span className="text-muted-foreground w-24 shrink-0">{fmt(e.event_on || e.created_at)}</span>
            <span>{EVENT_LABELS[e.event_type] || e.event_type}{e.notes ? `: ${e.notes}` : ""}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
