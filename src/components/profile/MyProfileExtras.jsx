// My Profile part 2, the person's own cards: start date, days off left, report unavailability, my trainings.
// Every call is a SECURITY DEFINER function (migration 20261231162000) that reads the real signed-in login.
import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, CalendarOff, GraduationCap, CalendarDays, Clock } from "lucide-react";
import { fetchMyProfileExtras, proposeStartDate, reportUnavailable, cancelUnavailable } from "@/lib/myProfileApi";
import { describeProfileError, UNAVAILABLE_REASONS, makeUpSentence, dateRangeLabel } from "@/lib/myProfile";
import { todayLA } from "@/lib/dateLA";

const KEY = ["my-profile-extras"];

export default function MyProfileExtras({ disabled }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: KEY, queryFn: fetchMyProfileExtras });
  const [start, setStart] = useState("");
  const [out, setOut] = useState({ from: "", to: "", reason: "vacation", note: "" });
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(null);

  const run = async (what, fn, okText) => {
    setBusy(what);
    setMessage(null);
    try {
      const r = await fn();
      if (r?.ok) {
        setMessage({ type: "ok", text: okText(r) });
        qc.invalidateQueries({ queryKey: KEY });
        return true;
      }
      setMessage({ type: "error", text: describeProfileError(r?.error) });
    } catch {
      setMessage({ type: "error", text: describeProfileError() });
    } finally {
      setBusy(null);
    }
    return false;
  };

  if (isLoading) return null;
  if (error || !data?.linked) return null;

  const sd = data.start_date || {};
  const off = data.days_off;
  const un = data.unavailability || { route: "none", upcoming: [] };
  const today = todayLA();

  return (
    <>
      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><CalendarDays className="w-4 h-4" /> Start date</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {sd.confirmed_on && <p>Start date on file: <strong>{dateRangeLabel(sd.confirmed_on)}, {sd.confirmed_on.slice(0, 4)}</strong></p>}
          {sd.waiting && <p className="text-muted-foreground">You entered {dateRangeLabel(sd.proposed_on)}, {sd.proposed_on.slice(0, 4)}. It is waiting for the office to confirm it.</p>}
          {!sd.confirmed_on && !sd.waiting && <p className="text-muted-foreground">No start date on file yet. Enter the day you started; the office confirms it.</p>}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div><Label htmlFor="mp-start">{sd.confirmed_on ? "Ask to change it" : "My start date"}</Label>
              <Input id="mp-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} disabled={disabled} /></div>
            <Button variant="outline" disabled={disabled || !start || busy === "start"}
              onClick={() => run("start", () => proposeStartDate(start), () => { setStart(""); return "Sent to the office to confirm."; })}>
              {busy === "start" && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Send to the office
            </Button>
          </div>
        </CardContent>
      </Card>

      {off && (
        <Card>
          <CardHeader><CardTitle className="text-base flex items-center gap-2"><Clock className="w-4 h-4" /> Days off left ({off.year})</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p><strong>{off.left}</strong> of {off.per_year} agreed days left. Used so far this year: {off.used} work day{Number(off.used) === 1 ? "" : "s"}.{Number(off.planned) > 0 ? ` Planned later this year: ${off.planned}.` : ""}</p>
            {Number(off.over) > 0 && <p className="text-amber-800">{off.over} day{Number(off.over) === 1 ? "" : "s"} over the agreed number.</p>}
            <p className="text-muted-foreground">{makeUpSentence(off.make_up_deadline)} Weekends and company holidays are not counted.</p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><CalendarOff className="w-4 h-4" /> Report unavailability</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {un.route === "none" ? (
            <p className="text-muted-foreground">{describeProfileError("no_unavailability_route")}</p>
          ) : (
            <>
              <p className="text-muted-foreground">
                {un.route === "calendar"
                  ? "The days show as \"Out\" on the calendar and the scheduler is told. Only you and leadership see the reason and note."
                  : "This goes to the office the same way as your unavailability link, without a reason. It is not confirmed until the office answers."}
              </p>
              <div className={un.route === "calendar" ? "grid gap-3 sm:grid-cols-3" : "grid gap-3 sm:grid-cols-2"}>
                <div><Label htmlFor="mp-out-from">First day</Label><Input id="mp-out-from" type="date" value={out.from} min={today}
                  onChange={(e) => setOut((o) => ({ ...o, from: e.target.value, to: o.to && o.to >= e.target.value ? o.to : e.target.value }))} disabled={disabled} /></div>
                <div><Label htmlFor="mp-out-to">Last day</Label><Input id="mp-out-to" type="date" value={out.to} min={out.from || today}
                  onChange={(e) => setOut((o) => ({ ...o, to: e.target.value }))} disabled={disabled} /></div>
                {un.route === "calendar" && <div><Label htmlFor="mp-out-reason">Reason</Label>
                  <select id="mp-out-reason" className="w-full h-9 rounded-md border px-2 bg-background" value={out.reason}
                    onChange={(e) => setOut((o) => ({ ...o, reason: e.target.value }))} disabled={disabled}>
                    {UNAVAILABLE_REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                  </select></div>}
              </div>
              {un.route === "calendar" && <div><Label htmlFor="mp-out-note">Note (optional)</Label><Input id="mp-out-note" value={out.note} maxLength={500}
                onChange={(e) => setOut((o) => ({ ...o, note: e.target.value }))} disabled={disabled} /></div>}
              <Button disabled={disabled || !out.from || !out.to || busy === "out"}
                onClick={() => run("out", () => reportUnavailable(out), () => { setOut({ from: "", to: "", reason: "vacation", note: "" }); return "Sent."; })}>
                {busy === "out" && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Report unavailability
              </Button>
              {un.upcoming?.length > 0 && (
                <div className="divide-y border rounded-md">
                  {un.upcoming.map((u) => (
                    <div key={u.id} className="p-2 flex items-center justify-between gap-2">
                      <span>{dateRangeLabel(u.starts_on, u.ends_on)}{u.status === "approved" ? " · acknowledged" : u.status === "denied" ? " · the office flagged a conflict" : u.status === "requested" ? " · waiting for the office" : ""}</span>
                      {(un.route === "calendar" || u.status === "requested") && (
                        <Button size="sm" variant="ghost" disabled={disabled || busy === u.id}
                          onClick={() => run(u.id, () => cancelUnavailable(u.id), () => "Taken back.")}>Take back</Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {Array.isArray(data.trainings) && (
        <Card>
          <CardHeader><CardTitle className="text-base flex items-center gap-2"><GraduationCap className="w-4 h-4" /> My trainings</CardTitle></CardHeader>
          <CardContent className="text-sm">
            {data.trainings.length === 0 ? <p className="text-muted-foreground">No trainings recorded yet.</p> : (
              <div className="divide-y">
                {data.trainings.map((t, i) => (
                  <div key={i} className="py-1.5 flex justify-between gap-2">
                    <span>{t.title}</span>
                    <span className="text-muted-foreground">{dateRangeLabel(t.date)}, {String(t.date).slice(0, 4)}{t.hours ? ` · ${t.hours} h` : ""}</span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {message && <p className={message.type === "ok" ? "text-sm text-green-700" : "text-sm text-red-700"}>{message.text}</p>}
    </>
  );
}
