// Office card on My Profile: confirm start dates people entered, set each person's agreed days off a
// year, and (executives only) pick the make-up rule. The database (migration 20261231162000) checks
// the administrator and refuses changes to their own record.
import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ClipboardCheck } from "lucide-react";
import { fetchOfficeList, confirmStartDate, setDaysOff, setMakeUpDeadline } from "@/lib/myProfileApi";
import { describeProfileError, MAKE_UP_DEADLINES, dateRangeLabel } from "@/lib/myProfile";

const KEY = ["my-profile-office"];

export default function OfficeProfileAdmin({ disabled }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: KEY, queryFn: fetchOfficeList });
  const [days, setDays] = useState({});
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(null);

  const run = async (key, fn) => {
    setBusy(key);
    setMessage(null);
    try {
      const r = await fn();
      if (r?.ok) qc.invalidateQueries({ queryKey: KEY });
      else setMessage(describeProfileError(r?.error));
    } catch {
      setMessage(describeProfileError());
    } finally {
      setBusy(null);
    }
  };

  if (isLoading) return null;
  if (error) return <p className="text-sm text-red-700">The office list could not be loaded.</p>;
  const people = data?.people || [];

  return (
    <Card>
      <CardHeader><CardTitle className="text-base flex items-center gap-2"><ClipboardCheck className="w-4 h-4" /> Start dates and days off (office)</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Confirm a start date a person entered, and set the number of days off a year you agreed with them. Leave days off
          empty for people with no agreed number; they will not see that card. You cannot change your own record here.
        </p>
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
          <span>Extra days are made up:</span>
          <select className="h-9 rounded-md border px-2 bg-background" value={data?.make_up_deadline || ""}
            disabled={disabled || !data?.may_set_rule || busy === "rule"}
            onChange={(e) => run("rule", () => setMakeUpDeadline(e.target.value || null))}>
            <option value="">Not decided yet</option>
            {Object.entries(MAKE_UP_DEADLINES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          {!data?.may_set_rule && <span className="text-muted-foreground">(an executive picks this)</span>}
        </div>
        {message && <p className="text-red-700">{message}</p>}
        <div className="divide-y">
          {people.map((p) => {
            const d = days[p.vendor_id] ?? (p.days_per_year ?? "");
            return (
              <div key={p.vendor_id} className="py-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="font-medium">{p.name}</div>
                  <div className="text-muted-foreground">
                    Start date: {p.start_confirmed_on ? `${dateRangeLabel(p.start_confirmed_on)}, ${p.start_confirmed_on.slice(0, 4)}` : "none"}
                    {p.start_waiting && p.start_proposed_on && ` · entered ${dateRangeLabel(p.start_proposed_on)}, ${p.start_proposed_on.slice(0, 4)}`}
                  </div>
                </div>
                {!p.is_me && (
                  <div className="flex items-center gap-2">
                    {p.start_waiting && (
                      <Button size="sm" variant="outline" disabled={disabled || busy === p.vendor_id + "s"}
                        onClick={() => run(p.vendor_id + "s", () => confirmStartDate(p.vendor_id))}>Confirm start date</Button>
                    )}
                    <Input className="w-20" inputMode="decimal" placeholder="days" value={d} disabled={disabled}
                      onChange={(e) => setDays((x) => ({ ...x, [p.vendor_id]: e.target.value }))} />
                    <Button size="sm" variant="outline" disabled={disabled || busy === p.vendor_id + "d"}
                      onClick={() => run(p.vendor_id + "d", () => setDaysOff(p.vendor_id, String(d).trim() === "" ? null : Number(d)))}>Save days</Button>
                  </div>
                )}
              </div>
            );
          })}
          {people.length === 0 && <p className="text-muted-foreground py-2">No linked logins yet.</p>}
        </div>
      </CardContent>
    </Card>
  );
}
