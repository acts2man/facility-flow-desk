import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { proofStatus, uploadProofPhoto, proofSubmit, proofReview, proofPhotoUrls } from "@/lib/maintenanceProofApi";
import { proofActions, proofStateText, sendBackBlockedReason } from "@/lib/maintenanceProofLogic";

const BTN = "max-md:min-h-[44px]"; // phone tap size

/**
 * Proof photos for ONE maintenance repair: the doer adds photos and submits; a team lead (or the Primary, for his own repair) reviews.
 * Draws nothing unless the server says the switch is on AND this task is a maintenance repair the caller may see.
 * The server re-checks every action; the buttons here are a convenience.
 */
export default function MaintenanceProofPanel({ taskId, onChanged }) {
  const [status, setStatus] = useState(null);
  const [urls, setUrls] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [backNote, setBackNote] = useState("");
  const [sendingBack, setSendingBack] = useState(false);
  const inputRef = useRef(null);

  const load = useCallback(async () => {
    const res = await proofStatus(taskId);
    if (!res.ok) { setStatus(null); return; }
    setStatus(res);
    const paths = (res.photos || []).map((p) => p.path);
    const u = await proofPhotoUrls(paths);
    setUrls(u.ok ? u.urls : {});
  }, [taskId]);

  useEffect(() => { load(); }, [load]);

  const act = proofActions(status);
  if (!act.show) return null;

  async function run(fn) {
    setBusy(true); setError("");
    const res = await fn();
    setBusy(false);
    if (!res.ok) { setError(res.error); return false; }
    await load();
    if (onChanged) onChanged();
    return true;
  }

  async function onPick(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    for (const f of files) {
      const ok = await run(() => uploadProofPhoto(taskId, f));
      if (!ok) break;
    }
  }

  const blockedBack = sendBackBlockedReason(backNote, busy);
  return (
    <section className="rounded-lg border p-3 space-y-3" aria-label="Proof photos">
      <div>
        <h4 className="text-sm font-semibold">Proof photos</h4>
        <p className="text-xs text-muted-foreground">{proofStateText(status)}</p>
        {status.review_note && status.status === "rework" && (
          <p className="text-sm text-amber-800 mt-1">Why it came back: {status.review_note}</p>
        )}
      </div>
      {(status.photos || []).length > 0 && (
        <ul className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {status.photos.map((p) => (
            <li key={p.id}>
              {urls[p.path]
                ? <a href={urls[p.path]} target="_blank" rel="noreferrer"><img src={urls[p.path]} alt="Proof of the finished repair" className="w-full h-28 object-cover rounded border" /></a>
                : <div className="w-full h-28 rounded border bg-muted" />}
            </li>
          ))}
        </ul>
      )}
      {act.upload && (
        <div>
          <Label htmlFor={`proof-photo-${taskId}`}>Add a photo (camera or your photos)</Label>
          {/* no capture attribute: the phone offers BOTH the camera and the photo library */}
          <input ref={inputRef} id={`proof-photo-${taskId}`} type="file" accept="image/*" multiple disabled={busy}
            className="block w-full text-sm" onChange={onPick} />
          <p className="text-xs text-muted-foreground mt-1">Never take a photo of a resident. Photos only.</p>
        </div>
      )}
      {act.submit && (
        <div className="space-y-2">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="What was done (optional)" />
          <Button className={BTN} disabled={busy} onClick={() => run(() => proofSubmit(taskId, note.trim() || null))}>
            {busy ? "Saving..." : "Submit for approval"}
          </Button>
        </div>
      )}
      {act.review && (
        <div className="space-y-2">
          {!sendingBack ? (
            <div className="flex gap-2 flex-wrap">
              <Button className={BTN} disabled={busy} onClick={() => run(() => proofReview(taskId, "approve"))}>Approve</Button>
              <Button className={BTN} variant="outline" disabled={busy} onClick={() => setSendingBack(true)}>Send back</Button>
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor={`proof-back-${taskId}`}>What needs fixing</Label>
              <Textarea id={`proof-back-${taskId}`} value={backNote} onChange={(e) => setBackNote(e.target.value)} rows={3} />
              {blockedBack && !busy && <p className="text-xs text-muted-foreground">{blockedBack}</p>}
              <div className="flex gap-2">
                <Button className={BTN} variant="outline" disabled={busy} onClick={() => setSendingBack(false)}>Cancel</Button>
                <Button className={BTN} disabled={!!blockedBack}
                  onClick={async () => { if (await run(() => proofReview(taskId, "send_back", backNote.trim()))) { setSendingBack(false); setBackNote(""); } }}>
                  Send it back
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
    </section>
  );
}
