import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Folder, FolderPlus, Plus, Settings2, Trash2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getDepartmentLabel } from "@/lib/departmentColors";
import { useAuth } from "@/lib/AuthContext";
import { getAccessibleDepartments } from "@/lib/threadAccess";
import { useThreadDropTarget } from "./useThreadDropTarget";
import {
  RULE_FIELDS, describeRule, validateRuleValue, flattenFolderTree, canNestUnder, folderPath,
} from "@/lib/sharedFolders";
import {
  SHARED_FOLDERS_KEY, SHARED_FILINGS_KEY, FOLDER_RULES_KEY,
  fetchSharedFolders, fetchFolderRules, createSharedFolder, renameSharedFolder, deleteSharedFolder,
  previewRule, createRule, setRuleEnabled, deleteRule,
} from "@/lib/sharedFoldersApi";

const GOLD = "#d4a23b";

export function useSharedFolders() {
  return useQuery({ queryKey: SHARED_FOLDERS_KEY, queryFn: fetchSharedFolders, refetchInterval: 30000 });
}

function Row({ f, active, onSelect, onDropThreads, onAdd, onRules, onRename, onDelete }) {
  const { dragOver, dropProps } = useThreadDropTarget(onDropThreads);
  return (
    <div
      {...dropProps}
      className={`group relative w-full flex items-center rounded-md ${dragOver ? "ring-2 ring-inset ring-[#d4a23b] bg-primary/10" : ""}`}
    >
      <button
        onClick={onSelect}
        aria-current={active ? "true" : undefined}
        style={{ paddingLeft: 14 + f.depth * 14 }}
        className={`relative flex-1 min-w-0 h-8 flex items-center gap-2 pr-36 rounded-md text-left text-[13px] cursor-pointer
          ${active ? "bg-primary/10 text-primary font-semibold" : "text-foreground font-medium hover:bg-muted/60"}`}
      >
        <span aria-hidden className="absolute left-1 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full" style={{ background: active ? GOLD : "transparent" }} />
        <Folder className={`w-[15px] h-[15px] shrink-0 ${active ? "text-primary" : "text-muted-foreground"}`} />
        <span className="flex-1 truncate">{f.name}</span>
      </button>
      <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center opacity-60 group-hover:opacity-100 focus-within:opacity-100">
        {canNestUnder(f) && (
          <button title="New subfolder" aria-label={`New subfolder in ${f.name}`} onClick={onAdd} className="w-5 h-6 flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"><FolderPlus className="w-3.5 h-3.5" /></button>
        )}
        <button title="Add rule: file new mail here automatically" aria-label={`Add rule for ${f.name}`} onClick={onRules} className="h-6 px-1 mr-0.5 flex items-center rounded text-[11px] font-medium text-primary hover:bg-primary/10">Add rule</button>
        <button title="Rules: file new mail here automatically" aria-label={`Rules for ${f.name}`} onClick={onRules} className="w-5 h-6 flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"><Settings2 className="w-3.5 h-3.5" /></button>
        <button title="Rename" aria-label={`Rename ${f.name}`} onClick={onRename} className="w-5 h-6 flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"><Pencil className="w-3.5 h-3.5" /></button>
        <button title="Delete folder" aria-label={`Delete ${f.name}`} onClick={onDelete} className="w-5 h-6 flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"><Trash2 className="w-3.5 h-3.5" /></button>
      </div>
    </div>
  );
}

