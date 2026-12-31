import React, { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Check, ChevronRight, Phone, Mail, User, Clock, AlertTriangle, Loader2, PlusCircle,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { telHref } from "@/lib/telHref";
import { emailError, EMAIL_ERROR_MESSAGE } from "@/lib/emailValidation";
import { useMcLtTrack, mcLtTrackQueryKey } from "@/hooks/useMcLtTrack";
import { useUserNamesById } from "@/hooks/useUserNamesById";
import MasterCareReferralBlock from "@/components/leads/MasterCareReferralBlock";
import MasterCareEligibilityBlock from "@/components/leads/MasterCareEligibilityBlock";
import { useLeadDocuments } from "@/hooks/useLeadDocuments";
import { hasEligibilityProof } from "@/lib/mcEligibilityProof";
import MasterCareWrapBlock from "@/components/leads/MasterCareWrapBlock";
import NavigatorUpdateButton from "@/components/leads/NavigatorUpdateButton";
import {
  startTrack, advanceStage, previewAdvance, recordNavigator, logAttempt, recordDecision,
} from "@/lib/mcLongTermTrackApi";
import {
  advanceOption, decisionStates, navigatorStageReached, savedNavigator, wrapTurnaround,
  stepperRows, eventHeading, explainTrackError, whoWhen, formatPacificStamp,
} from "@/lib/mcLongTermTrackView";

// ─────────────────────────────────────────────────────────────────────────────
// MasterCare Long-Term track — the card on the lead page (PR 2).
//
// SHOWN ONLY WHEN BOTH ARE TRUE, and the caller decides both:
//   • the lead's PRIMARY PAYER is MasterCare Long-Term (isMCLongTermLead), and
//   • the signed-in user's PRIMARY functional role is one of the five
//     (canUseMcLtTrack).
// LeadDetail passes `enabled`; with it false this file renders null and makes
// no request, so a Recuperative lead, a private-pay lead and anyone outside
// those roles see exactly what they see today.
//
// IT NEVER TOUCHES lead.status. The track runs alongside the ordinary pipeline
// stage; this card has no path that writes the lead row.
//
// EVERY WRITE GOES THROUGH THE SIX RPCs in src/lib/mcLongTermTrackApi.js, each
// of which runs its own dry run first, so a refusal is raised before anything
// is written and the person sees the database's own sentence (never a code).
// The database is the authority; the disabled states here are courtesy.
//
// The view is exported separately from the data wiring so each state can be
// server-rendered in a test with plain props.
// ─────────────────────────────────────────────────────────────────────────────

const STEP_DOT = {
  done: "bg-emerald-500 text-white border-emerald-500",
  current: "bg-teal-600 text-white border-teal-600",
  ahead: "bg-muted text-muted-foreground border-border",
};

function Stepper({ track, names }) {
  const rows = stepperRows(track);
  return (
    <ol className="space-y-2">
      {rows.map((row, i) => {
        const stamp = whoWhen(row.stampedBy, row.stampedAt, names);
        return (
          <li key={row.value} className="flex items-start gap-2.5">
            <span
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-bold ${STEP_DOT[row.state]}`}
            >
              {row.state === "done" ? <Check className="h-3 w-3" /> : i + 1}
            </span>
            <div className="min-w-0">
              <p className={`text-sm ${row.state === "current" ? "font-semibold text-foreground" : "text-foreground"}`}>
                {row.label}
                {row.state === "current" && (
                  <Badge className="ml-2 border-0 bg-teal-100 text-teal-800 text-[10px]">Current</Badge>
                )}
              </p>
              {stamp ? (
                <p className="text-xs text-muted-foreground">{row.stampLabel}: {stamp}</p>
              ) : (
                <p className="text-xs text-muted-foreground/70">{row.stampLabel}: not yet</p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function NavigatorBlock({ track, names, pending, onSave }) {
  const saved = savedNavigator(track);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", email: "" });
  const [formError, setFormError] = useState(null);

  if (!navigatorStageReached(track)) {
    return (
      <p className="text-xs text-muted-foreground">
        The MasterCare Care Navigator is recorded at the Submit Wrap Packet stage.
      </p>
    );
  }

  const openEditor = () => {
    setForm({ name: saved?.name || "", phone: saved?.phone || "", email: saved?.email || "" });
    setFormError(null);
    setOpen(true);
  };

  const submit = () => {
    if (!form.name.trim()) { setFormError("Enter the Navigator's name."); return; }
    const bad = emailError(form.email);
    if (bad) { setFormError(EMAIL_ERROR_MESSAGE); return; }
    setFormError(null);
    onSave({ name: form.name.trim(), phone: form.phone.trim(), email: form.email.trim() });
    setOpen(false);
  };

  return (
    <div className="rounded-lg border border-teal-200 bg-teal-50/60 px-3 py-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wide text-teal-900">MasterCare Care Navigator</p>
        {!open && (
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-teal-700" onClick={openEditor}>
            {saved ? "Edit" : "Add"}
          </Button>
        )}
      </div>

      {saved && !open && (
        <div className="space-y-1 text-sm">
          <p className="flex items-center gap-1.5 font-medium text-foreground">
            <User className="h-3.5 w-3.5 text-muted-foreground" />{saved.name}
          </p>
          {saved.phone && (
            <p className="flex items-center gap-1.5">
              <Phone className="h-3.5 w-3.5 text-muted-foreground" />
              <a href={telHref(saved.phone)} className="font-medium text-teal-800 underline underline-offset-2">
                {saved.phone}
              </a>
            </p>
          )}
          {saved.email && (
            <p className="flex items-center gap-1.5">
              <Mail className="h-3.5 w-3.5 text-muted-foreground" />
              <a href={`mailto:${saved.email}`} className="break-all font-medium text-teal-800 underline underline-offset-2">
                {saved.email}
              </a>
            </p>
          )}
          {saved.knownAt && (
            <p className="text-xs text-muted-foreground">Known since {formatPacificStamp(saved.knownAt)}</p>
          )}
        </div>
      )}

      {!saved && !open && (
        <p className="text-xs italic text-teal-700">
          No Navigator on file yet — keep following up until MasterCare names one.
        </p>
      )}

      {open && (
        <div className="space-y-2">
          <div>
            <Label className="text-xs">Name *</Label>
            <Input
              className="mt-1"
              value={form.name}
              placeholder="Full name"
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>
          <div>
            <Label className="text-xs">Phone</Label>
            <Input
              type="tel" inputMode="tel" className="mt-1" value={form.phone} placeholder="(916) 555-1234"
              onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
            />
          </div>
          <div>
            <Label className="text-xs">Email</Label>
            <Input
              type="email" className="mt-1" value={form.email} placeholder="navigator@mastercareplan.com"
              onChange={(e) => { setForm((f) => ({ ...f, email: e.target.value })); setFormError(null); }}
            />
          </div>
          {formError && <p className="text-xs text-red-600">{formError}</p>}
          <div className="flex gap-2">
            <Button size="sm" onClick={submit} disabled={pending}>
              {pending ? "Saving..." : "Save Navigator"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function AttemptBox({ pending, onLog }) {
  const [note, setNote] = useState("");
  const [localError, setLocalError] = useState(null);
  const submit = () => {
    if (!note.trim()) { setLocalError("Say what the attempt was — who you contacted and what happened."); return; }
    setLocalError(null);
    onLog(note.trim());
    setNote("");
  };
  return (
    <div>
      <Label className="text-xs">Log a follow-up attempt</Label>
      <Textarea
        className="mt-1 text-sm"
        rows={2}
        value={note}
        placeholder="Called the MasterCare line, left a voicemail for the Navigator."
        onChange={(e) => { setNote(e.target.value); setLocalError(null); }}
      />
      {localError && <p className="mt-1 text-xs text-red-600">{localError}</p>}
      <Button size="sm" variant="outline" className="mt-2" onClick={submit} disabled={pending}>
        <PlusCircle className="mr-1.5 h-3.5 w-3.5" />
        {pending ? "Logging..." : "Log attempt"}
      </Button>
    </div>
  );
}

/**
 * The card's markup for a given track. Pure props — no fetching — so every
 * state is server-renderable in a test.
 */
export function MasterCareLongTermTrackView({
  exists, track, events = [], names = new Map(),
  isLoading = false, loadError = null, actionError = null, pending = null,
  confirmAdvance = null,
  eligibilitySlot = null,
  referralSlot = null,
  wrapSlot = null,
  navigatorUpdateSlot = null,
  onStart, onRequestAdvance, onCancelAdvance, onConfirmAdvance,
  onSaveNavigator, onLogAttempt, onDecision,
  preAssessmentDone,
  eligibilityProofDone,
}) {
  const shell = (body) => (
    <Card className="mt-4 border-teal-200 bg-teal-50/30">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-sm font-semibold text-teal-900">MasterCare Long-Term</CardTitle>
          {exists && track?.stage_label && (
            <Badge className="border-0 bg-teal-100 text-teal-800">{track.stage_label}</Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">{body}</CardContent>
    </Card>
  );

  if (isLoading) {
    return shell(
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />Loading the track...
      </p>,
    );
  }

  if (loadError) {
    return shell(
      <p className="flex items-start gap-2 text-sm text-red-700">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{explainTrackError(loadError)}
      </p>,
    );
  }

  // ── (a) no track yet: the pre-assessment starts it (auto-start below); Start button only after it ──
  if (!exists) {
    return shell(
      <>
        <p className="text-sm text-muted-foreground">
          This lead&apos;s primary payer is MasterCare Long-Term, so it goes through four extra
          steps before placement: verify Anthem is active, submit the referral packet, submit the
          Wrap packet and capture the Navigator, then approval.
        </p>
        {actionError && <p className="text-sm text-red-700">{actionError}</p>}
        {preAssessmentDone ? (
          <Button size="sm" onClick={onStart} disabled={pending === "start"}>
            {pending === "start" ? "Starting..." : "Start MasterCare Long-Term track"}
          </Button>
        ) : (
          <p data-testid="mc-lt-start-after-pre" className="text-sm font-medium text-foreground">
            Complete the pre-assessment first. The track starts by itself when the pre-assessment is saved.
          </p>
        )}
      </>,
    );
  }

  // ── (b) the track exists ──────────────────────────────────────────────────
  const advance = advanceOption(track, { preAssessmentDone, eligibilityProofDone });
  const decisions = decisionStates(track);
  const wrapApprovedHere = track?.stage === "wrap_packet"
    ? decisions.find((d) => d.kind === "wrap_approved" && !d.recordedAt) || null
    : null;
  const turnaround = wrapTurnaround(track);

  return shell(
    <>
      <Stepper track={track} names={names} />

      {turnaround && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Clock className="h-3.5 w-3.5" />
          {turnaround.pending
            ? `Wrap packet submitted ${turnaround.submittedOn} — ${turnaround.days} day${turnaround.days === 1 ? "" : "s"} waiting for MasterCare`
            : `Wrap packet: submitted ${turnaround.submittedOn}, approved ${turnaround.approvedOn} — ${turnaround.days} day${turnaround.days === 1 ? "" : "s"}`}
        </p>
      )}

      {actionError && (
        <p className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{actionError}
        </p>
      )}

      {/* decisions — either Resident Services or placement may record any of them */}
      <div className="space-y-2">
        {decisions.map((d) => (
          <div key={d.kind} className="flex flex-wrap items-center gap-2">
            {d.recordedAt ? (
              <p className="text-sm text-foreground">
                <Check className="mr-1 inline h-3.5 w-3.5 text-emerald-600" />
                <span className="font-medium">{d.label}</span>
                {" — "}
                <span className="text-muted-foreground">{whoWhen(d.recordedBy, d.recordedAt, names) || "recorded"}</span>
              </p>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!d.allowed || pending === `decision:${d.kind}`}
                  onClick={() => onDecision(d.kind)}
                >
                  {pending === `decision:${d.kind}` ? "Recording..." : d.label}
                </Button>
                {d.reason && <span className="text-xs text-muted-foreground">{d.reason}</span>}
              </>
            )}
          </div>
        ))}
      </div>

      {/* the Availity screenshot (stage-gated inside the block) */}
      {eligibilitySlot}

      {/* the referral document, the send and its log (stage-gated inside the block) */}
      {referralSlot}

      {/* the Wrap packet uploads, the MasterCare Score check-off, the send and its log (stage-gated inside the block) */}
      {wrapSlot}

      <NavigatorBlock
        track={track}
        names={names}
        pending={pending === "navigator"}
        onSave={onSaveNavigator}
      />

      {/* after the Wrap packet is submitted: email the Navigator for an update (owner, 2026-12-28) */}
      {navigatorUpdateSlot}

      {/* one forward move, with a confirm step */}
      {advance && !confirmAdvance && (
        <div className="flex flex-wrap items-center gap-2">
          {/* Owner 2026-12-28: "Wrap approved" can be pressed here as well as at the top, right where it is needed. */}
          {wrapApprovedHere && (
            <Button
              size="sm" variant="outline"
              disabled={!wrapApprovedHere.allowed || pending === "decision:wrap_approved"}
              onClick={() => onDecision("wrap_approved")}
            >
              {pending === "decision:wrap_approved" ? "Recording..." : "Wrap approved"}
            </Button>
          )}
          <Button size="sm" disabled={!advance.allowed} onClick={onRequestAdvance}>
            {advance.label}<ChevronRight className="ml-1 h-3.5 w-3.5" />
          </Button>
          {advance.reason && <span className="text-xs text-muted-foreground">{advance.reason}</span>}
        </div>
      )}

      {confirmAdvance && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5">
          {confirmAdvance.error ? (
            <p className="text-sm text-red-700">{confirmAdvance.error}</p>
          ) : (
            <p className="text-sm text-amber-900">
              Move this track to <strong>{confirmAdvance.toLabel}</strong>? The track only moves
              forward, so this cannot be undone from here.
            </p>
          )}
          <div className="mt-2 flex gap-2">
            {!confirmAdvance.error && (
              <Button size="sm" onClick={onConfirmAdvance} disabled={pending === "advance"}>
                {pending === "advance" ? "Moving..." : `Yes, move to ${confirmAdvance.toLabel}`}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={onCancelAdvance}>
              {confirmAdvance.error ? "Close" : "Cancel"}
            </Button>
          </div>
        </div>
      )}

      <AttemptBox pending={pending === "attempt"} onLog={onLogAttempt} />

      {/* timeline, newest first (the RPC already orders it) */}
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Activity ({events.length})
        </p>
        {events.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nothing logged yet.</p>
        ) : (
          <ol className="space-y-1.5">
            {events.map((e) => (
              <li key={e.id} className="border-b border-border pb-1.5 last:border-0">
                <p className="text-sm text-foreground">
                  <span className="font-medium">{eventHeading(e)}</span>
                  {e.notes ? <span className="text-muted-foreground"> — {e.notes}</span> : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  {whoWhen(e.actor_user_id, e.created_at, names) || ""}
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </>,
  );
}

/**
 * The card as the lead page mounts it. `enabled` carries BOTH gates (payer and
 * role) and is computed by the caller; false renders nothing and fetches
 * nothing.
 */
export default function MasterCareLongTermCard({ leadId, enabled, preAssessmentDone }) {
  const qc = useQueryClient();
  // `enabled` is passed to BOTH reads. useUserNamesById reads user_profile, so
  // without the gate this card would fire that select on every lead page —
  // including Recuperative and private-pay leads, where it renders nothing.
  const names = useUserNamesById(enabled);
  const { exists, track, events, isLoading, error } = useMcLtTrack(leadId, enabled);
  // The Availity screenshot gate. Read only when the card is enabled (null id = no request), and
  // shared with MasterCareEligibilityBlock through the same ["lead-docs", leadId] cache key.
  const { documents: leadDocs, isLoading: docsLoading } = useLeadDocuments(enabled ? leadId : null);
  const eligibilityProofDone = docsLoading ? undefined : hasEligibilityProof(leadDocs);
  const [actionError, setActionError] = useState(null);
  const [confirm, setConfirm] = useState(null);

  const refresh = () => qc.invalidateQueries({ queryKey: mcLtTrackQueryKey(leadId) });

  // One mutation per action, so the busy state is per button and every failure
  // shows the RPC's own sentence.
  const startM = useMutationFor(() => startTrack(leadId), { onDone: refresh, setActionError });
  const advanceM = useMutationFor((toStage) => advanceStage(leadId, toStage), {
    onDone: () => { setConfirm(null); refresh(); },
    setActionError,
  });
  const navigatorM = useMutationFor((v) => recordNavigator({ leadId, ...v }), { onDone: refresh, setActionError });
  const attemptM = useMutationFor((note) => logAttempt(leadId, note), { onDone: refresh, setActionError });
  const decisionM = useMutationFor((kind) => recordDecision(leadId, kind), { onDone: refresh, setActionError });
  const previewM = useMutationFor((toStage) => previewAdvance(leadId, toStage), { setActionError: () => {} });

  // Owner rule 2026-12-18: a finished pre-assessment starts the track by itself (the start RPC is idempotent).
  // Tried once per page load; a refusal shows in the card's normal error line and the manual Start button stays.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!enabled || isLoading || error || exists || !preAssessmentDone || autoStarted.current) return;
    autoStarted.current = true;
    startM.mutate();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, isLoading, error, exists, preAssessmentDone]);

  if (!enabled) return null;

  const advance = advanceOption(track, { preAssessmentDone, eligibilityProofDone });

  const pending =
    (startM.isPending && "start") ||
    (advanceM.isPending && "advance") ||
    (navigatorM.isPending && "navigator") ||
    (attemptM.isPending && "attempt") ||
    (decisionM.isPending && `decision:${decisionM.variables}`) ||
    null;

  // Ask the database what the move WOULD do before showing the confirm, so a
  // refusal appears in the confirm box instead of after the click.
  const requestAdvance = async () => {
    if (!advance) return;
    setActionError(null);
    try {
      await previewM.mutateAsync(advance.toStage);
      setConfirm({ toStage: advance.toStage, toLabel: advance.toLabel, error: null });
    } catch (e) {
      setConfirm({ toStage: advance.toStage, toLabel: advance.toLabel, error: explainTrackError(e) });
    }
  };

  return (
    <MasterCareLongTermTrackView
      exists={exists}
      track={track}
      events={events}
      names={names}
      isLoading={isLoading}
      loadError={error}
      actionError={actionError}
      pending={pending}
      confirmAdvance={confirm}
      eligibilitySlot={exists ? <MasterCareEligibilityBlock leadId={leadId} track={track} /> : null}
      referralSlot={exists ? <MasterCareReferralBlock leadId={leadId} track={track} names={names} /> : null}
      wrapSlot={exists ? <MasterCareWrapBlock leadId={leadId} track={track} names={names} /> : null}
      navigatorUpdateSlot={exists ? <NavigatorUpdateButton leadId={leadId} track={track} /> : null}
      onStart={() => startM.mutate()}
      onRequestAdvance={requestAdvance}
      onCancelAdvance={() => setConfirm(null)}
      onConfirmAdvance={() => confirm && advanceM.mutate(confirm.toStage)}
      onSaveNavigator={(v) => navigatorM.mutate(v)}
      onLogAttempt={(note) => attemptM.mutate(note)}
      onDecision={(kind) => decisionM.mutate(kind)}
      preAssessmentDone={preAssessmentDone}
      eligibilityProofDone={eligibilityProofDone}
    />
  );
}

/** One mutation with the shared error handling. */
function useMutationFor(fn, { onDone, setActionError }) {
  return useMutation({
    mutationFn: fn,
    onMutate: () => setActionError?.(null),
    onSuccess: () => onDone?.(),
    onError: (e) => setActionError?.(explainTrackError(e)),
  });
}
