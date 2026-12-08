import React from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import PhotoCapture from "../PhotoCapture";
import { STAMP_PHOTO_NOTE, MIN_SKIP_REASON_CHARS, MAX_SKIP_REASON_CHARS } from "@/lib/stampLogic";
import { evidenceProblem } from "@/lib/visitLogic";

/**
 * The proof that goes with a pause, a stop or a resume: a photo (front door or outside only) OR a typed "why no photo" of at least
 * 10 characters, never both. Same rule as the database (walkthrough_visit__evidence_ok).
 * Controlled: value = { photoPath, skipReason, noPhoto }, onChange(next).
 */
export default function EvidenceFields({ value, onChange, walkthroughId, disabled = false, idPrefix = "evidence", photoLabel = "Take photo" }) {
  const photoPath = value?.photoPath || null;
  const skipReason = value?.skipReason || "";
  const noPhoto = !!value?.noPhoto && !photoPath;
  const problem = evidenceProblem({ photoPath, skipReason });
  return (
    <div data-testid={`${idPrefix}-fields`} className="space-y-2">
      {!noPhoto && (
        <PhotoCapture
          walkthroughId={walkthroughId}
          paths={photoPath ? [photoPath] : []}
          onChange={(paths) => onChange({ photoPath: paths[0] || null, skipReason: "", noPhoto: false })}
          multiple={false}
          label={photoLabel}
          disabled={disabled}
          note={STAMP_PHOTO_NOTE}
          size="large"
        />
      )}
      {!photoPath && !noPhoto && (
        <Button type="button" variant="link" size="sm" className="h-auto min-h-11 p-0" disabled={disabled}
          onClick={() => onChange({ photoPath: null, skipReason, noPhoto: true })}>No photo? Write why instead</Button>
      )}
      {noPhoto && (
        <div className="space-y-2" data-testid={`${idPrefix}-no-photo`}>
          <label htmlFor={`${idPrefix}-no-photo-text`} className="text-sm font-medium block">Why is there no photo?</label>
          <Textarea id={`${idPrefix}-no-photo-text`} rows={3} value={skipReason} maxLength={MAX_SKIP_REASON_CHARS} disabled={disabled}
            onChange={(e) => onChange({ photoPath: null, skipReason: e.target.value, noPhoto: true })} />
          <p className="text-xs text-muted-foreground">At least {MIN_SKIP_REASON_CHARS} characters. A missing photo is flagged.</p>
          <Button type="button" variant="ghost" size="sm" className="min-h-11" disabled={disabled}
            onClick={() => onChange({ photoPath: null, skipReason: "", noPhoto: false })}>Take a photo instead</Button>
        </div>
      )}
      {problem && <p data-testid={`${idPrefix}-problem`} className="text-sm text-amber-900">{problem}</p>}
    </div>
  );
}
