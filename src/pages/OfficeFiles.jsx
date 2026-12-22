import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { FolderOpen, Search } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/use-toast";
import { supabase } from "@/lib/supabaseClient";
import { listAll } from "@/lib/paginatedFetch";

// Office Files (/office-files): office-wide documents that belong to no home and no one person (imported Trello office
// boards). Read-only list. Files live in the PRIVATE bucket office-files and open through a freshly signed link made at click
// time. ACCESS: Layout refuses roles outside canUseOfficeFiles(); the table and bucket re-check public.can_use_office_files().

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

export default function OfficeFiles() {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["office-files"],
    queryFn: () => listAll("OfficeFile", "-created_at"),
  });
  const cats = useMemo(() => [...new Set(rows.map((r) => r.category))].sort(), [rows]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return rows.filter((r) => (cat === "all" || r.category === cat)
      && (!t || `${r.title} ${r.file_name} ${r.source || ""} ${r.source_list || ""} ${r.notes || ""}`.toLowerCase().includes(t)));
  }, [rows, q, cat]);

  return (
    <div className="p-4 md:p-6 space-y-4">
      <PageHeader title="Office Files" subtitle="Office-wide documents that belong to no home and no one person." icon={FolderOpen} />
      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative w-full max-w-sm">
          <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-slate-400" />
          <Input className="pl-8" placeholder="Search title, file, board or note" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="border rounded-md h-9 px-2 text-sm" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category">
          <option value="all">All categories</option>
          {cats.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <span className="text-sm text-slate-500">{shown.length} of {rows.length}</span>
      </div>
      {isLoading ? <p className="text-sm text-slate-500">Loading...</p> : shown.length === 0 ? (
        <p className="text-sm text-slate-500">No office files yet.</p>
      ) : (
        <ul className="divide-y rounded-md border bg-white">
          {shown.map((r) => (
            <li key={r.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <button type="button" className="text-left font-medium text-blue-700 hover:underline" onClick={() => openFile(r)}>{r.title}</button>
                <p className="text-xs text-slate-500">
                  {[r.category, r.source, r.source_list].filter(Boolean).join(" · ")} · {r.file_name} {fmtSize(r.file_size_bytes)} · {format(new Date(r.created_at), "MMM d, yyyy")}
                </p>
                {r.notes ? <p className="text-xs text-slate-500">{r.notes}</p> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
