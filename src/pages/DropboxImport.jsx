import React, { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { FolderOpen, Search, Trash2, Upload } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/use-toast";
import { supabase } from "@/lib/supabaseClient";
import { listAll } from "@/lib/paginatedFetch";
import { dropboxImportKey, dropboxImportMeta } from "@/lib/dropboxImportPaths";

// Dropbox Import (/dropbox-import, Executive group): files imported from Dropbox that do not clearly belong to one
// resident, staff member, home or company yet. Private bucket dropbox-import, opened through a signed link made at click
// time. Every file has a Delete button (owner decision: some of it will not be needed). ACCESS: Layout refuses roles outside
// canUseDropboxImport(); the table and bucket re-check public.can_use_dropbox_import().

const fmtSize = (n) => (n == null ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

async function openFile(row) {
  const win = window.open("", "_blank");
  const { data, error } = await supabase.storage.from(row.storage_bucket).createSignedUrl(row.storage_path, 300);
  if (error || !data?.signedUrl) {
    if (win) win.close();
    toast({ title: "Could not open the file", description: "Try again in a moment.", variant: "destructive" });
    return;
  }
  if (win) win.location.href = data.signedUrl; else window.location.href = data.signedUrl;
}

export default function DropboxImport() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [folder, setFolder] = useState("all");
  const [busy, setBusy] = useState(null);
  const [prog, setProg] = useState(null); // { done, total, skipped, failed }
  const folderInput = useRef(null);
  const filesInput = useRef(null);
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["dropbox-import-files"],
    queryFn: () => listAll("DropboxImportFile", "-created_at"),
  });
  const folders = useMemo(() => [...new Set(rows.map((r) => r.dropbox_folder).filter(Boolean))].sort(), [rows]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return rows.filter((r) => (folder === "all" || r.dropbox_folder === folder)
      && (!t || `${r.title} ${r.file_name} ${r.dropbox_folder || ""} ${r.dropbox_path || ""} ${r.notes || ""}`.toLowerCase().includes(t)));
  }, [rows, q, folder]);

  // Upload whole folders (or loose files). Each file keeps its folder path. Same file picked again = same storage key, so a
  // dropped connection can simply be re-run: files already stored are counted as skipped, never added twice.
  async function uploadFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const state = { done: 0, total: files.length, skipped: 0, failed: [] };
    setProg({ ...state });
    const queue = [...files];
    const worker = async () => {
      while (queue.length) {
        const f = queue.shift();
        const rel = f.webkitRelativePath || f.name;
        const key = dropboxImportKey(rel);
        const meta = dropboxImportMeta(rel);
        try {
          const { error: upErr } = await supabase.storage.from("dropbox-import").upload(key, f, { upsert: false, contentType: f.type || undefined });
          const already = upErr && /exist|duplicate/i.test(upErr.message || "");
          if (upErr && !already) throw upErr;
          const { error: rowErr } = await supabase.from("dropbox_import_file").upsert({
            title: meta.title, dropbox_folder: meta.dropbox_folder, dropbox_path: meta.dropbox_path, file_name: meta.file_name,
            storage_bucket: "dropbox-import", storage_path: key, mime_type: f.type || null, file_size_bytes: f.size,
          }, { onConflict: "storage_path", ignoreDuplicates: true });
          if (rowErr) throw rowErr;
          if (already) state.skipped += 1;
        } catch {
          state.failed.push(rel);
        }
        state.done += 1;
        setProg({ ...state });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    qc.invalidateQueries({ queryKey: ["dropbox-import-files"] });
    toast({
      title: state.failed.length ? "Upload finished with problems" : "Upload finished",
      description: `${state.total - state.failed.length - state.skipped} added, ${state.skipped} already there, ${state.failed.length} failed. Pick the same folder again to retry failures.`,
      variant: state.failed.length ? "destructive" : undefined,
    });
  }

  async function remove(row) {
    if (!window.confirm(`Delete "${row.title}"? This removes the file and cannot be undone.`)) return;
    setBusy(row.id);
    // Row first: if row security refuses, nothing is lost. Then the stored object.
    const { data: gone, error } = await supabase.from("dropbox_import_file").delete().eq("id", row.id).select("id");
    if (error || !gone?.length) {
      setBusy(null);
      toast({ title: "Could not delete the file", description: "Nothing was removed.", variant: "destructive" });
      return;
    }
    const { error: objErr } = await supabase.storage.from(row.storage_bucket).remove([row.storage_path]);
    setBusy(null);
    if (objErr) toast({ title: "Removed from the list", description: "The stored copy could not be removed; it is no longer reachable from here.", variant: "destructive" });
    else toast({ title: "File deleted" });
    qc.invalidateQueries({ queryKey: ["dropbox-import-files"] });
  }

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader title="Dropbox Import" subtitle="Files imported from Dropbox that have no clear home yet. Delete anything that is not needed." icon={FolderOpen} />
      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative w-full max-w-sm">
          <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-slate-400" />
          <Input className="pl-8" placeholder="Search title, file, Dropbox folder or note" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="border rounded-md h-9 px-2 text-sm" value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Dropbox folder">
          <option value="all">All Dropbox folders</option>
          {folders.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <span className="text-sm text-slate-500">{shown.length} of {rows.length}</span>
        <input ref={folderInput} type="file" className="hidden" multiple webkitdirectory="" onChange={(e) => { uploadFiles(e.target.files); e.target.value = ""; }} />
        <input ref={filesInput} type="file" className="hidden" multiple onChange={(e) => { uploadFiles(e.target.files); e.target.value = ""; }} />
        <Button type="button" size="sm" disabled={!!prog && prog.done < prog.total} onClick={() => folderInput.current?.click()}>
          <Upload className="w-4 h-4 mr-1" /> Upload folder
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={!!prog && prog.done < prog.total} onClick={() => filesInput.current?.click()}>
          Upload files
        </Button>
      </div>
      {prog ? (
        <div className="text-sm" role="status">
          <div className="h-2 rounded bg-slate-200 overflow-hidden"><div className="h-2 bg-blue-600" style={{ width: `${Math.round((prog.done / prog.total) * 100)}%` }} /></div>
          <p className="text-slate-600 mt-1">{prog.done} of {prog.total} files{prog.skipped ? `, ${prog.skipped} already there` : ""}{prog.failed.length ? `, ${prog.failed.length} failed` : ""}. Keep this page open until it finishes.</p>
        </div>
      ) : null}
      {isLoading ? <p className="text-sm text-slate-500">Loading...</p> : shown.length === 0 ? (
        <p className="text-sm text-slate-500">No Dropbox files here yet.</p>
      ) : (
        <ul className="divide-y rounded-md border bg-white">
          {shown.map((r) => (
            <li key={r.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <button type="button" className="text-left font-medium text-blue-700 hover:underline" onClick={() => openFile(r)}>{r.title}</button>
                <p className="text-xs text-slate-500">
                  {[r.dropbox_folder, r.dropbox_path].filter(Boolean).join(" / ")} · {r.file_name} {fmtSize(r.file_size_bytes)} · {format(new Date(r.created_at), "MMM d, yyyy")}
                </p>
                {r.notes ? <p className="text-xs text-slate-500">{r.notes}</p> : null}
              </div>
              <Button type="button" variant="outline" size="sm" disabled={busy === r.id} onClick={() => remove(r)} aria-label={`Delete ${r.title}`}>
                <Trash2 className="w-4 h-4 mr-1" /> Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