function RulesDialog({ folder, rows, rules, onClose, refresh }) {
  const [field, setField] = useState("from_domain");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null); // { count }
  const mine = rules.filter((r) => r.folder_id === folder.id);
  const err = value ? validateRuleValue(field, value) : "";
  const fail = (e) => toast.error(e?.message || "Could not save");

  const start = async () => {
    if (validateRuleValue(field, value)) return;
    setBusy(true);
    try {
      const count = await previewRule(folder.id, field, value);
      if (Number(count) > 0) setPending({ count: Number(count) });
      else { await createRule(folder.id, field, value, false); toast.success("Rule added"); setValue(""); await refresh(); }
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const finish = async (applyExisting) => {
    setBusy(true);
    try {
      const r = await createRule(folder.id, field, value, applyExisting);
      toast.success(applyExisting ? `Rule added. ${r?.moved ?? 0} emails moved.` : "Rule added");
      setPending(null); setValue(""); await refresh();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Rules for "{folderPath(rows, folder.id)}"</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground">New emails that match a rule are filed here automatically. Everyone who uses this inbox sees the folder and its rules.</p>
        <div className="space-y-1.5 max-h-48 overflow-y-auto">
          {mine.length === 0 && <div className="text-xs italic text-muted-foreground">No rules yet</div>}
          {mine.map((r) => (
            <div key={r.id} className="flex items-center gap-2 text-sm border rounded px-2 py-1">
              <span className={`flex-1 ${r.enabled ? "" : "line-through text-muted-foreground"}`}>{describeRule(r)}</span>
              <button className="text-xs underline" onClick={async () => { try { await setRuleEnabled(r.id, !r.enabled); await refresh(); } catch (e) { fail(e); } }}>{r.enabled ? "Pause" : "Turn on"}</button>
              <button aria-label="Delete rule" onClick={async () => { try { await deleteRule(r.id); await refresh(); } catch (e) { fail(e); } }}><Trash2 className="w-3.5 h-3.5 text-muted-foreground" /></button>
            </div>
          ))}
        </div>
        {pending ? (
          <div className="rounded border border-amber-300 bg-amber-50 p-3 text-sm space-y-2">
            <div>{pending.count} email{pending.count === 1 ? "" : "s"} already in this inbox match. Move them into this folder too?</div>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => finish(true)}>Yes, move them</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => finish(false)}>No, only new emails</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="text-xs font-medium">Add a rule</div>
            <select className="w-full h-9 border rounded px-2 text-sm bg-background" value={field} onChange={(e) => setField(e.target.value)}>
              {RULE_FIELDS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
            <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder={RULE_FIELDS.find((f) => f.id === field)?.placeholder} />
            {err && <div className="text-xs text-red-600">{err}</div>}
            <Button size="sm" disabled={busy || !value || !!err} onClick={start}>Add rule</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function SharedFoldersSection({ activeFolderId, activeViewType, onSelectFolder, onDropThreads }) {
  const qc = useQueryClient();
  const { data: rows = [] } = useSharedFolders();
  const { data: rules = [] } = useQuery({ queryKey: FOLDER_RULES_KEY, queryFn: fetchFolderRules, refetchInterval: 60000 });
  const [rulesFor, setRulesFor] = useState(null);

  const { user, functionalRole } = useAuth();
  const groups = useMemo(() => {
    const byDept = {};
    // Every inbox this person can open gets its own heading and a New folder button,
    // even before it has a first folder.
    for (const d of getAccessibleDepartments(user, functionalRole)) byDept[d] ||= [];
    for (const r of rows) (byDept[r.department_key] ||= []).push(r);
    return Object.entries(byDept).map(([dept, list]) => ({ dept, list: flattenFolderTree(list) }));
  }, [rows, user, functionalRole]);

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: SHARED_FOLDERS_KEY }),
      qc.invalidateQueries({ queryKey: SHARED_FILINGS_KEY }),
      qc.invalidateQueries({ queryKey: FOLDER_RULES_KEY }),
      qc.invalidateQueries({ predicate: (q) => typeof q.queryKey?.[0] === "string" && q.queryKey[0].startsWith("comm-threads") }),
    ]);
  };
  const run = async (fn, okMsg) => {
    try { const r = await fn(); if (okMsg) toast.success(okMsg); await refresh(); return r; }
    catch (e) { toast.error(e?.message || "Could not save"); }
  };

  if (groups.length === 0) return null;
  return (
    <>
      {groups.map(({ dept, list }) => (
        <div key={dept}>
          <div className="px-3 pt-4 pb-1 flex items-center justify-between">
            <span className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/90" title={`${getDepartmentLabel(dept)} folders`}>{getDepartmentLabel(dept)} folders</span>
            <button
              title="New folder (shared with everyone on this inbox)" aria-label={`New ${getDepartmentLabel(dept)} folder`}
              className="h-6 px-1.5 flex items-center gap-1 shrink-0 whitespace-nowrap rounded text-[11px] font-medium text-primary hover:bg-primary/10"
              onClick={() => { const n = window.prompt(`New ${getDepartmentLabel(dept)} folder name (shared with everyone on this inbox)`); if (n) run(() => createSharedFolder(dept, n), "Folder created"); }}
            ><Plus className="w-3.5 h-3.5" />New folder</button>
          </div>
          {list.length === 0 && <div className="px-3.5 py-1 text-[12px] italic text-muted-foreground/70">No folders yet. Click New folder.</div>}
          {list.map((f) => (
            <Row
              key={f.id} f={f}
              active={activeViewType === "folder" && activeFolderId === f.id}
              onSelect={() => onSelectFolder?.({ id: f.id, name: f.name, shared: true })}
              onDropThreads={onDropThreads ? (ids) => onDropThreads({ type: "folder", id: f.id }, ids) : undefined}
              onAdd={() => { const n = window.prompt(`New subfolder inside "${f.name}"`); if (n) run(() => createSharedFolder(dept, n, f.id), "Subfolder created"); }}
              onRules={() => setRulesFor(f)}
              onRename={() => { const n = window.prompt("Rename folder", f.name); if (n && n !== f.name) run(() => renameSharedFolder(f.id, n)); }}
              onDelete={() => { if (window.confirm(`Delete folder "${f.name}" and its subfolders? The emails are not deleted; they go back to the inbox.`)) run(() => deleteSharedFolder(f.id), "Folder deleted"); }}
            />
          ))}
        </div>
      ))}
      {rulesFor && <RulesDialog folder={rulesFor} rows={rows} rules={rules} onClose={() => setRulesFor(null)} refresh={refresh} />}
    </>
  );
}
