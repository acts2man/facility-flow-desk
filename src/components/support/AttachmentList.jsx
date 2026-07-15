import React, { useEffect, useState } from "react";
import { FileText, ExternalLink, Loader2 } from "lucide-react";
import { getAttachmentUrl } from "./supportApi";

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const isImage = (a) => (a?.content_type || "").startsWith("image/");

/**
 * AttachmentList — renders ticket_attachment rows. Images show as clickable
 * thumbnails (open full size in a new tab via a signed URL); other files show as
 * a filename link. Signed URLs are fetched lazily when this list mounts (one per
 * rendered attachment, valid 1h) rather than up front for the whole ticket.
 */
export default function AttachmentList({ attachments = [], className = "" }) {
  const [urls, setUrls] = useState({}); // id -> signedUrl | null

  useEffect(() => {
    if (!attachments.length) return undefined;
    let cancelled = false;
    Promise.all(
      attachments.map(async (a) => [a.id, await getAttachmentUrl(a.storage_path)]),
    ).then((pairs) => {
      if (!cancelled) setUrls(Object.fromEntries(pairs));
    });
    return () => { cancelled = true; };
  }, [attachments]);

  if (!attachments.length) return null;

  return (
    <div className={`flex flex-wrap gap-2 ${className}`}>
      {attachments.map((a) => {
        const url = urls[a.id];
        if (isImage(a)) {
          return (
            <a
              key={a.id}
              href={url || undefined}
              target="_blank"
              rel="noopener noreferrer"
              title={a.file_name}
              className="block rounded-md border overflow-hidden hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-ring"
              onClick={(e) => { if (!url) e.preventDefault(); }}
            >
              {url ? (
                <img src={url} alt={a.file_name} className="h-20 w-20 object-cover" />
              ) : (
                <div className="h-20 w-20 flex items-center justify-center bg-muted">
                  <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                </div>
              )}
            </a>
          );
        }
        return (
          <a
            key={a.id}
            href={url || undefined}
            target="_blank"
            rel="noopener noreferrer"
            title={a.file_name}
            onClick={(e) => { if (!url) e.preventDefault(); }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border rounded-md bg-muted/40 text-xs hover:bg-muted max-w-[16rem]"
          >
            {url ? <FileText className="w-3.5 h-3.5 shrink-0" /> : <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />}
            <span className="truncate">{a.file_name}</span>
            {a.size_bytes ? <span className="text-muted-foreground shrink-0">{fmtSize(a.size_bytes)}</span> : null}
            <ExternalLink className="w-3 h-3 opacity-60 shrink-0" />
          </a>
        );
      })}
    </div>
  );
}
