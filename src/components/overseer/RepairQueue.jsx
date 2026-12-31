import React, { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import MobileBottomSheet from "@/components/mobile/MobileBottomSheet";
import MaintenanceProofPanel from "@/components/overseer/MaintenanceProofPanel";
import { proofEnabled, proofReviewQueue } from "@/lib/maintenanceProofApi";
import { useIsMobile } from "@/hooks/use-mobile";
import { BLOCK_OUTSIDE_CLOSE, useDiscardGuard } from "@/components/common/DiscardGuard";
import useFormDraft, { useDraftUserId } from "@/hooks/useFormDraft";
import { draftKey, loadDraft } from "@/lib/formDraft";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  listRepairs, markOnIt, takeOver, closeRepair, setRepairPlan, getClosePhotoSetting, uploadClosingPhoto,
  listMembers, reassignRepair, askQuestion, listVendors, signPhotoPaths, signAttachmentUrls,
} from "@/lib/overseerMaintenanceApi";
import { FixedByChip, FixedByRow, RepairPhotoStrip, VendorWorkOrders } from "@/components/overseer/VendorRouting";
import { isMaintenanceRequest, jobPhotoKeys, repairHomeLabel } from "@/lib/vendorRouting";
import {
  closeBlockedReason, normalisePhotoSetting, onItChip, photoLabel, sortRepairs,
  reassignCandidates, canAskQuestion, questionChip, askBlockedReason,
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

// What was typed in a repair box is kept on this device as it is typed and comes back when the box is opened again.
// The box closes only with its X or Cancel (never a tap outside or Escape); if text was typed it first asks "Discard?".
function useRepairBoxDraft(scope, taskId, value, setValue, initial, onClose) {
  const uid = useDraftUserId();
  const key = draftKey([uid, scope, taskId]);
  const draft = useFormDraft(key, value, { enabled: true, initial, isDirty: (v, i) => (v?.text ?? "") !== (i?.text ?? "") });
  const [restored] = useState(() => loadDraft(key));
  useEffect(() => {
    if (restored && typeof restored.text === "string") setValue(restored.text);
  }, []);
  const guard = useDiscardGuard({
    dirty: (value?.text ?? "") !== (initial?.text ?? ""),
    onDiscard: () => { draft.clear(); onClose(); },
  });
  return { draft, guard };
}

function CloseDialog({ repair, setting, onClose, onDone }) {
  const [note, setNote] = useState("");
  const { draft: noteDraft, guard } = useRepairBoxDraft("repair-close", repair.task_id, { text: note }, setNote, { text: "" }, onClose);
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
    noteDraft.clear();
    onDone();
  }

  const onOpenChange = (o) => { if (!o && !busy) guard.requestClose(); };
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
  const cancelButton = <Button variant="outline" className={PHONE_BUTTON_44} onClick={guard.requestClose} disabled={busy}>Cancel</Button>;
  const closeButton = <Button className={PHONE_BUTTON_44} onClick={submit} disabled={!!blocked}>{busy ? "Saving..." : "Close repair"}</Button>;

  // Phone: a bottom sheet (thumb reach, keyboard-friendly). Desktop: the same dialog as before.
  if (isMobile) {
    return (
      <>
        <MobileBottomSheet
          open
          onOpenChange={onOpenChange}
          blockOutsideClose
          title="Close this repair"
          subtitle={subtitle}
          footer={<div className="flex w-full gap-3 [&>*]:flex-1">{cancelButton}{closeButton}</div>}
        >
          {body}
        </MobileBottomSheet>
        {guard.prompt}
      </>
    );
  }
  return (
    <>
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent {...BLOCK_OUTSIDE_CLOSE}>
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
      {guard.prompt}
    </>
  );
}

/** One small dialog (desktop) / bottom sheet (phone) shell shared by Reassign and Ask. */
function ActionDialog({ title, subtitle, onClose, busy, body, submitLabel, onSubmit, blocked, guard }) {
  const isMobile = useIsMobile();
  const requestClose = guard ? guard.requestClose : onClose;
  const onOpenChange = (o) => { if (!o && !busy) requestClose(); };
  const cancelButton = <Button variant="outline" className={PHONE_BUTTON_44} onClick={requestClose} disabled={busy}>Cancel</Button>;
  const submitButton = <Button className={PHONE_BUTTON_44} onClick={onSubmit} disabled={!!blocked}>{busy ? "Saving..." : submitLabel}</Button>;
  if (isMobile) {
    return (
      <>
        <MobileBottomSheet open onOpenChange={onOpenChange} blockOutsideClose title={title} subtitle={subtitle}
          footer={<div className="flex w-full gap-3 [&>*]:flex-1">{cancelButton}{submitButton}</div>}>
          {body}
        </MobileBottomSheet>
        {guard?.prompt}
      </>
    );
  }
  return (
    <>
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent {...BLOCK_OUTSIDE_CLOSE}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{subtitle}</DialogDescription>
          </DialogHeader>
          {body}
          <DialogFooter>{cancelButton}{submitButton}</DialogFooter>
        </DialogContent>
      </Dialog>
      {guard?.prompt}
    </>
  );
}

