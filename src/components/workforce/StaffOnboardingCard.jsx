import { downloadTrainingLog } from "@/lib/trainingLogPdf";
import React, { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import * as api from "@/lib/staffOnboardingApi";
import { todayLA } from "@/lib/dateLA";

const HIRING_DATES = [
  ["interviewed_on", "Interviewed"],
  ["fingerprinted_on", "Fingerprinted"],
  ["background_cleared_on", "Background check passed"],
  ["cpr_first_aid_on", "First aid / CPR"],
];
const HIRING_FLAGS = [
  ["id_copy_in_crm", "Government ID copy in the CRM"],
  ["id_copy_in_binder", "Government ID copy in the on-site binder"],
  ["ach_form_signed", "Signed ACH form"],
  ["lic501_on_file", "LIC 501 on file"],
];
const HIRING_TEXT = [
  ["home_address", "Address"],
  ["referred_by", "Referred by"],
  ["last_employer", "Last known employer"],
  ["last_employer_note", "Employer note"],
];

function Field({ label, children }) {
  return (
    <label className="block text-xs text-muted-foreground">
      {label}
      <div className="mt-1 text-sm text-foreground">{children}</div>
    </label>
  );
}

function LlcBlock({ staffId, llc, modules, reload }) {
  const [form, setForm] = useState({ module: "", hours: "", trainer: "", date: todayLA() });
  const [msg, setMsg] = useState("");
  const [session, setSession] = useState(null);
  const [health, setHealth] = useState({ h: llc.health_screen_on || "", t: llc.tb_test_on || "" });
  const kind = llc.initial_completed_on ? "renewal_20" : "initial_40";
  const mods = modules.filter((m) => m.kind === kind);
  const run = async (fn) => {
    const r = await fn();
    setMsg(r.ok ? "Saved." : r.error);
    if (r.ok) reload();
    return r;
  };
  const start = async () => {
    const r = await run(() => api.startSession({ staffId, llc: llc.llc_id, kind, module: form.module, trainer: form.trainer }));
    if (r.ok) setSession(r.data);
  };
  const stop = async () => {
    await run(() => api.stopSession(session));
    setSession(null);
  };
  return (
    <div className="rounded-md border p-3 space-y-3" data-testid={`llc-${llc.llc_id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-sm">{llc.llc_name || llc.llc_id}</span>
        <Badge variant="outline">Initial: {Number(llc.initial_hours)} of 40 hrs</Badge>
        {llc.initial_completed_on && <Badge variant="outline">Renewal: {Number(llc.renewal_hours)} of 20 hrs</Badge>}
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="Health screening date">
          <Input type="date" value={health.h} onChange={(e) => setHealth({ ...health, h: e.target.value })} />
        </Field>
        <Field label="TB test date">
          <Input type="date" value={health.t} onChange={(e) => setHealth({ ...health, t: e.target.value })} />
        </Field>
        <div className="flex items-end">
          <Button size="sm" variant="outline" onClick={() => run(() => api.recordHealth(staffId, llc.llc_id, health.h, health.t))}>
            Save health / TB
          </Button>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-4">
        <Field label="Module">
          <select className="w-full border rounded h-9 px-2 text-sm bg-background" value={form.module}
            onChange={(e) => setForm({ ...form, module: e.target.value })}>
            <option value="">Choose…</option>
            {mods.map((m) => <option key={m.module_key} value={m.module_key}>{m.title}</option>)}
          </select>
        </Field>
        <Field label="Trainer (certified administrator)">
          <Input value={form.trainer} onChange={(e) => setForm({ ...form, trainer: e.target.value })} />
        </Field>
        <Field label="Date"><Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
        <Field label="Hours"><Input type="number" step="0.25" value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} /></Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!form.module || !form.trainer || !form.hours}
          onClick={() => run(() => api.addTraining({ staffId, llc: llc.llc_id, kind, module: form.module, date: form.date, hours: form.hours, trainer: form.trainer }))}>
          Add hours
        </Button>
        {session ? (
          <Button size="sm" variant="destructive" onClick={stop}>Stop timer</Button>
        ) : (
          <Button size="sm" variant="outline" disabled={!form.module || !form.trainer} onClick={start}>Start timed session</Button>
        )}
      </div>
      {msg && <p className="text-xs text-muted-foreground">{msg}</p>}
    </div>
  );
}

export default function StaffOnboardingCard({ staffId, staffName }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [hiring, setHiring] = useState({});
  const [msg, setMsg] = useState("");
  const load = useCallback(async () => {
    const r = await api.getOnboarding(staffId);
    if (!r.ok) { setError(r.error); return; }
    setError("");
    setData(r.data);
    setHiring(r.data?.hiring || {});
  }, [staffId]);
  useEffect(() => { load(); }, [load]);

  if (error) return null; // not allowed for this seat, or migration not applied yet
  if (!data) return null;
  const saveHiring = async () => {
    const p = {};
    [...HIRING_DATES, ...HIRING_TEXT].forEach(([k]) => { p[k] = hiring[k] ?? ""; });
    HIRING_FLAGS.forEach(([k]) => { p[k] = !!hiring[k]; });
    const r = await api.saveHiring(staffId, p);
    setMsg(r.ok ? "Saved." : r.error);
    if (r.ok) load();
  };
  const entries = (data.entries || []).filter((e) => !e.voided_at);
  // The browser prints the page title in the header; keep the CRM company name off the paper.
  const printWithoutCompanyName = () => {
    const prev = document.title;
    document.title = (data.llcs || [])[0]?.llc_name || "Training record";
    window.print();
    document.title = prev;
  };
  return (
    <Card data-testid="staff-onboarding-card">
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">Onboarding and training</CardTitle>
        <div className="flex gap-2 print:hidden">
          <Button size="sm" variant="outline" onClick={printWithoutCompanyName}>Print training record</Button>
          {(data.llcs || []).map((l) => (
            <Button key={l.id} size="sm" variant="outline"
              onClick={() => downloadTrainingLog({ staffName, llc: l, modules: data.modules || [], entries: data.entries || [] })}>
              40-hour log{(data.llcs || []).length > 1 ? ` (${l.llc_name || "company"})` : ""}
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="hidden print:block text-sm font-medium">{staffName}: training record</div>
        <section className="space-y-2">
          <h4 className="text-sm font-medium">Hiring steps</h4>
          <div className="grid gap-2 sm:grid-cols-2">
            {HIRING_TEXT.map(([k, label]) => (
              <Field key={k} label={label}>
                <Input value={hiring[k] || ""} onChange={(e) => setHiring({ ...hiring, [k]: e.target.value })} />
              </Field>
            ))}
            {HIRING_DATES.map(([k, label]) => (
              <Field key={k} label={label}>
                <Input type="date" value={hiring[k] || ""} onChange={(e) => setHiring({ ...hiring, [k]: e.target.value })} />
              </Field>
            ))}
          </div>
          <div className="grid gap-1 sm:grid-cols-2">
            {HIRING_FLAGS.map(([k, label]) => (
              <label key={k} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={!!hiring[k]} onChange={(e) => setHiring({ ...hiring, [k]: e.target.checked })} />
                {label}
              </label>
            ))}
          </div>
          <Button size="sm" onClick={saveHiring}>Save hiring steps</Button>
          {msg && <span className="ml-2 text-xs text-muted-foreground">{msg}</span>}
        </section>
        <section className="space-y-2">
          <h4 className="text-sm font-medium">Home associations</h4>
          {(data.associations || []).length === 0 && <p className="text-xs text-muted-foreground">None yet.</p>}
          {(data.associations || []).map((a) => (
            <div key={a.id} className="flex items-center gap-2 text-sm">
              <span>{a.home}</span>
              <Badge variant="outline">{a.status}</Badge>
              {a.completed_on && <span className="text-xs text-muted-foreground">{a.completed_on}</span>}
              {a.status !== "completed" && (
                <Button size="sm" variant="outline"
                  onClick={async () => { const r = await api.completeAssociation(staffId, a.facility_id, todayLA()); setMsg(r.ok ? "Saved." : r.error); if (r.ok) load(); }}>
                  Mark complete
                </Button>
              )}
            </div>
          ))}
        </section>
        <section className="space-y-3">
          <h4 className="text-sm font-medium">Per company (LLC)</h4>
          {(data.llcs || []).length === 0 && <p className="text-xs text-muted-foreground">No company onboarding yet.</p>}
          {(data.llcs || []).map((l) => (
            <LlcBlock key={l.id} staffId={staffId} llc={l} modules={data.modules || []} reload={load} />
          ))}
        </section>
        <section className="space-y-1">
          <h4 className="text-sm font-medium">Hours recorded</h4>
          {entries.length === 0 && <p className="text-xs text-muted-foreground">No hours yet.</p>}
          {entries.map((e) => (
            <div key={e.id} className="flex flex-wrap gap-2 text-xs">
              <span>{e.entry_date}</span><span>{e.module_key}</span><span>{Number(e.hours)} hrs</span>
              <span className="text-muted-foreground">{e.trainer_name}</span>
              <button className="underline text-muted-foreground print:hidden"
                onClick={async () => { const reason = window.prompt("Reason for voiding this entry?"); if (!reason) return; const r = await api.voidTraining(e.id, reason); setMsg(r.ok ? "Voided." : r.error); if (r.ok) load(); }}>
                void
              </button>
            </div>
          ))}
        </section>
      </CardContent>
    </Card>
  );
}
