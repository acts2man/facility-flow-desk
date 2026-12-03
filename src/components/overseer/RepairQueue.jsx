import React, { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import MobileBottomSheet from "@/components/mobile/MobileBottomSheet";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  listRepairs, markOnIt, takeOver, closeRepair, getClosePhotoSetting, uploadClosingPhoto,
} from "@/lib/overseerMaintenanceApi";
import {
  closeBlockedReason, normalisePhotoSetting, onItChip, photoLabel, sortRepairs,
} from "@/lib/overseerMaintenanceLogic";

/** Phone-only (below 768px) minimum button height; `max-md:` leaves desktop exactly as it was. */
export const PHONE_BUTTON_44 = "max-md:min-h-[44px]";

function fmtTime(iso) {
  try {
    return new Date(iso).toLocaleString("en-US", {
      timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    });
  } catch {
    return String(iso);
  }
}

function fmtDate(d) {
  if (!d) return "No due date";
  const [y, m, day] = String(d).slice(0, 10).split("-").map(Number);
  if (!y) return String(d);
  return new Date(y, m - 1, day).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function CloseDialog({ repair, setting, onClose, onDone }) {
  const [note, setNote] = useState("");
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isMobile = useIsMobile();
  const required = normalisePhotoSetting(setting) === "required";
  const blocked = closeBlockedReason({ setting, hasPhoto: !!file, note, busy });

  async function submit() {
    setBusy(true);
    setError("");
    let path = null;
    if (file) {
      const up = await uploadClosingPhoto(repair.task_id, file);
      if (!up.ok) { setError(up.error); setBusy(false); return; }
      path = up.path;
    }
    const res = await closeRepair(repair.task_id, note.trim(), path);
    setBusy(false);
    if (!res.ok) { setError(res.error); return; }
    onDone();
  }

  const onOpenChange = (o) => { if (!o && !busy) onClose(); };
  const subtitle = `#${repair.home_number} ${repair.home_name}: ${repair.item_label}`;
  const body = (
        <div className="space-y-3">
          <div>
            <Label htmlFor="repair-note">What was done</Label>
            <Textarea id="repair-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
          </div>
          <div>
            <Label htmlFor="repair-photo">{photoLabel(setting)}</Label>
            <input
              id="repair-photo" type="file" accept="image/jpeg,image/png,image/webp" capture="environment"
              className="block w-full text-sm" onChange={(e) => setFile(e.target.files?.[0] || null)}
            />
            <p className="text-xs text-muted-foreground mt-1">Never take a photo of a resident.</p>
            {required && !file && (
              <p className="text-xs text-amber-700 mt-1">A photo is required to close a repair right now.</p>
            )}
          </div>
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
          {blocked && !busy && <p className="text-xs text-muted-foreground">{blocked}</p>}
        </div>
  );
  const cancelButton = <Button variant="outline" className={PHONE_BUTTON_44} onClick={onClose} disabled={busy}>Cancel</Button>;
  const closeButton = <Button className={PHONE_BUTTON_44} onClick={submit} disabled={!!blocked}>{busy ? "Saving..." : "Close repair"}</Button>;

  // Phone: a bottom sheet (thumb reach, keyboard-friendly). Desktop: the same dialog as before.
  if (isMobile) {
    return (
      <MobileBottomSheet
        open
        onOpenChange={onOpenChange}
        title="Close this repair"
        subtitle={subtitle}
        footer={<div className="flex w-full gap-3 [&>*]:flex-1">{cancelButton}{closeButton}</div>}
      >
        {body}
      </MobileBottomSheet>
    );
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Close this repair</DialogTitle>
          <DialogDescription>
            #{repair.home_number} {repair.home_name}: {repair.item_label}
          </DialogDescription>
        </DialogHeader>
        {body}
        <DialogFooter>
          {cancelButton}
          {closeButton}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function RepairQueue({ canAct = false }) {
  const [status, setStatus] = useState("open");
  const [repairs, setRepairs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [setting, setSetting] = useState("optional");
  const [closing, setClosing] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [actionError, setActionError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    const res = await listRepairs(status);
    if (res.ok) { setRepairs(sortRepairs(res.repairs)); setError(""); }
    else { setRepairs([]); setError(res.error); }
    setLoading(false);
  }, [status]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!canAct) return;
    let alive = true;
    getClosePhotoSetting().then((r) => { if (alive && r.ok) setSetting(r.setting); });
    return () => { alive = false; };
  }, [canAct]);

  async function act(fn, id) {
    setBusyId(id);
    setActionError("");
    const res = await fn(id);
    setBusyId(null);
    if (!res.ok) setActionError(res.error);
    await load();
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="text-base font-semibold">Repairs</h3>
        <div className="flex gap-1">
          {["open", "closed"].map((s) => (
            <Button key={s} size="sm" className={PHONE_BUTTON_44} variant={status === s ? "default" : "outline"} onClick={() => setStatus(s)}>
              {s === "open" ? "Open" : "Closed"}
            </Button>
          ))}
        </div>
      </div>
      {!canAct && (
        <p className="text-sm text-muted-foreground">
          You can see every repair; only the Maintenance group can act on them.
        </p>
      )}
      {actionError && <p className="text-sm text-red-600" role="alert">{actionError}</p>}
      {loading && <p className="text-sm text-muted-foreground">Loading repairs...</p>}
      {!loading && error && <p className="text-sm text-muted-foreground">{error}</p>}
      {!loading && !error && repairs.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {status === "open" ? "No open repairs." : "No closed repairs."}
        </p>
      )}
      <ul className="space-y-2">
        {repairs.map((r) => {
          const chip = onItChip(r, fmtTime);
          return (
            <li key={r.task_id} className="rounded-lg border p-3 space-y-2">
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div>
                  <div className="font-medium">#{r.home_number} {r.home_name}</div>
                  <div className="text-sm">{r.item_label}</div>
                </div>
                <div className="flex gap-1 flex-wrap">
                  {r.urgent && <Badge variant="destructive">Urgent</Badge>}
                  {status === "open" && (
                    <Badge variant="outline" className={chip.tone === "warn" ? "border-amber-400 bg-amber-50 text-amber-800" : "border-green-400 bg-green-50 text-green-800"}>
                      {chip.label}
                    </Badge>
                  )}
                </div>
              </div>
              {r.note && <p className="text-sm text-muted-foreground">{r.note}</p>}
              <div className="text-xs text-muted-foreground flex gap-3 flex-wrap">
                <span>Due {fmtDate(r.due_date)}</span>
                <span>Assigned to {r.assigned_name || "nobody yet"}</span>
                <span>{r.photo_count || 0} photo{r.photo_count === 1 ? "" : "s"}</span>
              </div>
              {canAct && status === "open" && (
                <div className="flex gap-2 flex-wrap">
                  <Button size="sm" variant="outline" className={PHONE_BUTTON_44} disabled={busyId === r.task_id || !!r.on_it_at}
                    onClick={() => act(markOnIt, r.task_id)}>I'm on it</Button>
                  <Button size="sm" variant="outline" className={PHONE_BUTTON_44} disabled={busyId === r.task_id}
                    onClick={() => act(takeOver, r.task_id)}>Take over</Button>
                  <Button size="sm" className={PHONE_BUTTON_44} disabled={busyId === r.task_id} onClick={() => setClosing(r)}>Close</Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {closing && (
        <CloseDialog
          repair={closing} setting={setting}
          onClose={() => setClosing(null)}
          onDone={() => { setClosing(null); load(); }}
        />
      )}
    </section>
  );
}
