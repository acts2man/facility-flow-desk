import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { AlertTriangle, CheckCircle2, Download, FileText, Loader2 } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { build837, validate837, SETTING_LABELS, REQUIRED_SETTINGS } from "@/lib/recupClaims";
import {
  fetchClaimSettings, saveClaimSetting, previewClaims, saveMemberDiagnosis, createClaimBatch, fetchClaimBatches,
  fetchClaimBatch, reviewClaimBatch, exportClaimBatch, voidClaimBatch, markClaimBatchDownloaded,
} from "@/lib/recupClaimsApi";

// ── Anthem Claims (/anthem-claims) ──────────────────────────────────────────────────────────────────────────────────
// Recuperative Care days -> one 837P file to upload by hand in Availity. Nothing is sent from the CRM.
//   1. Pick a period, Check days: every member's billable days, and every blocked day with why.
//   2. Build batch: the billable days become claim lines (a day can only ever be on one live batch).
//   3. A DIFFERENT person reviews it; then it can be downloaded. The file says TEST until every setting is filled in.
// ACCESS: canUseRecupClaims() (Check Deposits seats); every RPC re-checks public.can_use_recup_claims().
// Not in the sidebar while the feature is off.

const money = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmt = (d) => { try { return format(parseISO(String(d)), "MMM d, yyyy"); } catch { return String(d || ""); } };
const STATUS = { draft: "Waiting for review", reviewed: "Reviewed", downloaded: "Downloaded", void: "Void" };
const monthStart = () => `${todayLA().slice(0, 8)}01`;

function Settings({ data, onSaved }) {
  const [draft, setDraft] = useState({});
  const s = data?.settings || {};
  const keys = Object.keys(SETTING_LABELS);
  const save = async (k) => {
    try { await saveClaimSetting(k, draft[k] ?? s[k] ?? ""); toast({ title: "Saved" }); onSaved(); }
    catch (e) { toast({ title: "Not saved", description: e.message, variant: "destructive" }); }
  };
  return (
    <section className="rounded-lg border bg-white p-4 space-y-3">
      <h2 className="font-semibold">Settings</h2>
      {data?.missing?.length > 0 && (
        <p className="text-sm text-amber-700 flex gap-1.5"><AlertTriangle className="w-4 h-4 mt-0.5" />
          Files are TEST files until these are filled in from Availity and Anthem's EDI guide: {data.missing.map((k) => SETTING_LABELS[k] || k).join(", ")}.</p>
      )}
      <div className="grid gap-2 md:grid-cols-2">
        {keys.map((k) => (
          <label key={k} className="text-sm">
            <span className="text-slate-600">{SETTING_LABELS[k]}{REQUIRED_SETTINGS.includes(k) ? " *" : ""}</span>
            <div className="flex gap-2">
              <Input value={draft[k] ?? s[k] ?? ""} disabled={!data?.can_edit}
                onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
              {data?.can_edit && draft[k] !== undefined && draft[k] !== (s[k] ?? "") && (
                <Button size="sm" onClick={() => save(k)}>Save</Button>
              )}
            </div>
          </label>
        ))}
      </div>
      {!data?.can_edit && <p className="text-xs text-slate-500">Only an executive can change settings.</p>}
    </section>
  );
}

function DxEditor({ member, onSaved }) {
  const [v, setV] = useState((member.diagnosis_codes || []).join(", "));
  const save = async () => {
    try { await saveMemberDiagnosis(member.track_id, v.split(/[,\s]+/).filter(Boolean)); onSaved(); }
    catch (e) { toast({ title: "Not saved", description: e.message, variant: "destructive" }); }
  };
  return (
    <span className="flex gap-2 items-center">
      <Input className="h-8 w-56" placeholder="Diagnosis codes, e.g. Z59.01" value={v} onChange={(e) => setV(e.target.value)} />
      <Button size="sm" variant="outline" onClick={save}>Save codes</Button>
    </span>
  );
}

