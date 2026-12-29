import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { todayLA } from "@/lib/dateLA";

// Training pair = the existing overseer cover (docs/OVERSEER_COVER.md) with training wording.
// The trainee covers the trainer's homes, so both see the same homes, residents, schedule and Today list.
// Executives only: the two RPCs refuse anyone else (42501), this card just hides itself.
const TRAINEE_ROLES = new Set(["home_overseer", "compliance_manager", "home_director", "executive_director", "app_manager"]);
const nameOf = (u) => [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.full_name || u?.email || "Unknown";

export default function OverseerTrainingCard({ users, assignments }) {
  const qc = useQueryClient();
  const roleOf = (u) => assignments.find((a) => a.user_email?.toLowerCase() === u.email?.toLowerCase())?.assigned_role;
  const active = users.filter((u) => u.is_active);
  const trainers = active.filter((u) => roleOf(u) === "home_overseer");
  const trainees = active.filter((u) => TRAINEE_ROLES.has(roleOf(u)));
  const byId = (id) => users.find((u) => u.id === id);

  const today = todayLA();
  const [trainer, setTrainer] = useState("");
  const [trainee, setTrainee] = useState("");
  const [starts, setStarts] = useState(today);
  const [ends, setEnds] = useState("");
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

  const call = async (dry) => {
    setBusy(true); setMsg("");
    const { data, error } = await supabase.rpc("overseer_cover_set", {
      p_covered: trainer, p_covering: trainee, p_starts_on: starts, p_ends_on: ends, p_note: "Training pair", p_dry_run: dry,
    });
    setBusy(false);
    if (error) { setMsg(error.message); return; }
    if (!data?.ok) { setMsg(data?.error || "Could not set up the training pair."); setPreview(null); return; }
    if (dry) { setPreview(data); return; }
    setPreview(null); setMsg("Training pair is on."); qc.invalidateQueries({ queryKey: ["overseer-cover-windows"] });
  };

  const endWindow = async (id) => {
    setBusy(true);
    const { data, error } = await supabase.rpc("overseer_cover_end", { p_cover_id: id, p_dry_run: false });
    setBusy(false);
    setMsg(error ? error.message : data?.ok ? "Training pair ended." : data?.error || "Could not end it.");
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
          The trainee gets the same homes, residents, schedule and Today list as the trainer, and nothing is duplicated: reminders and weekly
          duties stay with the trainer. The trainee can do the same things the trainer can in those homes (including medication entries),
          but cannot open a walkthrough, MAR check or scorecard the trainer already started. The trainee needs an active login with an
          overseer, Team Lead, Home Director or executive role. At most 30 days; end it early below.
        </p>
        <div className="flex flex-wrap gap-2 items-center">
          <span>Trainer</span>{pick(trainer, setTrainer, trainers, "Pick trainer")}
          <span>Trainee</span>{pick(trainee, setTrainee, trainees, "Pick trainee")}
          <Input type="date" className="w-40" value={starts} min={today} onChange={(e) => { setStarts(e.target.value); setPreview(null); }} />
          <Input type="date" className="w-40" value={ends} min={starts} onChange={(e) => { setEnds(e.target.value); setPreview(null); }} />
          <Button disabled={busy || !trainer || !trainee || !ends} onClick={() => call(true)}>Preview</Button>
          {preview && <Button disabled={busy} onClick={() => call(false)}>Turn on</Button>}
        </div>
        {preview && (
          <p>Homes shared: {(preview.homes || []).map((h) => `#${h.home_number}`).join(", ")}. {preview.covering_role === "home_overseer" ? "Trainee sees homes and residents." : "This role gets the trainer's tasks only, not the homes."}</p>
        )}
        {msg && <p className="font-medium">{msg}</p>}
        {windows.length > 0 && (
          <ul className="space-y-1">
            {windows.map((w) => (
              <li key={w.id} className="flex items-center gap-2">
                {nameOf(byId(w.covering_user_id))} is training with {nameOf(byId(w.covered_user_id))}, {w.starts_on} to {w.ends_on}
                <Button size="sm" variant="outline" disabled={busy} onClick={() => endWindow(w.id)}>End now</Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
