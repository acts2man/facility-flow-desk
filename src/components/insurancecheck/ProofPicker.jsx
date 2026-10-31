import React, { useEffect, useRef, useState } from "react";
import { ImagePlus, X, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { imagesFromClipboard } from "@/lib/clipboardImages";
import { shrinkProofImage } from "@/lib/shrinkProofImage";

/**
 * One-screenshot picker for a Weekly Insurance Check row.
 *
 * Desktop: click the box, then Ctrl+V (Cmd+V) pastes a screenshot from the
 * clipboard. Fallback: "Choose file". Either way the image is checked and, if
 * needed, shrunk/converted to fit the bucket (PNG/JPEG/WebP, under 5 MB) before
 * it is handed to the parent via onChange(file | null). Nothing is uploaded
 * here; the row uploads on Save.
 */
export default function ProofPicker({ file, onChange, onError, disabled = false }) {
  const [busy, setBusy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState(null);
  const inputRef = useRef(null);

  useEffect(() => {
    if (!file) { setPreviewUrl(null); return undefined; }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const accept = async (raw) => {
    if (!raw || disabled) return;
    setBusy(true);
    try {
      onChange(await shrinkProofImage(raw));
    } catch (e) {
      onError?.(e.message || "This image can't be attached.");
    } finally {
      setBusy(false);
    }
  };

  const onPaste = (e) => {
    const images = imagesFromClipboard(e.clipboardData);
    if (!images.length) return;
    e.preventDefault();
    accept(images[0]);
  };

  if (file && previewUrl) {
    return (
      <div className="flex items-center gap-3">
        <img src={previewUrl} alt="Attached screenshot" className="h-16 w-24 rounded border object-cover object-top" />
        <div className="text-xs text-muted-foreground">
          Screenshot attached ({Math.max(1, Math.round(file.size / 1024))} KB)
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)} disabled={disabled}>
          <X className="w-4 h-4 mr-1" /> Remove
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="button"
        tabIndex={0}
        aria-label="Paste screenshot here"
        onPaste={onPaste}
        className="flex min-h-[44px] flex-1 min-w-[200px] items-center gap-2 rounded-md border-2 border-dashed border-muted-foreground/30 px-3 py-2 text-sm text-muted-foreground outline-none focus:border-primary focus:bg-primary/5"
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}
        {busy ? "Preparing image..." : "Click here, then press Ctrl+V to paste the screenshot"}
      </div>
      <Button type="button" size="sm" variant="outline" disabled={disabled || busy} onClick={() => inputRef.current?.click()}>
        Choose file
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => { accept(e.target.files?.[0]); e.target.value = ""; }}
      />
    </div>
  );
}