export default function AnthemClaims() {
  const qc = useQueryClient();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(todayLA());
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const settingsQ = useQuery({ queryKey: ["recup-claim-settings"], queryFn: fetchClaimSettings });
  const batchesQ = useQuery({ queryKey: ["recup-claim-batches"], queryFn: fetchClaimBatches });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["recup-claim-settings"] }); qc.invalidateQueries({ queryKey: ["recup-claim-batches"] }); };
  const enabled = settingsQ.data?.settings?.enabled === "true";

  const run = async (fn) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast({ title: "Could not do that", description: e.message, variant: "destructive" }); }
    finally { setBusy(false); }
  };
  const check = () => run(async () => setPreview(await previewClaims(from, to)));
  const build = () => run(async () => {
    const dry = await createClaimBatch(from, to, true);
    if (!window.confirm(`Build a batch of ${dry.line_count} days, ${money(dry.total_amount)}?`)) return;
    const r = await createClaimBatch(from, to, false);
    toast({ title: `Batch #${r.batch_no} built`, description: "A different person must review it before it can be downloaded." });
    setPreview(await previewClaims(from, to)); refresh();
  });
  const review = (b) => run(async () => {
    const d = await fetchClaimBatch(b.id);
    const lines = (d.claims || []).map((c) => `${c.first_name || ""} ${c.last_name || ""}: ${c.lines.length} days `
      + `(${fmt(c.lines[0]?.date)} to ${fmt(c.lines[c.lines.length - 1]?.date)}), auth ${c.auth_number}, dx ${(c.diagnosis_codes || []).join(" ")}`);
    if (!window.confirm(`Check batch #${b.batch_no} against Care Central before approving:\n\n${lines.join("\n")}\n\nApprove it?`)) return;
    await reviewClaimBatch(b.id); toast({ title: `Batch #${b.batch_no} reviewed` }); refresh();
  });
  const download = (b) => run(async () => {
    const data = await exportClaimBatch(b.id);
    const file = build837(data);
    const problems = validate837(file.text);
    if (problems.length) throw new Error(`The file failed its check: ${problems.slice(0, 3).join(" ")}`);
    const blob = new Blob([file.text], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `anthem-837p-batch-${b.batch_no}${file.usage === "T" ? "-TEST" : ""}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    await markClaimBatchDownloaded(b.id);
    refresh();
  });
  const doVoid = (b) => run(async () => {
    const reason = window.prompt(b.status === "downloaded"
      ? "This file was downloaded. Void it only if Availity rejected it, and say so. Its days become billable again."
      : "Why is this batch voided? Its days become billable again.");
    if (!reason) return;
    await voidClaimBatch(b.id, reason); refresh();
  });

  return (
    <div className="p-4 md:p-6 space-y-4 max-w-6xl">
      <PageHeader title="Anthem Claims" subtitle="Recuperative Care days as one claim file (837P) to upload in Availity. Nothing is sent from the CRM." />
      {!enabled && settingsQ.data && (
        <p className="rounded-md bg-amber-50 border border-amber-200 p-3 text-sm text-amber-800">
          Claim batches are turned off. You can check days, but no batch can be built until an executive turns them on.
        </p>
      )}

      <section className="rounded-lg border bg-white p-4 space-y-3">
        <div className="flex flex-wrap gap-2 items-end">
          <label className="text-sm">From<Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="text-sm">To<Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <Button onClick={check} disabled={busy}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : "Check days"}</Button>
          <Button variant="outline" onClick={build} disabled={busy || !enabled || !preview}>Build batch</Button>
        </div>
        {preview && (preview.members.length === 0
          ? <p className="text-sm text-slate-500">No Recuperative Care stays with days in this period.</p>
          : (
            <ul className="divide-y">
              {preview.members.map((m) => (
                <li key={m.track_id} className="py-2 space-y-1">
                  <div className="flex flex-wrap gap-3 items-center">
                    <span className="font-medium">{m.name || "No name"}</span>
                    <Badge variant="secondary">{m.ready_days} days ready, {money(m.ready_amount)}</Badge>
                    <DxEditor member={m} onSaved={check} />
                  </div>
                  {m.blocked.length > 0 && (
                    <ul className="text-sm text-amber-800 pl-4 list-disc">
                      {Object.entries(m.blocked.reduce((acc, d) => ({ ...acc, [d.reason]: [...(acc[d.reason] || []), d.date] }), {}))
                        .map(([reason, ds]) => (
                          <li key={reason}>{reason}: {ds.length === 1 ? fmt(ds[0]) : `${ds.length} days, ${fmt(ds[0])} to ${fmt(ds[ds.length - 1])}`}</li>
                        ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          ))}
      </section>

      <section className="rounded-lg border bg-white p-4 space-y-2">
        <h2 className="font-semibold flex items-center gap-2"><FileText className="w-4 h-4" /> Batches</h2>
        {(batchesQ.data || []).length === 0 && <p className="text-sm text-slate-500">No batches yet.</p>}
        <ul className="divide-y">
          {(batchesQ.data || []).map((b) => (
            <li key={b.id} className="py-2 flex flex-wrap gap-3 items-center text-sm">
              <span className="font-medium">#{b.batch_no}</span>
              <span>{fmt(b.period_from)} to {fmt(b.period_to)}</span>
              <span>{b.line_count} days, {money(b.total_amount)}</span>
              <Badge variant={b.status === "void" ? "destructive" : "secondary"}>{STATUS[b.status]}</Badge>
              {b.usage === "T" && <Badge variant="outline">Test</Badge>}
              <span className="text-slate-500">by {b.created_by_name || "unknown"}</span>
              {b.status === "draft" && !b.created_by_me && <Button size="sm" onClick={() => review(b)} disabled={busy}><CheckCircle2 className="w-4 h-4 mr-1" />Review</Button>}
              {b.status === "draft" && b.created_by_me && <span className="text-slate-500">Someone else must review it.</span>}
              {(b.status === "reviewed" || b.status === "downloaded") && <Button size="sm" variant="outline" onClick={() => download(b)} disabled={busy}><Download className="w-4 h-4 mr-1" />Download file</Button>}
              {b.status !== "void" && <Button size="sm" variant="ghost" onClick={() => doVoid(b)} disabled={busy}>Void</Button>}
              {b.void_reason && <span className="text-slate-500">Void: {b.void_reason}</span>}
            </li>
          ))}
        </ul>
      </section>

      <Settings data={settingsQ.data} onSaved={refresh} />
    </div>
  );
}
