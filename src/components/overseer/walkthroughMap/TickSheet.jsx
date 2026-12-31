import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import PhotoCapture from "../PhotoCapture";
import MaintenanceRoutePicker from "../MaintenanceRoutePicker";
import PurchaseApprovalButton from "../PurchaseApprovalButton";
import { showsRouteChoice, pickedRoute, statusPatch } from "@/lib/overseerWalkthroughLogic";
import { itemBlocker, photoButtonLabel, photoRequired, PROBLEM_STATUSES } from "@/lib/walkthroughAnswers";
import { TICK_CHOICES, FORM_CHOICES, isFormItem, formChoiceOf } from "@/lib/walkthroughResidents";
import { C, FORM_ON } from "./MapTheme";

const ON = {
  needs_attention: { background: C.amber, borderColor: "#B45309", color: "#451A03" },
  not_met: { background: C.red, borderColor: "#7F1D1D", color: "#FFFFFF" },
  na: { background: C.slate, borderColor: "#1E293B", color: "#FFFFFF" },
};

/**
 * The sheet that slides up when she ticks something that needs work: Needs attention / Not met / N/A, the repair choice
 * for a maintenance item, and "Unsafe right now?". For a whole-home item it also holds the note and the photo; a resident's
 * note and photos are the ONE box and ONE button on that resident's panel, so they are not repeated here.
 * Props: who ("Raymond Borg" or "Whole home"), item, answer, walkthroughId, resident (bool), crmLine (LIC 602/603A/625: what the CRM
 * says about the form's date, or null), onPatch(patch), onClose().
 *
 * It is drawn on document.body (a portal), above the phone's bottom tab bar, and tapping the dark area, the X or Escape closes it.
 * Before (2026-12-22, overseer feedback): it was drawn inside the page, under the tab bar (the page's own layer kept it below z-40),
 * so its Done button sat behind the tabs and nothing outside the sheet closed it. Done now stays pinned at the bottom of the sheet.
 */
export default function TickSheet({ who, item, answer = {}, walkthroughId, resident = false, crmLine = null, onPatch, onClose }) {
  useEffect(() => {
    if (!item) return undefined;
    const onKey = (e) => { if (e.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, onClose]);
  if (!item) return null;
  const status = answer.status;
  const problem = PROBLEM_STATUSES.includes(status);
  const blocker = itemBlocker(item, answer);
  const form = isFormItem(item);
  const formPicked = form ? formChoiceOf(answer) : null;
  const pick = (s) => {
    const patch = statusPatch(item, answer, s);
    if (!PROBLEM_STATUSES.includes(s) && answer.urgent) patch.urgent = false;
    onPatch(patch);
  };
  // A form: Missing / Out of date (Not met), Worn (Needs attention) or N/A, with form_issue saying which (owner rule 2026-12-18).
  const pickForm = (c) => {
    const patch = { ...statusPatch(item, answer, c.status), form_issue: c.form_issue };
    if (!PROBLEM_STATUSES.includes(c.status) && answer.urgent) patch.urgent = false;
    onPatch(patch);
  };
  const sheet = (
    <div
      className="fixed inset-0 z-[60] flex flex-col justify-end"
      style={{ background: "rgba(15,23,42,.55)" }}
      data-testid="wt-tick-sheet"
      onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="What needs work"
        className="relative bg-white rounded-t-[22px] px-[18px] pt-[10px] flex flex-col gap-[14px] max-h-[85vh] supports-[height:100dvh]:max-h-[85dvh] overflow-y-auto overscroll-contain"
        style={{ boxShadow: "0 -10px 30px rgba(15,23,42,.25)" }}
      >
        <div className="self-center w-11 h-[5px] rounded-full bg-slate-300" />
        <button type="button" aria-label="Close" data-testid="wt-tick-close" onClick={onClose} className="absolute right-2 top-2 h-11 w-11 inline-flex items-center justify-center rounded-full text-slate-500">
          <X className="h-5 w-5" />
        </button>
        <div className="flex flex-col gap-1 pr-10">
          <span className="text-sm font-bold text-slate-600">{who}</span>
          <h2 className="m-0 text-xl leading-snug font-extrabold">{item.label}</h2>
        </div>
        {crmLine && <p className="m-0 text-sm font-semibold text-slate-700" data-testid="wt-crm-date">{crmLine}</p>}
        {form && <p className="m-0 text-sm text-slate-600">What is wrong with this form?</p>}
        <div className="flex flex-col gap-2" data-testid={form ? "wt-form-choices" : undefined}>
          {form && FORM_CHOICES.map((c) => (
            <button
              key={c.key}
              type="button"
              data-choice={c.key}
              aria-pressed={formPicked === c.key}
              onClick={() => pickForm(c)}
              className="min-h-14 rounded-xl border-2 text-[15px] font-extrabold"
              style={formPicked === c.key ? FORM_ON[c.key] : { borderColor: "#94A3B8", background: "#FFFFFF", color: "#1E293B" }}
            >
              {c.key === "na" && resident ? "N/A for this person" : c.label}
            </button>
          ))}
          {!form && TICK_CHOICES.map((c) => (
            <button
              key={c.status}
              type="button"
              aria-pressed={status === c.status}
              onClick={() => pick(c.status)}
              className="min-h-14 rounded-xl border-2 text-[15px] font-extrabold"
              style={status === c.status ? ON[c.status] : { borderColor: "#94A3B8", background: "#FFFFFF", color: "#1E293B" }}
            >
              {c.status === "na" && resident ? "N/A for this resident" : c.label}
            </button>
          ))}
        </div>
        {problem && showsRouteChoice(item, answer) && (
          <MaintenanceRoutePicker value={pickedRoute(answer)} onChange={(route) => onPatch({ maintenance_route: route })} />
        )}
        {problem && !form && (
          <label className="flex items-center gap-[10px] min-h-[52px] px-[14px] rounded-xl text-base font-bold" style={{ border: "1.5px solid #FCA5A5", background: "#FEF2F2", color: "#991B1B" }}>
            <input type="checkbox" className="h-6 w-6" checked={!!answer.urgent} onChange={(e) => onPatch({ urgent: e.target.checked })} />
            Unsafe right now?
          </label>
        )}
        {problem && !form && <PurchaseApprovalButton item={item} answer={answer} person={who === "Whole home" ? null : who} isRepairItem={showsRouteChoice(item, answer)} />}
        {!resident && status && (
          <Textarea rows={2} value={answer.note || ""} onChange={(e) => onPatch({ note: e.target.value })} placeholder="What did you see? (optional)" className="text-base" />
        )}
        {!resident && status && (problem || photoRequired(item, answer)) && (
          <PhotoCapture walkthroughId={walkthroughId} size="large" paths={answer.photo_paths || []} onChange={(p) => onPatch({ photo_paths: p })} label={photoButtonLabel(item, answer)} allowUpload />
        )}
        {resident && status && photoRequired(item, answer) && (
          <p className="text-sm font-semibold text-amber-800">This item needs a photo: use Add photos on this resident's panel.</p>
        )}
        {blocker && <p role="alert" className="text-xs font-medium text-red-600">{blocker}</p>}
        <div className="sticky bottom-0 -mx-[18px] px-[18px] pt-2 bg-white" style={{ paddingBottom: "calc(22px + env(safe-area-inset-bottom, 0px))" }}>
          <button type="button" data-testid="wt-tick-done" onClick={onClose} className="w-full min-h-14 rounded-[14px] text-white text-base font-extrabold" style={{ background: C.navy }}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
  return typeof document !== "undefined" && document.body ? createPortal(sheet, document.body) : sheet;
}
