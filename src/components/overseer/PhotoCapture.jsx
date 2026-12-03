import React, { useRef, useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Camera, RefreshCw, X, Loader2 } from "lucide-react";
import { uploadWalkthroughPhoto, photoUrl } from "@/lib/overseerPortalApi";
import { NO_RESIDENT_PHOTO_NOTE } from "@/lib/overseerWalkthroughLogic";

/**
 * Props: walkthroughId, paths (string[]), onChange(paths), label, multiple, disabled, note?.
 * Uploads happen here; the parent only keeps the returned paths.
 * `note` is the line under the button. Its default is the text every photo has always had, so a caller that does not pass it (the item
 * photos) renders exactly as before. Added by the Stamp chat for the guided arrival and departure photos.
 */
export default function PhotoCapture({ walkthroughId, paths = [], onChange, label = "Take photo", multiple = true, disabled = false, note = NO_RESIDENT_PHOTO_NOTE }) {
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [thumbs, setThumbs] = useState({});
  const replaceIndex = useRef(null);

  useEffect(() => {
    let live = true;
    (async () => {
      for (const p of paths) {
        if (thumbs[p] !== undefined) continue;
        const r = await photoUrl(p);
        if (live) setThumbs((t) => ({ ...t, [p]: r?.ok ? r.url : null }));
      }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paths.join("|")]);

  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!walkthroughId) { setError("Start the walkthrough first."); return; }
    setBusy(true); setError("");
    const r = await uploadWalkthroughPhoto(walkthroughId, file);
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    const idx = replaceIndex.current;
    replaceIndex.current = null;
    if (idx != null) onChange(paths.map((p, i) => (i === idx ? r.path : p)));
    else onChange(multiple ? [...paths, r.path] : [r.path]);
  }

  function pick(idx = null) { replaceIndex.current = idx; inputRef.current?.click(); }

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        {paths.map((p, i) => (
          <div key={p} className="relative">
            {thumbs[p] ? (
              <img src={thumbs[p]} alt="Photo taken" className="h-16 w-16 rounded object-cover border" />
            ) : (
              <div className="h-16 w-16 rounded border bg-muted text-[10px] flex items-center justify-center">Photo saved</div>
            )}
            <div className="absolute -top-2 -right-2 flex gap-1">
              <button type="button" aria-label="Retake photo" disabled={disabled || busy} onClick={() => pick(i)} className="rounded-full bg-white border p-1"><RefreshCw className="h-3 w-3" /></button>
              <button type="button" aria-label="Remove photo" disabled={disabled || busy} onClick={() => onChange(paths.filter((_, j) => j !== i))} className="rounded-full bg-white border p-1"><X className="h-3 w-3" /></button>
            </div>
          </div>
        ))}
        {(multiple || paths.length === 0) && (
          <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={() => pick(null)}>
            {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Camera className="h-4 w-4 mr-1" />}
            {busy ? "Uploading..." : label}
          </Button>
        )}
        <input ref={inputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onFile} />
      </div>
      <p className="text-xs text-muted-foreground">{note}</p>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
