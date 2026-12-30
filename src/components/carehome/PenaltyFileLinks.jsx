import React from "react";
import { Paperclip } from "lucide-react";
import { getSignedUrlForPath } from "@/lib/facilityDocumentsData";
import { toast } from "@/components/ui/use-toast";

const KIND_LABEL = { notice: "Notice", invoice: "Invoice", receipt: "Receipt" };

/** Links to a civil penalty's files (private bucket: each link is signed when clicked, never at render). */
export default function PenaltyFileLinks({ files = [] }) {
  if (!files.length) return <span className="text-xs text-muted-foreground">No files yet</span>;
  const open = async (path) => {
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const url = await getSignedUrlForPath(path, 300);
      if (tab) tab.location.href = url; else window.location.assign(url);
    } catch (e) {
      if (tab) tab.close();
      toast({ title: "Could not open the file.", description: e?.message || String(e), variant: "destructive" });
    }
  };
  return (
    <ul className="flex flex-wrap gap-2">
      {files.map((f) => (
        <li key={f.id}>
          <button type="button" onClick={() => open(f.storage_path)}
            className="inline-flex items-center gap-1 rounded border bg-white px-2 py-0.5 text-xs hover:bg-slate-50">
            <Paperclip className="w-3 h-3" /> {KIND_LABEL[f.kind] || f.kind}: {f.file_name}
          </button>
        </li>
      ))}
    </ul>
  );
}