function ReassignDialog({ repair, members, onClose, onDone }) {
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const candidates = reassignCandidates(members, repair);

  async function submit() {
    setBusy(true);
    setError("");
    const res = await reassignRepair(repair.task_id, target);
    setBusy(false);
    if (!res.ok) { setError(res.error); return; }
    onDone();
  }

  const body = (
    <div className="space-y-3">
      <div>
        <Label htmlFor="reassign-target">Give this repair to</Label>
        <Select value={target} onValueChange={setTarget}>
          <SelectTrigger id="reassign-target"><SelectValue placeholder="Choose a Maintenance member" /></SelectTrigger>
          <SelectContent>
            {candidates.map((m) => (
              <SelectItem key={m.user_id} value={m.user_id}>{m.name || m.email}{m.is_primary ? " (Primary)" : ""}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {candidates.length === 0 && <p className="text-xs text-muted-foreground mt-1">There is no other active member to give it to.</p>}
      </div>
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
    </div>
  );
  return (
    <ActionDialog title="Reassign this repair" subtitle={`#${repair.home_number} ${repair.home_name}: ${repair.item_label}`}
      onClose={onClose} busy={busy} body={body} submitLabel="Reassign" onSubmit={submit} blocked={busy || !target} />
  );
}

function AskDialog({ repair, onClose, onDone }) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const blocked = askBlockedReason(question, busy);
  const { draft: questionDraft, guard } = useRepairBoxDraft("repair-ask", repair.task_id, { text: question }, setQuestion, { text: "" }, onClose);

  async function submit() {
    setBusy(true);
    setError("");
    const res = await askQuestion(repair.task_id, question.trim());
    setBusy(false);
    if (!res.ok) { setError(res.error); return; }
    questionDraft.clear();
    onDone();
  }

  const body = (
    <div className="space-y-3">
      <div>
        <Label htmlFor="repair-question">Your question for the person who reported this</Label>
        <Textarea id="repair-question" value={question} onChange={(e) => setQuestion(e.target.value)} rows={3} maxLength={1000} />
        <p className="text-xs text-muted-foreground mt-1">They get an alert and answer in the task comments. The repair stays open and stays with you.</p>
      </div>
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      {blocked && !busy && <p className="text-xs text-muted-foreground">{blocked}</p>}
    </div>
  );
  return (
    <ActionDialog title="Ask a question" subtitle={`#${repair.home_number} ${repair.home_name}: ${repair.item_label}`}
      onClose={onClose} guard={guard} busy={busy} body={body} submitLabel="Send question" onSubmit={submit} blocked={blocked} />
  );
}

// focusTaskId: the repair a "repair waiting for approval" alert named (?repair= on the care-home link). The page scrolls to it and outlines it;
// when it is on neither list (already approved, sent back, or not yours to see) the page says so instead of showing nothing.
const FOCUS_RING = "ring-2 ring-teal-500 ring-offset-1";
export const FOCUS_MISSING_TEXT = "That repair is not waiting for review any more. It may already be approved or sent back.";

export default function RepairQueue({ canAct = false, isLeadership = false, focusTaskId = null }) {
  const [status, setStatus] = useState("open");
  const [repairs, setRepairs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [setting, setSetting] = useState("optional");
  const [closing, setClosing] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [actionError, setActionError] = useState("");
  const [members, setMembers] = useState([]);
  const [reassigning, setReassigning] = useState(null);
  const [asking, setAsking] = useState(null);
  // Proof photos + approval (server switch maintenance_proof_enabled). Off or unavailable = the screen is exactly as before.
  const [proofOn, setProofOn] = useState(false);
  const [waiting, setWaiting] = useState([]);
  const [proofLoaded, setProofLoaded] = useState(false);
  const [focusMissing, setFocusMissing] = useState(false);
  // Vendor routing (who fixes it, work orders) and the walkthrough photos shown on each repair.
  const [vendors, setVendors] = useState([]);
  const [photoUrls, setPhotoUrls] = useState({});
  const [vendorRefresh, setVendorRefresh] = useState(0);

  const loadProof = useCallback(async () => {
    const en = await proofEnabled();
    const on = !!(en.ok && en.enabled);
    setProofOn(on);
    if (!on) { setWaiting([]); setProofLoaded(true); return; }
    const q = await proofReviewQueue();
    setWaiting(q.ok && Array.isArray(q.repairs) ? q.repairs : []);
    setProofLoaded(true);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await listRepairs(status);
    if (res.ok) { setRepairs(sortRepairs(res.repairs)); setError(""); }
    else { setRepairs([]); setError(res.error); }
    setLoading(false);
    setVendorRefresh((n) => n + 1);
    if (res.ok) {
      const paths = (res.repairs || []).flatMap((r) => [...(r.photo_paths || []), ...(r.closed_photo_path ? [r.closed_photo_path] : [])]);
      const attachments = (res.repairs || []).flatMap((r) => r.request_photo_urls || []);
      Promise.all([signPhotoPaths(paths), signAttachmentUrls(attachments)]).then(([a, b]) => setPhotoUrls({ ...a, ...b }));
    }
  }, [status]);

  useEffect(() => { load(); loadProof(); }, [load, loadProof]);

  // Scroll to the repair the link named once both lists have answered.
  useEffect(() => {
    if (!focusTaskId || loading || !proofLoaded) return;
    const el = document.getElementById(`repair-${focusTaskId}`);
    if (el) { el.scrollIntoView?.({ block: "center", behavior: "smooth" }); setFocusMissing(false); }
    else setFocusMissing(true);
  }, [focusTaskId, loading, proofLoaded, repairs, waiting]);

  useEffect(() => {
    if (!canAct) return;
    let alive = true;
    getClosePhotoSetting().then((r) => { if (alive && r.ok) setSetting(r.setting); });
    return () => { alive = false; };
  }, [canAct]);

  useEffect(() => {
    if (!canAct) return;
    let alive = true;
    listVendors().then((r) => { if (alive && r.ok) setVendors(r.vendors || []); });
    return () => { alive = false; };
  }, [canAct]);

  useEffect(() => {
    if (!isLeadership) return;
    let alive = true;
    listMembers().then((r) => { if (alive && r.ok) setMembers(r.members || []); });
    return () => { alive = false; };
  }, [isLeadership]);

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
      {focusMissing && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-300 rounded-lg p-2" role="status">{FOCUS_MISSING_TEXT}</p>}
      {loading && <p className="text-sm text-muted-foreground">Loading repairs...</p>}
      {!loading && error && <p className="text-sm text-muted-foreground">{error}</p>}
      {!loading && !error && repairs.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {status === "open" ? "No open repairs." : "No closed repairs."}
        </p>
      )}
      {proofOn && waiting.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">Waiting for your approval</h4>
          <ul className="space-y-2">
            {waiting.map((w) => (
              <li key={w.task_id} id={`repair-${w.task_id}`} className={`rounded-lg border border-amber-300 p-3 space-y-2 ${focusTaskId === w.task_id ? FOCUS_RING : ""}`}>
                <div className="font-medium">#{w.home_number} {w.home_name}: {w.item_label}</div>
                <div className="text-xs text-muted-foreground">Submitted by {w.assigned_name || "someone"} - {w.photo_count} photo{w.photo_count === 1 ? "" : "s"}</div>
                <MaintenanceProofPanel taskId={w.task_id} onChanged={() => { load(); loadProof(); }} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {canAct && status === "open" && <VendorWorkOrders refreshKey={vendorRefresh} onChanged={load} />}
      <ul className="space-y-2">
        {repairs.map((r) => {
          const request = isMaintenanceRequest(r);
          const chip = onItChip(r, fmtTime);
          const qChip = questionChip(r);
          const showAsk = !request && status === "open" && canAskQuestion(r, isLeadership);
          const showReassign = !request && status === "open" && isLeadership && r.status !== "submitted";
          return (
            <li key={r.task_id} id={`repair-${r.task_id}`} className={`rounded-lg border p-3 space-y-2 ${focusTaskId === r.task_id ? FOCUS_RING : ""}`}>
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div>
                  <div className="font-medium">{repairHomeLabel(r)}</div>
                  <div className="text-sm">{r.item_label}</div>
                </div>
                <div className="flex gap-1 flex-wrap">
                  {r.urgent && <Badge variant="destructive">Urgent</Badge>}
                  {request && <Badge variant="outline" data-testid="request-chip">Maintenance request</Badge>}
                  {!request && status === "open" && qChip && (
                    <Badge variant="outline" className={qChip.tone === "warn" ? "border-amber-400 bg-amber-50 text-amber-800" : "border-green-400 bg-green-50 text-green-800"}>
                      {qChip.label}
                    </Badge>
                  )}
                  {!request && status === "open" && (
                    <Badge variant="outline" className={chip.tone === "warn" ? "border-amber-400 bg-amber-50 text-amber-800" : "border-green-400 bg-green-50 text-green-800"}>
                      {chip.label}
                    </Badge>
                  )}
                  <FixedByChip repair={r} />
                </div>
              </div>
              {r.note && <p className="text-sm text-muted-foreground">{r.note}</p>}
              <RepairPhotoStrip paths={jobPhotoKeys(r)} closedPath={r.closed_photo_path} urls={photoUrls} />
              <div className="text-xs text-muted-foreground flex gap-3 flex-wrap">
                <span>Due {fmtDate(r.due_date)}</span>
                <span>Assigned to {r.assigned_name || "nobody yet"}</span>
                <span>{r.photo_count || 0} photo{r.photo_count === 1 ? "" : "s"}</span>
                {r.large_item && <span className="font-medium text-amber-800" data-testid="large-chip">Large item, due {fmtDate(r.large_due)}</span>}
                {r.plan && <span className="font-medium" data-testid="plan-chip">{r.plan === "buy_new" ? "Plan: buy new" : "Plan: fix"}</span>}
                {!request && status === "open" && (
                  <a
                    href={`/tasks?new=1&approval=1&category=repair&home=${encodeURIComponent(r.home_number ?? "")}&title=${encodeURIComponent(`Approve purchase for repair: ${r.item_label || "repair"}`.slice(0, 200))}`}
                    className="text-primary underline" data-testid="repair-ask-approval">Ask for purchase approval</a>
                )}
                {request && <a href={`/tasks?task=${r.task_id}`} className="text-primary underline" data-testid="request-open-task">Open task (close it there)</a>}
              </div>
              {canAct && status === "open" && r.status !== "submitted" && (
                <FixedByRow repair={r} vendors={vendors} onChanged={load} />
              )}
              {!request && canAct && status === "open" && (
                <div className="flex gap-2 flex-wrap items-center" data-testid="plan-row">
                  <Button size="sm" variant={r.large_item ? "default" : "outline"} className={PHONE_BUTTON_44} disabled={busyId === r.task_id}
                    onClick={() => act((id) => setRepairPlan(id, !r.large_item, r.plan), r.task_id)}>Large item (30 days)</Button>
                  <Button size="sm" variant={r.plan === "fix" ? "default" : "outline"} className={PHONE_BUTTON_44} disabled={busyId === r.task_id}
                    onClick={() => act((id) => setRepairPlan(id, r.large_item, "fix"), r.task_id)}>Fix it</Button>
                  <Button size="sm" variant={r.plan === "buy_new" ? "default" : "outline"} className={PHONE_BUTTON_44} disabled={busyId === r.task_id || !!r.purchase_task_id}
                    onClick={() => act((id) => setRepairPlan(id, r.large_item, "buy_new"), r.task_id)}>Buy new</Button>
                </div>
              )}
              {(showAsk || showReassign) && !(canAct && status === "open") && (
                <div className="flex gap-2 flex-wrap">
                  {showAsk && <Button size="sm" variant="outline" className={PHONE_BUTTON_44} onClick={() => setAsking(r)}>Ask a question</Button>}
                  {showReassign && <Button size="sm" variant="outline" className={PHONE_BUTTON_44} onClick={() => setReassigning(r)}>Reassign</Button>}
                </div>
              )}
              {!request && canAct && status === "open" && (
                <div className="flex gap-2 flex-wrap">
                  <Button size="sm" variant="outline" className={PHONE_BUTTON_44} disabled={busyId === r.task_id || !!r.on_it_at}
                    onClick={() => act(markOnIt, r.task_id)}>I'm on it</Button>
                  <Button size="sm" variant="outline" className={PHONE_BUTTON_44} disabled={busyId === r.task_id}
                    onClick={() => act(takeOver, r.task_id)}>Take over</Button>
                  {showAsk && <Button size="sm" variant="outline" className={PHONE_BUTTON_44} disabled={busyId === r.task_id} onClick={() => setAsking(r)}>Ask a question</Button>}
                  {showReassign && <Button size="sm" variant="outline" className={PHONE_BUTTON_44} disabled={busyId === r.task_id} onClick={() => setReassigning(r)}>Reassign</Button>}
                  {!(proofOn && r.mine) && (
                    <Button size="sm" className={PHONE_BUTTON_44} disabled={busyId === r.task_id} onClick={() => setClosing(r)}>Close</Button>
                  )}
                </div>
              )}
              {!request && proofOn && r.mine && status === "open" && r.status !== "submitted" && (
                <MaintenanceProofPanel taskId={r.task_id} onChanged={() => { load(); loadProof(); }} />
              )}
            </li>
          );
        })}
      </ul>
      {reassigning && (
        <ReassignDialog repair={reassigning} members={members} onClose={() => setReassigning(null)}
          onDone={() => { setReassigning(null); load(); }} />
      )}
      {asking && (
        <AskDialog repair={asking} onClose={() => setAsking(null)} onDone={() => { setAsking(null); load(); }} />
      )}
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
