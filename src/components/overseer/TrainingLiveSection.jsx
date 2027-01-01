// "Training" on the Today tab: while an executive has turned on a training pair, the trainer can open the trainee's in-progress
// walkthrough as a READ-ONLY live view. It only reads (walkthrough_training_view); it never starts, saves, stamps or submits anything.
// Answers autosave to the database while the trainee works, so one small read every 15 seconds is enough. Polling runs only while the
// view is open AND the browser tab is visible. Draws nothing when there is no active training pair or any call fails.
// A pair that SHARES WORK (overseer_cover.shared_work) also lets the other half watch back, and lists unfinished forms either can finish.
import React, { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { signedPhotoUrl } from "@/lib/overseerLeadershipWalkthroughApi";
import { todayLA } from "@/lib/dateLA";
import PairFormsList from "./PairFormsList";

export const TRAINING_POLL_MS = 15000;
const STATUS_LABEL = { met: "Met", needs_attention: "Needs attention", not_met: "Not met", na: "N/A" };

function Photo({ path }) {
  const [url, setUrl] = useState(null);
  useEffect(() => { let on = true; signedPhotoUrl(path).then((r) => { if (on && r.ok) setUrl(r.url); }); return () => { on = false; }; }, [path]);
  return url ? <img src={url} alt="" className="h-16 w-16 rounded object-cover" /> : <span className="h-16 w-16 rounded bg-muted inline-block" />;
}

function LiveView({ ownerId, name }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [homes, setHomes] = useState({});
  const load = useCallback(async () => {
    const { data: d, error } = await supabase.rpc("walkthrough_training_view", { p_owner: ownerId });
    if (error || !d?.ok) { setErr("Could not load the walkthrough right now."); return; }
    setErr(""); setData(d);
  }, [ownerId]);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, TRAINING_POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    supabase.from("facility").select("id,name,home_number").then(({ data: f }) => {
      setHomes(Object.fromEntries((f || []).map((x) => [x.id, `${x.home_number ? `#${x.home_number} ` : ""}${x.name}`])));
    });
  }, []);
  if (err) return <p className="text-sm text-muted-foreground">{err}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Loading...</p>;
  if (!data.walkthroughs.length) return <p className="text-sm text-muted-foreground">{name} has not started a walkthrough this week.</p>;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">View only. Refreshes about every 15 seconds. Last checked {new Date(data.as_of).toLocaleTimeString()}.</p>
      {data.walkthroughs.map((x) => (
        <div key={x.walkthrough.id} className="rounded-lg border p-3 space-y-2" data-testid="training-walkthrough">
          <div className="font-medium text-sm">
            {homes[x.walkthrough.facility_id] || "Home"} - {x.walkthrough.status === "submitted" ? "Submitted" : x.walkthrough.departure_at ? "Finishing up" : x.walkthrough.arrival_at ? "In progress" : "Not arrived yet"}
            <span className="ml-2 text-xs text-muted-foreground">{x.answers.length} answered</span>
          </div>
          {x.answers.map((a) => (
            <div key={a.id} className="text-sm border-t pt-1">
              <span className="font-medium">{a.label}</span>{a.resident_label ? ` (${a.resident_label})` : ""}: {STATUS_LABEL[a.status] || a.status}{a.urgent ? " - URGENT" : ""}
              {a.note && <div className="text-muted-foreground">{a.note}</div>}
              {a.photo_paths?.length > 0 && <div className="flex gap-1 mt-1">{a.photo_paths.map((p) => <Photo key={p} path={p} />)}</div>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export default function TrainingLiveSection({ onChanged }) {
  const [shared, setShared] = useState(null); // my user id while a shared pair is on
  const [pairs, setPairs] = useState([]);
  const [open, setOpen] = useState(null);
  useEffect(() => {
    (async () => {
      try {
        const { data: me } = await supabase.auth.getUser();
        const uid = me?.user?.id;
        if (!uid) return;
        const { data: rows, error } = await supabase.from("overseer_cover").select("*")
          .eq("training", true).is("cancelled_at", null).lte("starts_on", todayLA()).gte("ends_on", todayLA());
        if (error || !rows?.length) return;
        const mine = rows.filter((r) => r.covering_user_id === uid || (r.shared_work && r.covered_user_id === uid));
        if (mine.some((r) => r.shared_work)) setShared(uid);
        const ids = [...new Set(mine.map((r) => (r.covering_user_id === uid ? r.covered_user_id : r.covering_user_id)))];
        if (!ids.length) return;
        const { data: ps } = await supabase.from("user_profile").select("id,first_name,last_name,email").in("id", ids);
        setPairs(ids.map((id) => { const p = (ps || []).find((x) => x.id === id); return { id, name: [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.email || "Trainee" }; }));
      } catch { /* draws nothing */ }
    })();
  }, []);
  if (!pairs.length) return null;
  return (
    <section className="space-y-2" data-testid="training-live">
      <h3 className="font-semibold text-sm">Training</h3>
      {pairs.map((p) => (
        <div key={p.id} className="rounded-xl border border-border bg-card px-4 py-2 space-y-2">
          <button type="button" className="text-sm font-medium min-h-[40px]" onClick={() => setOpen(open === p.id ? null : p.id)}>
            {open === p.id ? "Hide" : "Watch"} {p.name}'s walkthrough (view only)
          </button>
          {open === p.id && <LiveView ownerId={p.id} name={p.name} />}
        </div>
      ))}
      {shared && <PairFormsList userId={shared} onChanged={onChanged} />}
    </section>
  );
}
