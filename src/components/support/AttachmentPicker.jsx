import React, {
  useState, useRef, useEffect, useCallback, useImperativeHandle, forwardRef,
} from "react";
import { Paperclip, X, FileText, UploadCloud } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MAX_ATTACHMENT_BYTES } from "./supportApi";
import { imagesFromClipboard } from "@/lib/clipboardImages";

// Accept images + common docs. Kept in sync with the bucket's intended use.
const ACCEPT = "image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt";

let seq = 0; // monotonic id source (avoids key collisions for same-name files)

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * AttachmentPicker — a self-contained "pending files" collector.
 *
 * Drop zone + "Attach" button (hidden file input) + paste-to-attach (clipboard
 * screenshots become a screenshot-<ts>.png File). Holds pending File objects in
 * local state with per-item previews and a remove control. It does NOT upload —
 * the parent reads the files (via the imperative ref) once it has a ticket/message
 * id, uploads them, then calls clear().
 *
 * Ref API: getFiles() → File[], hasFiles() → bool, clear(), handlePaste(event).
 * Props:
 *   onReject(message)      — called when a file is skipped (e.g. > 25 MB).
 *   onFilesChange(count)   — called whenever the pending count changes.
 *   disabled               — disables the controls.
 *   accept                 — optional file-input accept list (default: images + docs).
 *   validate(file)         — optional; returns a reason string to skip a file, else null.
 */
const AttachmentPicker = forwardRef(function AttachmentPicker(
  { onReject, onFilesChange, disabled = false, className = "", accept = ACCEPT, validate },
  ref,
) {
  const [items, setItems] = useState([]); // [{ id, file, previewUrl|null }]
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef(null);

  // Notify parent of count changes (e.g. to enable an attachment-only send).
  useEffect(() => {
    onFilesChange?.(items.length);
  }, [items.length, onFilesChange]);

  // Revoke any object URLs on unmount.
  useEffect(() => {
    return () => { items.forEach((it) => it.previewUrl && URL.revokeObjectURL(it.previewUrl)); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addFiles = useCallback((fileList) => {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    const accepted = [];
    for (const f of incoming) {
      const problem = validate?.(f);
      if (problem) {
        onReject?.(problem);
        continue;
      }
      if (f.size > MAX_ATTACHMENT_BYTES) {
        onReject?.(`"${f.name}" is ${(f.size / 1024 / 1024).toFixed(1)} MB — the limit is 25 MB.`);
        continue;
      }
      accepted.push(f);
    }
    if (!accepted.length) return;
    setItems((prev) => [
      ...prev,
      ...accepted.map((file) => ({
        id: `att-${Date.now()}-${seq++}`,
        file,
        previewUrl: file.type?.startsWith("image/") ? URL.createObjectURL(file) : null,
      })),
    ]);
  }, [onReject, validate]);

  const removeItem = useCallback((id) => {
    setItems((prev) => {
      const it = prev.find((x) => x.id === id);
      if (it?.previewUrl) URL.revokeObjectURL(it.previewUrl);
      return prev.filter((x) => x.id !== id);
    });
  }, []);

  const clear = useCallback(() => {
    setItems((prev) => {
      prev.forEach((x) => x.previewUrl && URL.revokeObjectURL(x.previewUrl));
      return [];
    });
  }, []);

  const handlePaste = useCallback((e) => {
    if (!e.clipboardData?.items || disabled) return;
    const images = imagesFromClipboard(e.clipboardData);
    if (images.length) {
      // Only swallow the paste when we actually captured an image, so pasting
      // text into the textarea still works normally.
      e.preventDefault();
      addFiles(images);
    }
  }, [addFiles, disabled]);

  useImperativeHandle(ref, () => ({
    getFiles: () => items.map((x) => x.file),
    hasFiles: () => items.length > 0,
    clear,
    handlePaste,
  }), [items, clear, handlePaste]);

  const onInputChange = (e) => { addFiles(e.target.files); e.target.value = ""; };
  const onDrop = (e) => {
    e.preventDefault();
    setDragActive(false);
    if (disabled) return;
    addFiles(e.dataTransfer?.files);
  };

  return (
    <div className={className}>
      <div
        onDragOver={(e) => { e.preventDefault(); if (!disabled) setDragActive(true); }}
        onDragLeave={(e) => { e.preventDefault(); setDragActive(false); }}
        onDrop={onDrop}
        className={`rounded-lg border border-dashed px-3 py-2.5 transition-colors ${
          dragActive ? "border-primary bg-primary/5" : "border-border bg-muted/20"
        }`}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <UploadCloud className="w-3.5 h-3.5" />
            Drag &amp; drop, paste a screenshot, or
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            <Paperclip className="w-3.5 h-3.5 mr-1.5" />Attach
          </Button>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={accept}
            className="hidden"
            onChange={onInputChange}
          />
        </div>

        {items.length > 0 && (
          <div className="flex flex-wrap gap-2 mt-2.5">
            {items.map((it) => (
              <div
                key={it.id}
                className="relative group flex items-center gap-1.5 rounded-md border bg-background px-2 py-1.5 text-xs max-w-[14rem]"
              >
                {it.previewUrl ? (
                  <img src={it.previewUrl} alt={it.file.name} className="h-8 w-8 rounded object-cover shrink-0" />
                ) : (
                  <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
                )}
                <span className="truncate">{it.file.name}</span>
                <span className="text-muted-foreground shrink-0">{fmtSize(it.file.size)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${it.file.name}`}
                  onClick={() => removeItem(it.id)}
                  className="ml-0.5 text-muted-foreground hover:text-destructive shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

export default AttachmentPicker;
