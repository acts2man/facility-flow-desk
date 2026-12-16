import React from "react";
import { Textarea } from "@/components/ui/textarea";
import {
  RATINGS, RATED_STATUSES, REASON_MAX, statusText, isRatingOnly, disagreementHint, needsReason, gapChip, computedLine, blockerMessage,
} from "@/lib/overseerScorecardView";

const STATUS_STYLE = {
  met: "bg-green-600 text-white",
  needs_attention: "bg-amber-500 text-white",
  not_met: "bg-red-600 text-white",
  na: "bg-slate-500 text-white",
};

/** Props: item, prefill (the row from scorecard_start), answer, rules, warnings, blockerCodes, onChange(patch), disabled. */
export default function ScorecardItemRow({ item, prefill, answer = {}, rules, warnings = [], blockerCodes = [], onChange, disabled = false }) {
  const only = isRatingOnly(item);
  const isNa = !only && answer.status === "na";
  const hint = disagreementHint(rules, item, answer);
  const chip = !isNa ? gapChip(rules, prefill?.computed_points, answer.rating) : null;
  const code = item.code;
  return (
    <div className="rounded-lg border p-3 space-y-3" data-item-code={code} data-testid={`row-${code}`}>
      <p className="font-medium text-sm">{item.label}</p>
      <p className="text-xs text-muted-foreground" data-testid={`computed-${code}`}>{computedLine(prefill)}</p>

      {!only && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-testid={`status-${code}`}>
          {RATED_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              disabled={disabled}
              aria-pressed={answer.status === s}
              data-testid={`status-${code}-${s}`}
              onClick={() => onChange({ status: s })}
              className={`h-11 rounded-md text-sm ${answer.status === s ? STATUS_STYLE[s] : "bg-muted text-foreground"}`}
            >
              {statusText(s)}
            </button>
          ))}
        </div>
      )}

      {!isNa && (
        <div className="grid grid-cols-5 sm:grid-cols-10 gap-1" role="group" aria-label={`Rating for ${item.label}`}>
          {RATINGS.map((n) => (
            <button
              key={n}
              type="button"
              disabled={disabled}
              aria-pressed={answer.rating === n}
              data-testid={`rating-${code}-${n}`}
              onClick={() => onChange({ rating: n })}
              className={`h-10 rounded-md text-sm ${answer.rating === n ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}
            >
              {n}
            </button>
          ))}
        </div>
      )}

      {chip && (
        <span data-testid={`chip-${code}`} className="inline-block rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
          {chip.text}
        </span>
      )}

      {hint && <p data-testid={`hint-${code}`} className="text-xs text-amber-700">{hint}</p>}
      {warnings.map((w, i) => (
        <p key={i} data-testid={`warning-${code}`} className="text-xs text-amber-700">{w.message}</p>
      ))}

      {!only && !isNa && needsReason(rules, item, answer) && (
        <Textarea
          value={answer.reason || ""}
          disabled={disabled}
          rows={2}
          maxLength={REASON_MAX}
          placeholder="Reason"
          aria-label="Reason"
          data-testid={`reason-${code}`}
          onChange={(e) => onChange({ reason: e.target.value })}
        />
      )}

      {blockerCodes.map((c, i) => (
        <p key={i} role="alert" data-testid={`blocker-${code}`} className="text-xs font-medium text-red-600">{blockerMessage(c)}</p>
      ))}
    </div>
  );
}
