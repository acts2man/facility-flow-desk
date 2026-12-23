import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { FolderOpen, Search, Trash2 } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/use-toast";
import { supabase } from "@/lib/supabaseClient";
import { listAll } from "@/lib/paginatedFetch";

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
      </div>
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
