import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { todayLA } from "@/lib/dateLA";
import { setSharedWork } from "@/lib/overseerPairApi";

// Training pair = the existing overseer cover (docs/OVERSEER_COVER.md) with training wording.
// The trainee covers the trainer's homes, so both see the same homes, residents, schedule and Today list.
// Executives only: the two RPCs refuse anyone else (42501), this card just hides itself.
const nameOf = (u) => [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.full_name || u?.email || "Unknown";

export default function OverseerTrainingCard({ users, assignments }) {
  const qc = useQueryClient();
  const roleOf = (u) => assignments.find((a) => a.user_email?.toLowerCase() === u.email?.toLowerCase())?.assigned_role;
  const active = users.filter((u) => u.is_active);
  const trainers = active.filter((u) => roleOf(u) === "home_overseer");
  const trainees = active.filter((u) => roleOf(u) === "home_overseer");
  const byId = (id) => users.find((u) => u.id === id);

  const today = todayLA();
  const [trainer, setTrainer] = useState("");
  const [trainee, setTrainee] = useState("");
  const [starts, setStarts] = useState(today);
  const [ends, setEnds] = useState("");
  const [both, setBoth] = useState(false);
  const [preview, setPreview] = useState(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const { data: windows = [] } = useQuery({
    queryKey: ["overseer-cover-windows"],
    queryFn: async () => {
      const { data, error } = await supabase.from("overseer_cover").select("*").is("cancelled_at", null).gte("ends_on", today).order("starts_on");
      if (error) throw error;
      return data || [];
    },
  });

  const setOne = (covered, covering, dry) =>
    supabase.rpc("overseer_cover_set", { p_covered: covered, p_covering: covering, p_starts_on: starts, p_ends_on: ends, p_note: "Training pair", p_dry_run: dry });

  // Main window: the TRAINER sees the TRAINEE's homes. Optional second window: the trainee also sees the trainer's homes.
  // Each half is independent: if one is refused (for example the trainee has no homes yet), the other still goes ahead and the
  // message says exactly which half is on and which is not.
  const call = async (dry) => {
    setBusy(true); setMsg("");
    const legs = [
      { label: "Trainer sees trainee's homes", covered: trainee, covering: trainer },
      ...(both ? [{ label: "Trainee sees trainer's homes", covered: trainer, covering: trainee }] : []),
    ];
    const results = [];
    for (const l of legs) {
      const { data, error } = await setOne(l.covered, l.covering, dry);
      results.push({ ...l, ok: !error && data?.ok === true, data, why: error?.message || data?.error || "refused" });
    }
    setBusy(false);
    const okLegs = results.filter((r) => r.ok), badLegs = results.filter((r) => !r.ok);
    const badText = badLegs.map((r) => `${r.label}: NOT set (${r.why})`).join(" ");
    if (dry) {
      setPreview(okLegs.length ? results : null);
      setMsg(badText);
      return;
    }
    setPreview(null);
    setMsg([...okLegs.map((r) => `${r.label}: on.`), badText].filter(Boolean).join(" "));
    qc.invalidateQueries({ queryKey: ["overseer-cover-windows"] });
  };

  const endWindow = async (id) => {
    setBusy(true);
    const { data, error } = await supabase.rpc("overseer_cover_end", { p_cover_id: id, p_dry_run: false });
    setBusy(false);
    setMsg(error ? error.message : data?.ok ? "Training pair ended." : data?.error || "Could not end it.");
    qc.invalidateQueries({ queryKey: ["overseer-cover-windows"] });
  };

  const share = async (w) => {
    setBusy(true);
    const r = await setSharedWork(w.id, !w.shared_work);
    setBusy(false);
    setMsg(r.ok ? (w.shared_work ? "Shared work is off for this pair." : "Shared work is on for this pair.") : r.error);
    qc.invalidateQueries({ queryKey: ["overseer-cover-windows"] });
  };

  const pick = (value, set, list, placeholder) => (
    <Select value={value} onValueChange={(v) => { set(v); setPreview(null); }}>
      <SelectTrigger className="w-56"><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>{list.map((u) => <SelectItem key={u.id} value={u.id}>{nameOf(u)}</SelectItem>)}</SelectContent>
    </Select>
  );

  return (
    <Card className="mt-6">
      <CardHeader><CardTitle className="text-base">Overseer training pair</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          The trainer sees the trainee's homes, residents, schedule and Today list for the dates picked; the trainee's own tasks, reminders and weekly
          duties stay theirs, so nothing doubles. Tick the box if the trainee should also see the trainer's homes. Windows are NOT view only: the person
          covering can do what an overseer can in those homes, but cannot finish a walkthrough, MAR check or scorecard the other already started. Turn on
          "Share work" below to let both people see and finish each other's tasks and unfinished forms at the homes in that pair. Reminders and
          weekly duties still go to one person only. Trainees never see each other's homes. Both need an active overseer login. At most 120 days (30 for an ordinary vacation cover), ends by itself. To change the dates of a running pair, press End now and turn it on again.
        </p>
        <div className="flex flex-wrap gap-2 items-center">
          <span>Trainer</span>{pick(trainer, setTrainer, trainers, "Pick trainer")}
          <span>Trainee</span>{pick(trainee, setTrainee, trainees, "Pick trainee")}
          <Input type="date" className="w-40" value={starts} min={today} onChange={(e) => { setStarts(e.target.value); setPreview(null); }} />
          <Input type="date" className="w-40" value={ends} min={starts} onChange={(e) => { setEnds(e.target.value); setPreview(null); }} />
          <label className="flex items-center gap-1"><input type="checkbox" checked={both} onChange={(e) => { setBoth(e.target.checked); setPreview(null); }} />Trainee also sees trainer's homes</label>
          <Button disabled={busy || !trainer || !trainee || !ends} onClick={() => call(true)}>Preview</Button>
          {preview && <Button disabled={busy} onClick={() => call(false)}>Turn on</Button>}
        </div>
        {preview && preview.filter((r) => r.ok).map((r, i) => (
          <p key={i}>{r.label}: {(r.data.homes || []).map((h) => `#${h.home_number}`).join(", ")}.</p>
        ))}
        {msg && <p className="font-medium">{msg}</p>}
        {windows.length > 0 && (
          <ul className="space-y-1">
            {windows.map((w) => (
              <li key={w.id} className="flex items-center gap-2">
                {nameOf(byId(w.covering_user_id))} also sees {nameOf(byId(w.covered_user_id))}'s homes, {w.starts_on} to {w.ends_on}
                {w.training && "shared_work" in w && (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => share(w)}>{w.shared_work ? "Stop sharing work" : "Share work"}</Button>
                )}
                <Button size="sm" variant="outline" disabled={busy} onClick={() => endWindow(w.id)}>End now</Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
