import React, { useRef, useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Camera, RefreshCw, X, Loader2, AlertTriangle, ImagePlus } from "lucide-react";
import { uploadWalkthroughPhoto, photoUrl } from "@/lib/overseerPortalApi";
import { NO_RESIDENT_PHOTO_NOTE } from "@/lib/overseerWalkthroughLogic";

/** Phone-only (below 768px) tap sizes; `max-md:` leaves desktop exactly as it was. */
export const PHONE_TAP_44 = "max-md:h-11 max-md:w-11 max-md:inline-flex max-md:items-center max-md:justify-center";
export const PHONE_PHOTO_BUTTON = "max-md:min-h-[48px]";

/**
 * Props: walkthroughId, paths (string[]), onChange(paths), label, multiple, disabled, note?, size?.
 * Uploads happen here; the parent only keeps the returned paths.
 * A failed upload is NOT thrown away: the photo stays in memory (this screen only, not saved to the phone) with
 * "Upload failed", a Retry and a Remove button, and it is retried once by itself when the phone gets signal back.
 * `size` is 'default' (today's look, and what every caller gets unless it asks) or 'large' (phone rules): the main button is 48px tall and
 * Retake / Remove are 44px tap targets set beside the thumbnail instead of floating over its corner. Added by the Stamp chat.
 * `note` is the line under the button. Its default is the text every photo has always had, so a caller that does not pass it (the item
 * photos) renders exactly as before. Added by the Stamp chat for the guided arrival and departure photos.
 * `allowUpload` (default false) adds an "Upload saved photo" button beside the camera button: its input has no `capture`, so the
 * phone or iPad opens its photo library. Owner decision 2026-12-22 (overseer feedback): walkthrough ITEM photos may come from the
 * library; the arrival, departure, pause and resume proof photos stay camera-only, so those callers leave it off.
 */
// 44px is the smallest tap target the phone rules allow. Used only when size is 'large'.
const LARGE_ICON_BUTTON = "inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border bg-white disabled:opacity-50";

