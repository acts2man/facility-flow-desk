import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { PauseCircle } from "lucide-react";
import OverReasonPanel from "../OverReasonPanel";
import EvidenceFields from "./EvidenceFields";
import { OVER_REASON_CODES, trimReason } from "@/lib/overseerOverReason";
import { INTERRUPT_LABELS, interruptProblem, evidenceProblem, evidenceArgs, pauseLeftLabel } from "@/lib/visitLogic";

const EMPTY_EVIDENCE = { photoPath: null, skipReason: "", noPhoto: false };
const KIND_HELP = {
  pause: "Up to 60 minutes of pause does not count against your allowed time. Time past 60 minutes counts again.",
  stop: "You can stop once. Your clock stops and a make-up task is made for the next business day. Finish the visit from that task.",
};
const REASON_TEXT = {
  pause: { title: "Why are you pausing?", help: "Choose a reason and explain it." },
  stop: { title: "Why are you stopping?", help: "Choose a reason and explain it." },
};

/** Start a pause or a stop: kind, a reason (pick-list AND a typed explanation) and a photo or a typed "why no photo". */
export function StartInterruptionPanel({ walkthroughId, stopUsed = false, pauseLeftMs = null, busy = false, error = "", practice = false, onSubmit, onCancel }) {
  const [kind, setKind] = useState("pause");
  const [reason, setReason] = useState({ code: "", text: "" });
  const [evidence, setEvidence] = useState(EMPTY_EVIDENCE);
  // Practice stores nothing, so it asks for no photo and no "why no photo" (the reason is still asked, to practise it).
  const problem = interruptProblem({ kind, reason, evidence: practice ? { photoPath: "practice" } : evidence, stopUsed });
  // The same check with the photo taken as given: what else keeps the button grey (the reason, or a stop already used).
  const reasonBlock = interruptProblem({ kind, reason, evidence: { photoPath: "given" }, stopUsed });
  const t = REASON_TEXT[kind];
  return (
    <div data-testid="interrupt-panel" className="space-y-3 rounded-lg border-2 border-slate-300 p-3">
      <h3 className="font-semibold flex items-center gap-2"><PauseCircle className="h-5 w-5" /> Pause or stop this visit</h3>
      <div role="radiogroup" aria-label="Pause or stop" className="space-y-1">
        {["pause", "stop"].map((k) => {
          const off = k === "stop" && stopUsed;
          return (
            <label key={k} className={`flex items-center gap-2 text-sm min-h-[44px] ${off ? "opacity-50" : ""}`}>
              <input type="radio" name="interrupt-kind" value={k} checked={kind === k} disabled={busy || off} onChange={() => setKind(k)} />
              {INTERRUPT_LABELS[k]}{off ? " (already used)" : ""}
            </label>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{KIND_HELP[kind]}{kind === "pause" && pauseLeftMs != null ? ` ${pauseLeftLabel(pauseLeftMs)}.` : ""}</p>
      <OverReasonPanel value={reason} onChange={setReason} disabled={busy} title={t.title} help={t.help} ariaLabel={`Reason for your ${kind}`} />
      {practice ? (
        <p data-testid="interrupt-practice-note" className="text-xs text-amber-700">Practice: no photo is needed and nothing is stored.</p>
      ) : (
        <div className="space-y-1">
          <p className="text-sm font-medium">Photo at the front door or outside</p>
          <EvidenceFields idPrefix="interrupt-evidence" value={evidence} onChange={setEvidence} walkthroughId={walkthroughId} disabled={busy} />
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="h-12 flex-1" disabled={busy} onClick={onCancel}>Back to the visit</Button>
        <Button type="button" className="h-12 flex-1" disabled={busy || !!problem}
          onClick={() => onSubmit({ kind, reason: { code: reason.code, text: trimReason(reason.text) }, evidence: practice ? { photoPath: null, skipReason: null } : { ...evidenceArgs(evidence) } })}>
          {busy ? "Saving..." : kind === "stop" ? "Stop the visit" : "Pause the visit"}
        </Button>
      </div>
      {/* Why the button is grey. A missing photo / "why no photo" is already said under the photo, so only the other reasons are named here. */}
      {!busy && reasonBlock && <p data-testid="interrupt-blocked-reason" className="text-sm text-amber-900">{reasonBlock}</p>}
    </div>
  );
}

/** What she sees while a pause or stop is open: the state, and the way back (a photo or a typed "why no photo"). */
export function InterruptedScreen({ kind, walkthroughId, pauseLeftMs = null, practice = false, busy = false, error = "", onResume }) {
  const [evidence, setEvidence] = useState(EMPTY_EVIDENCE);
  const problem = practice ? null : evidenceProblem(evidence);
  const stopped = kind === "stop";
  return (
    <div data-testid="interrupted-screen" data-kind={kind} className="space-y-3 rounded-lg border-2 border-amber-400 bg-amber-50 p-3">
      <h3 className="font-semibold text-amber-900">{stopped ? "Visit stopped" : "Visit paused"}</h3>
      <p className="text-sm text-amber-900">
        {stopped
          ? "Your clock is stopped. Finish the visit from your make-up task, due the next business day."
          : "Your clock is paused. Resume when you are back."}
        {!stopped && pauseLeftMs != null ? ` ${pauseLeftLabel(pauseLeftMs)}.` : ""}
      </p>
      {stopped && practice && <p className="text-xs text-amber-900">In a real visit a make-up task is made for you now. Nothing is made in practice.</p>}
      {!practice && (
        <>
          <p className="text-sm font-medium">To resume, add a photo at the front door or outside</p>
          <EvidenceFields idPrefix="resume-evidence" value={evidence} onChange={setEvidence} walkthroughId={walkthroughId} disabled={busy} />
        </>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <Button type="button" className="h-12" disabled={busy || !!problem} onClick={() => onResume(practice ? { photoPath: null, skipReason: null } : evidenceArgs(evidence))}>{busy ? "Resuming..." : "Resume the visit"}</Button>
    </div>
  );
}

export { OVER_REASON_CODES };
