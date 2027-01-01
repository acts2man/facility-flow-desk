import React, { useState } from "react";
import { Check, AlertTriangle, X, Minus, Lightbulb } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import PhotoCapture from "../PhotoCapture";
import MaintenanceRoutePicker from "../MaintenanceRoutePicker";
import PurchaseApprovalButton from "../PurchaseApprovalButton";
import { STATUS_LABELS, showsRouteChoice, pickedRoute, statusPatch } from "@/lib/overseerWalkthroughLogic";
import { itemBlocker, photoButtonLabel, photoRequired, PROBLEM_STATUSES } from "@/lib/walkthroughAnswers";
import { C } from "./MapTheme";

const OPTIONS = [
  { status: "met", Icon: Check, on: { background: C.green, borderColor: C.green, color: "#FFFFFF" } },
  { status: "needs_attention", Icon: AlertTriangle, on: { background: C.amber, borderColor: "#B45309", color: "#451A03" } },
  { status: "not_met", Icon: X, on: { background: C.red, borderColor: C.red, color: "#FFFFFF" } },
  { status: "na", Icon: Minus, on: { background: C.slate, borderColor: C.slate, color: "#FFFFFF" } },
];

/**
 * One question of an ordinary section, as a card (Option B). The four answers are big buttons; Needs attention and Not met
 * open "What did you see?", the photo, the repair choice and "Unsafe right now?". A photo the item always needs is asked for
 * under any answer but N/A, exactly as before (photoRequired()).
 * Props: item, answer, index (1-based), total, walkthroughId, onChange(patch), isNext (the first open question).
 */
export default function QuestionCard({ item, answer = {}, index, total, walkthroughId, onChange, isNext = false }) {
  const status = answer.status;
  const problem = PROBLEM_STATUSES.includes(status);
  const hasHint = !!(item.looks_like || item.check_text || item.then_text);
  const [hintOpen, setHintOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const blocker = itemBlocker(item, answer);
  const showPhoto = problem || photoRequired(item, answer) || (answer.photo_paths || []).length > 0;
  const border = problem ? { border: "2px solid #D97706" } : isNext ? { border: `2px solid ${C.navySoft}`, boxShadow: "0 0 0 4px rgba(31,58,95,.10)" } : { border: "1px solid #D6DCE4" };
  const pick = (s) => {
    const patch = statusPatch(item, answer, s);
    if (!PROBLEM_STATUSES.includes(s) && answer.urgent) patch.urgent = false; // "Unsafe right now" only goes with a problem
    onChange(patch);
  };
  return (
    <article data-item-id={item.id} className="rounded-[18px] bg-white px-4 pt-[18px] pb-4 flex flex-col gap-[14px]" style={border}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-extrabold uppercase tracking-[.05em]" style={{ color: isNext ? C.navySoft : "#64748B" }}>
          {isNext ? "Up next · " : ""}Question {index} of {total}
        </span>
        {hasHint && (
          <button
            type="button"
            data-testid="hint-button"
            aria-expanded={hintOpen}
            onClick={() => setHintOpen((o) => !o)}
            className="min-h-9 rounded-full px-3 flex items-center gap-1.5 text-[13px] font-bold"
            style={{ border: "1.5px solid #E0B341", background: "#FFFBEB", color: "#92400E" }}
          >
            <Lightbulb className="h-[15px] w-[15px]" aria-hidden="true" />Hint
          </button>
        )}
      </div>
      <h3 className="m-0 text-xl leading-snug font-bold text-slate-900">{item.label}</h3>
      {hintOpen && hasHint && (
        <div className="rounded-xl p-3 text-sm space-y-1" style={{ background: "#FFFBEB", border: "1px solid #F3D48A" }}>
          {item.looks_like && <p><span className="font-semibold">Looks like:</span> {item.looks_like}</p>}
          {item.check_text && <p><span className="font-semibold">Check:</span> {item.check_text}</p>}
          {item.then_text && <p><span className="font-semibold">Then:</span> {item.then_text}</p>}
        </div>
      )}
      <div className="grid grid-cols-4 gap-1.5">
        {OPTIONS.map(({ status: s, Icon, on }) => (
          <button
            key={s}
            type="button"
            aria-pressed={status === s}
            onClick={() => pick(s)}
            className="flex flex-col items-center justify-center gap-1 min-h-[62px] px-1 py-1.5 rounded-xl text-xs font-bold leading-tight text-center"
            style={status === s ? { border: "1.5px solid", ...on } : { border: "1.5px solid #94A3B8", background: "#FFFFFF", color: "#1E293B" }}
          >
            <Icon className="h-[22px] w-[22px]" aria-hidden="true" />{STATUS_LABELS[s]}
          </button>
        ))}
      </div>

      {problem && (
        <div className="flex flex-col gap-[10px] rounded-xl p-3" style={{ background: "#FFFBEB", border: "1px solid #F3D48A" }}>
          <label className="flex flex-col gap-1.5 text-[13px] font-bold text-slate-700">What did you see?
            <Textarea rows={2} value={answer.note || ""} onChange={(e) => onChange({ note: e.target.value })} placeholder="What needs to be fixed, and where (e.g. wall painting needed)" className="text-[15px] font-normal bg-white" />
          </label>
          {showsRouteChoice(item, answer) && (
            <MaintenanceRoutePicker value={pickedRoute(answer)} onChange={(route) => onChange({ maintenance_route: route })} />
          )}
          <label className="flex items-center gap-2 min-h-[46px] rounded-[10px] px-3 text-[13px] font-bold" style={{ border: "1.5px solid #FCA5A5", background: "#FEF2F2", color: "#991B1B" }}>
            <input type="checkbox" className="h-5 w-5" checked={!!answer.urgent} onChange={(e) => onChange({ urgent: e.target.checked })} />
            Unsafe right now?
          </label>
          <PurchaseApprovalButton item={item} answer={answer} isRepairItem={showsRouteChoice(item, answer)} />
        </div>
      )}
      {!problem && status && (answer.note || noteOpen ? (
        <Textarea rows={2} value={answer.note || ""} onChange={(e) => onChange({ note: e.target.value })} placeholder="Note (optional)" className="text-[15px]" />
      ) : (
        <button type="button" onClick={() => setNoteOpen(true)} className="self-start text-[13px] font-semibold underline" style={{ color: C.navySoft }}>Add a note</button>
      ))}
      {showPhoto && (
        <PhotoCapture walkthroughId={walkthroughId} size="large" paths={answer.photo_paths || []} onChange={(p) => onChange({ photo_paths: p })} label={photoButtonLabel(item, answer)} allowUpload />
      )}
      {blocker && <p role="alert" className="text-xs font-medium text-red-600">{blocker}</p>}
    </article>
  );
}