export default function PhotoCapture({ walkthroughId, paths = [], onChange, label = "Take photo", multiple = true, disabled = false, note = NO_RESIDENT_PHOTO_NOTE, size = "default", allowUpload = false }) {
  const large = size === "large";
  const inputRef = useRef(null);
  const anotherRef = useRef(null);
  const libraryRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [thumbs, setThumbs] = useState({});
  const replaceIndex = useRef(null);
  // { file, replaceAt, autoRetried, error, needsNew } for the one photo whose upload failed, or null.
  // needsNew = the photo itself is the problem (could not be read, or too big even after shrinking): Retry would only fail the same way.
  const [failed, setFailed] = useState(null);
  const failedRef = useRef(null);
  useEffect(() => { failedRef.current = failed; }, [failed]);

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
  }, [paths.join("|")]);

  async function upload(file, replaceAt, autoRetried = false) {
    setBusy(true); setError("");
    let r;
    try { r = await uploadWalkthroughPhoto(walkthroughId, file); } catch (err) { r = { ok: false, error: err?.message }; }
    setBusy(false);
    if (!r?.ok) {
      setFailed({ file, replaceAt, autoRetried, error: r?.error || "", needsNew: !!r?.needsNewPhoto });
      return;
    }
    setFailed(null);
    if (replaceAt != null) onChange(paths.map((p, i) => (i === replaceAt ? r.path : p)));
    else onChange(multiple ? [...paths, r.path] : [r.path]);
  }

  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!walkthroughId) { setError("Start the walkthrough first."); return; }
    const idx = replaceIndex.current;
    replaceIndex.current = null;
    await upload(file, idx);
  }

  function retry() { if (failed && !busy) upload(failed.file, failed.replaceAt, failed.autoRetried); }
  function removeFailed() { setFailed(null); setError(""); }

  // Signal back: try the failed photo again, once, without anyone pressing anything.
  useEffect(() => {
    function onOnline() {
      const f = failedRef.current;
      if (!f || f.autoRetried || f.needsNew) return; // a photo that could not be shrunk fails the same way again; only a new one helps
      upload(f.file, f.replaceAt, true);
    }
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [walkthroughId, paths.join("|"), multiple]);

  function pick(idx = null) { replaceIndex.current = idx; inputRef.current?.click(); }
  function pickSaved() { replaceIndex.current = null; libraryRef.current?.click(); }
  // "Take or choose another photo": the SAME slot (replaceAt) but a different file. This input has no `capture`, so the phone offers
  // its camera AND the photo library; the main input forces the camera.
  function pickAnother() { replaceIndex.current = failed ? failed.replaceAt : null; anotherRef.current?.click(); }

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        {paths.map((p, i) => (large ? (
          <div key={p} className="flex items-center gap-2">
            {thumbs[p] ? (
              <img src={thumbs[p]} alt="Photo taken" className="h-16 w-16 rounded object-cover border" />
            ) : (
              <div className="h-16 w-16 rounded border bg-muted text-[10px] flex items-center justify-center">Photo saved</div>
            )}
            <button type="button" aria-label="Retake photo" disabled={disabled || busy} onClick={() => pick(i)} className={LARGE_ICON_BUTTON}><RefreshCw className="h-4 w-4" /></button>
            <button type="button" aria-label="Remove photo" disabled={disabled || busy} onClick={() => onChange(paths.filter((_, j) => j !== i))} className={LARGE_ICON_BUTTON}><X className="h-4 w-4" /></button>
          </div>
        ) : (
          <div key={p} className="relative max-md:flex max-md:flex-col max-md:items-start">
            {thumbs[p] ? (
              <img src={thumbs[p]} alt="Photo taken" className="h-16 w-16 rounded object-cover border" />
            ) : (
              <div className="h-16 w-16 rounded border bg-muted text-[10px] flex items-center justify-center">Photo saved</div>
            )}
            {/* Phone: the two buttons sit under the photo, each a 44x44 tap target (the icon stays small). Desktop unchanged. */}
            <div className="absolute -top-2 -right-2 flex gap-1 max-md:static max-md:mt-1">
              <button type="button" aria-label="Retake photo" disabled={disabled || busy} onClick={() => pick(i)} className={`rounded-full bg-white border p-1 ${PHONE_TAP_44}`}><RefreshCw className="h-3 w-3" /></button>
              <button type="button" aria-label="Remove photo" disabled={disabled || busy} onClick={() => onChange(paths.filter((_, j) => j !== i))} className={`rounded-full bg-white border p-1 ${PHONE_TAP_44}`}><X className="h-3 w-3" /></button>
            </div>
          </div>
        )))}
        {(multiple || paths.length === 0) && !failed && (
          <Button type="button" variant="outline" size="sm" className={large ? "h-12 px-5 text-base" : PHONE_PHOTO_BUTTON} disabled={disabled || busy} onClick={() => pick(null)}>
            {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Camera className="h-4 w-4 mr-1" />}
            {busy ? "Uploading..." : label}
          </Button>
        )}
        {allowUpload && (multiple || paths.length === 0) && !failed && !busy && (
          <Button type="button" variant="outline" size="sm" data-testid="photo-upload-saved" className={large ? "h-12 px-5 text-base" : PHONE_PHOTO_BUTTON} disabled={disabled} onClick={pickSaved}>
            <ImagePlus className="h-4 w-4 mr-1" /> Upload saved photo
          </Button>
        )}
        {allowUpload && <input ref={libraryRef} type="file" accept="image/*" className="hidden" onChange={onFile} data-testid="photo-library-input" />}
        <input ref={inputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={onFile} />
      </div>
      {failed && failed.needsNew && (
        <div data-testid="photo-needs-another" className="rounded border border-red-300 bg-red-50 p-2 space-y-2">
          <p role="alert" className="text-sm text-red-700 flex items-start gap-1">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /> <span>{failed.error}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="min-h-[44px]" disabled={busy} onClick={pickAnother}>
              {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Camera className="h-4 w-4 mr-1" />}
              {busy ? "Uploading..." : "Take or choose another photo"}
            </Button>
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={removeFailed}>
              <X className="h-4 w-4 mr-1" /> Remove
            </Button>
          </div>
          <input ref={anotherRef} type="file" accept="image/*" className="hidden" onChange={onFile} data-testid="photo-another-input" />
        </div>
      )}
      {failed && !failed.needsNew && (
        <div data-testid="photo-upload-failed" className="rounded border border-red-300 bg-red-50 p-2 space-y-2">
          <p role="alert" className="text-sm text-red-700 flex items-center gap-1">
            <AlertTriangle className="h-4 w-4" /> Upload failed. The photo is kept on this screen until you retry or remove it.
          </p>
          <div className="flex gap-2">
            <Button type="button" className="min-h-[44px]" disabled={busy} onClick={retry}>
              {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-1" />}
              {busy ? "Uploading..." : "Retry"}
            </Button>
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={removeFailed}>
              <X className="h-4 w-4 mr-1" /> Remove
            </Button>
          </div>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{note}</p>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
