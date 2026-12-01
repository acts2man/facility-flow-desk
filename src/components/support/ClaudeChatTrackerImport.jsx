import React, { useState } from "react";
import { normalizeChatTrackerSnapshot } from "@/lib/claudeChatTrackerIntake";
import ClaudeProjectInbox from "@/components/support/ClaudeProjectInbox";

const MAX_BYTES = 2 * 1024 * 1024;
const STATUSES = { decision: "Waiting on decision", working: "Working", merge: "Waiting on merge", hold: "On hold", moved: "Moved", done: "Finished" };

export default function ClaudeChatTrackerImport({ onPrepareAssignment }) {
  const [items, setItems] = useState([]);
  const [error, setError] = useState("");
  const [fileName, setFileName] = useState("");
  const [selected, setSelected] = useState(new Set());

  const load = async (file) => {
    setItems([]); setSelected(new Set()); setError(""); setFileName("");
    if (!file) return;
    if (file.size > MAX_BYTES) { setError("Export exceeds 2 MB; reduce selected chats."); return; }
    try {
      const payload = JSON.parse(await file.text());
      if (!payload || payload.format !== "sac-care-chat-tracker-v1" || !Array.isArray(payload.chats)) {
        throw new Error("This is not a Chat Tracker v1 export.");
      }
      const normalized = normalizeChatTrackerSnapshot(payload.chats);
      setItems(normalized);
      setFileName(file.name);
    } catch (e) { setError(e?.message || "Invalid export"); }
  };
  const toggle = (id) => setSelected(prev => {
    const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next;
  });
  const downloadSelected = () => {
    const selectedRecords = items.filter(item => selected.has(item.source_id));
    const payload = { format: "sac-care-chat-tracker-reviewed-v1", generated_at: new Date().toISOString(),
      projects: selectedRecords };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href; link.download = "claude-chat-tracker-reviewed.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(href), 0);
  };
  return (
    <section className="rounded-xl border border-[#dfe5ef] bg-white p-4 shadow-none dark:bg-card space-y-3" aria-label="Claude Chat Tracker import preview">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Claude Chat Tracker — import preview</h2>
          <p className="text-sm text-muted-foreground">Upload a JSON export from your existing Artifact. Review it locally before connecting any project to an engineering task.</p>
        </div>
        <a className="text-sm underline" href="https://claude.ai/artifact/4qtZ6myKxqzb67WNNYUuJm" target="_blank" rel="noopener noreferrer">Open Tracker</a>
      </div>
      <label className="block text-sm font-medium">
        Choose Chat Tracker JSON export
        <input type="file" accept=".json,application/json" className="mt-1 block max-w-full text-sm" onChange={e => load(e.target.files?.[0])} />
      </label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {fileName && <p className="text-sm text-muted-foreground">{items.length} chats loaded from {fileName}. Selected: {selected.size}. No information has been sent or saved.</p>}
      {items.length > 0 && <>
        <div className="max-h-80 overflow-auto space-y-2" role="group" aria-label="Select projects for review">
          {items.map(item => <label key={item.source_id} className="flex gap-3 rounded-md border p-3 text-sm">
            <input type="checkbox" checked={selected.has(item.source_id)} onChange={() => toggle(item.source_id)} />
            <span className="min-w-0 space-y-1">
              <span className="block font-semibold">{item.title}</span>
              <span className="block text-muted-foreground">{STATUSES[item.status]} · {item.area} · {item.owner_label || "Unassigned"}</span>
              {item.next_step && <span className="block break-words">Next: {item.next_step}</span>}
              {item.source_url && <a href={item.source_url} className="underline" target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>Source conversation</a>}
            </span>
          </label>)}
        </div>
        <div className="flex flex-wrap gap-2">
          {typeof onPrepareAssignment === "function" && <button type="button" disabled={selected.size !== 1}
            onClick={() => {
              const item = items.find(record => selected.has(record.source_id));
              if (item) onPrepareAssignment(item);
            }}
            className="rounded-md border border-slate-500 px-3 py-2 text-sm disabled:opacity-50">
            Prepare one engineering assignment
          </button>}
        </div>
        <p className="text-xs text-muted-foreground">Preparing an assignment fills an editable form for your review. It does not submit it or start any worker.</p>
        <button type="button" disabled={!selected.size} onClick={downloadSelected} className="rounded-md bg-slate-800 px-3 py-2 text-sm text-white disabled:opacity-50">Download reviewed project intake ({selected.size})</button>
        <p className="text-xs text-muted-foreground">Review-only: this component does not create tasks, alter records, or authorize AI implementation. The secured server-side intake is a separate stage.</p>
      </>}
      <ClaudeProjectInbox selectedProjects={items.filter(item => selected.has(item.source_id))} onPrepareAssignment={onPrepareAssignment} />
    </section>
  );
}
