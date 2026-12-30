import React, { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  listTrainings, trainingRoster, launchTraining, markInPerson, myTrainings, completeMyTraining, notifyTraining,
} from "@/lib/trainingAssignmentsApi";
import { trainingDueLabel, parseDocLinks } from "@/lib/trainingAssignments";

function MyTrainingRow({ t, onDone }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const finished = !!t.completed_at;
  async function sign() {
    setBusy(true); setErr("");
    const r = await completeMyTraining(t.person_id, name);
    setBusy(false);
    if (r.ok) onDone(); else setErr(r.error);
  }
  return (
    <Card className="p-4 space-y-2">
      <div className="font-medium">{t.topic}</div>
      <div className="text-sm text-slate-500">{trainingDueLabel(t.complete_due)}</div>
      {t.instructions && <div className="text-sm whitespace-pre-wrap">{t.instructions}</div>}
      {t.delivery === "video" && t.video_url && (
        <a className="text-teal-700 underline text-sm" href={t.video_url} target="_blank" rel="noreferrer">Watch the training video</a>
      )}
      {t.delivery === "documents" && (t.doc_urls || []).map((u, i) => (
        <div key={u}><a className="text-teal-700 underline text-sm" href={u} target="_blank" rel="noreferrer">Open document {i + 1}</a></div>
      ))}
      {t.delivery === "in_person" && <div className="text-sm">Held in person{t.session_date ? ` on ${t.session_date}` : ""}.</div>}
      {finished ? (
        <div className="text-sm text-emerald-700">Signed off.</div>
      ) : (
        <div className="flex gap-2 items-center">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Type your full name to sign" />
          <Button onClick={sign} disabled={busy || name.trim().length < 3}>Sign and finish</Button>
        </div>
      )}
      {err && <div className="text-sm text-red-600">{err}</div>}
    </Card>
  );
}

function LaunchCard({ t, onChanged }) {
  const [open, setOpen] = useState(false);
  const [roster, setRoster] = useState([]);
  const [picked, setPicked] = useState({});
  const [delivery, setDelivery] = useState("video");
  const [videoUrl, setVideoUrl] = useState("");
  const [docText, setDocText] = useState("");
  const [sessionDate, setSessionDate] = useState("");
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  async function expand() {
    setOpen(true);
    const r = await trainingRoster(t.id);
    if (r.ok) {
      setRoster(r.data || []);
      setPicked(Object.fromEntries((r.data || []).map((p) => [p.staff_id, true])));
    } else setMsg(r.error);
  }
  async function launch() {
    setBusy(true); setMsg("");
    const staff = Object.keys(picked).filter((k) => picked[k]);
    const r = await launchTraining(t.id, { delivery, videoUrl, docUrls: parseDocLinks(docText), instructions, sessionDate, staff });
    if (!r.ok) { setBusy(false); setMsg(r.error); return; }
    let note = `Launched to ${r.data.people} people.`;
    if (r.data.to_email > 0) {
      const n = await notifyTraining(t.id);
      note += n.ok ? ` Emailed ${n.data?.sent ?? 0} with no CRM login${n.data?.failed ? ` (${n.data.failed} could not be emailed)` : ""}.` : ` The emails did not send: ${n.error}`;
    }
    setBusy(false); setMsg(note); onChanged();
  }

  if (t.status === "launched" || t.status === "closed") {
    return (
      <Card className="p-4 space-y-2">
        <div className="font-medium">{t.topic} <span className="text-sm text-slate-500">({t.home})</span></div>
        <div className="text-sm text-slate-500">{trainingDueLabel(t.complete_due)}</div>
        <ul className="text-sm space-y-1">
          {(t.people || []).map((p) => (
            <li key={p.id} className="flex items-center gap-2">
              <span>{p.name}</span>
              <span className="text-slate-500">
                {p.completed_at ? "signed off" : p.has_login ? "in the CRM" : p.emailed ? "emailed" : "no email on file: collect a signed copy by hand"}
              </span>
              {!p.completed_at && t.delivery === "in_person" && (
                <Button size="sm" variant="outline" onClick={async () => { await markInPerson(p.id); onChanged(); }}>Mark attended</Button>
              )}
            </li>
          ))}
        </ul>
        {msg && <div className="text-sm text-emerald-700">{msg}</div>}
      </Card>
    );
  }
  return (
    <Card className="p-4 space-y-2">
      <div className="font-medium">{t.topic} <span className="text-sm text-slate-500">({t.home})</span></div>
      <div className="text-sm text-slate-500">
        {t.kind === "awol_hold" ? "From a resident AWOL hold" : "From a citation"}. Launch by {t.launch_due}.
      </div>
      {!open ? (
        <Button onClick={expand}>Set up and launch</Button>
      ) : (
        <div className="space-y-3">
          <div className="flex gap-3 text-sm">
            {[["video", "Video link"], ["documents", "Documents"], ["in_person", "In person"]].map(([v, l]) => (
              <label key={v} className="flex items-center gap-1">
                <input type="radio" checked={delivery === v} onChange={() => setDelivery(v)} /> {l}
              </label>
            ))}
          </div>
          {delivery === "video" && <Input value={videoUrl} onChange={(e) => setVideoUrl(e.target.value)} placeholder="https:// video link" />}
          {delivery === "documents" && (
            <textarea className="w-full border rounded p-2 text-sm" rows={3} value={docText} onChange={(e) => setDocText(e.target.value)}
              placeholder="One https:// document link per line" />
          )}
          {delivery === "in_person" && <Input type="date" value={sessionDate} onChange={(e) => setSessionDate(e.target.value)} />}
          <textarea className="w-full border rounded p-2 text-sm" rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)}
            placeholder="Notes for the team (optional)" />
          <div className="text-sm font-medium">Who takes it</div>
          {roster.length === 0 && <div className="text-sm text-slate-500">No staff found on this home's roster for that window.</div>}
          <ul className="text-sm space-y-1">
            {roster.map((p) => (
              <li key={p.staff_id}>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={!!picked[p.staff_id]} onChange={(e) => setPicked({ ...picked, [p.staff_id]: e.target.checked })} />
                  {p.name} <span className="text-slate-500">{p.has_login ? "CRM login" : p.has_email ? "will get an email" : "no email on file"}</span>
                </label>
              </li>
            ))}
          </ul>
          <Button onClick={launch} disabled={busy}>Launch training</Button>
        </div>
      )}
      {msg && <div className="text-sm text-red-600">{msg}</div>}
    </Card>
  );
}

export default function Trainings() {
  const [mine, setMine] = useState([]);
  const [managed, setManaged] = useState([]);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([myTrainings(), listTrainings()]);
    if (a.ok) setMine(a.data || []);
    if (b.ok) setManaged(b.data || []);
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  if (loading) return <div className="p-6">Loading...</div>;
  return (
    <div className="p-4 md:p-6 max-w-3xl mx-auto space-y-6">
      <h1 className="text-2xl font-semibold">Trainings</h1>
      {managed.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-medium">To launch and follow</h2>
          {managed.map((t) => <LaunchCard key={t.id} t={t} onChanged={load} />)}
        </section>
      )}
      <section className="space-y-3">
        <h2 className="font-medium">My trainings</h2>
        {mine.length === 0 && <div className="text-sm text-slate-500">Nothing assigned to you.</div>}
        {mine.map((t) => <MyTrainingRow key={t.person_id} t={t} onDone={load} />)}
      </section>
    </div>
  );
}
