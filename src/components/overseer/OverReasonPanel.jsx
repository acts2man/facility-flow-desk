import React from "react";
import { Textarea } from "@/components/ui/textarea";
import {
  OVER_REASON_CODES, OVER_REASON_LABELS, OVER_REASON_PROMPTS, OVER_REASON_MIN, OVER_REASON_MAX, OVER_REASON_TITLE, OVER_REASON_HELP,
  reasonLength, reasonProblem,
} from "@/lib/overseerOverReason";

/**
 * Inline panel shown on the departure step when the visit is over its allowed time.
 * Controlled: value = { code, text }, onChange(next). It decides nothing about whether it is needed (the form does).
 * `title`, `help` and `ariaLabel` are optional and default to the over-time wording; the guided visit passes its own for a pause or a stop.
 */
export default function OverReasonPanel({ value, onChange, disabled = false, title = OVER_REASON_TITLE, help = OVER_REASON_HELP, ariaLabel = "Reason for going over your allowed time" }) {
  const code = value?.code || "";
  const text = value?.text || "";
  const problem = reasonProblem({ code, text });
  const n = reasonLength(text);
  return (
    <div data-testid="over-reason-panel" className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
      <div>
        <p className="font-semibold text-amber-900">{title}</p>
        <p className="text-sm text-amber-900">{help}</p>
      </div>
      <div role="radiogroup" aria-label={ariaLabel} className="space-y-1">
        {OVER_REASON_CODES.map((c) => (
          <label key={c} className="flex items-center gap-2 text-sm max-md:min-h-[44px]">
            <input
              type="radio"
              name="over-reason"
              value={c}
              checked={code === c}
              disabled={disabled}
              onChange={() => onChange({ code: c, text })}
            />
            {OVER_REASON_LABELS[c]}
          </label>
        ))}
      </div>
      {code && (
        <div className="space-y-1">
          <label htmlFor="over-reason-text" className="text-sm font-medium block">{OVER_REASON_PROMPTS[code]}</label>
          <Textarea
            id="over-reason-text"
            value={text}
            disabled={disabled}
            maxLength={OVER_REASON_MAX}
            rows={4}
            onChange={(e) => onChange({ code, text: e.target.value })}
          />
          <p className="text-xs text-muted-foreground">{n} of {OVER_REASON_MAX} characters (at least {OVER_REASON_MIN})</p>
        </div>
      )}
      {problem && <p data-testid="over-reason-problem" className="text-sm text-amber-900">{problem}</p>}
    </div>
  );
}
