import React from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import PhotoCapture from "./PhotoCapture";
import useStampPanel from "@/hooks/useStampPanel";
import {
  KIND_TEXT, MIN_SKIP_REASON_CHARS, MAX_SKIP_REASON_CHARS, SKIP_LABEL, SKIP_REASON_QUESTION, SKIP_FLAGGED_NOTE, TAKE_PHOTO_INSTEAD, PHOTO_SKIPPED_TEXT,
} from "@/lib/stampLogic";

/**
 * The arrival or departure photo and its Record button (SLICE2 contract v1.5, addendum V1). Owner: Stamp chat.
 * The heading and the one-line intro stay with the caller; this draws everything under them.
 *
 * Props (PROPOSED interface, Troy 2026-12-03; the hook's header comment has the full text):
 *   kind 'arrival'|'departure', walkthroughId, isPractice, guided (default false), value, onChange,
 *   beforeStamp? (async () => string|null), onError? (message) => void   <- the last two were added by the Stamp chat
 *
 * Phone rules (guided only): Record is 48px tall (h-12), "Skip the photo" and "Take a photo instead" are at least 44px (min-h-11), and the photo
 * button, Retake and Remove come from PhotoCapture size="large". Unguided keeps today's sizes so the baseline comparison still holds.
 *
 * guided false or absent: renders exactly what WalkthroughForm's arrival and departure steps drew before this panel existed
 * (walkthroughForm.stampBlocks.dom.test.jsx compares the HTML). guided true adds the photo note, the location line, the skip control and
 * the location result.
 */
export default function StampPanel(props) {
  const s = useStampPanel(props);
  const text = KIND_TEXT[s.kind];
  const photoSkipped = s.side.photo === "skipped";
  const showPhoto = !s.skipping && !photoSkipped;

  return (
    <>
      {showPhoto && (
        <PhotoCapture
          walkthroughId={props.walkthroughId}
          paths={s.paths}
          onChange={s.setPaths}
          multiple={false}
          label={text.photoLabel}
          disabled={s.recorded}
          {...(s.noteText ? { note: s.noteText } : {})}
          {...(s.guided ? { size: "large" } : {})}
        />
      )}

      {s.locationLine && <p data-testid={`stamp-location-line-${s.kind}`} className="text-xs text-muted-foreground">{s.locationLine}</p>}

      {s.guided && !s.recorded && !s.skipping && !s.paths.length && (
        <Button type="button" variant="link" size="sm" className="h-auto min-h-11 p-0" onClick={s.startSkip}>{SKIP_LABEL}</Button>
      )}

      {s.skipping && !s.recorded && (
        <div className="space-y-2" data-testid={`stamp-skip-${s.kind}`}>
          <label htmlFor={`stamp-skip-reason-${s.kind}`} className="text-sm font-medium block">{SKIP_REASON_QUESTION}</label>
          <Textarea
            id={`stamp-skip-reason-${s.kind}`}
            value={s.reason}
            onChange={(e) => s.setReason(e.target.value)}
            rows={3}
            maxLength={MAX_SKIP_REASON_CHARS}
            disabled={s.busy}
          />
          <p className="text-xs text-muted-foreground">At least {MIN_SKIP_REASON_CHARS} characters. {SKIP_FLAGGED_NOTE}</p>
          <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={s.cancelSkip} disabled={s.busy}>{TAKE_PHOTO_INSTEAD}</Button>
        </div>
      )}

      {!s.recorded && props.beforeRecord}

      {s.recorded ? (
        <>
          <p className="text-sm text-green-700">{text.recorded}: {s.recordedAt}</p>
          {s.guided && photoSkipped && <p className="text-sm">{PHOTO_SKIPPED_TEXT}</p>}
          {s.locationStatus && <p data-testid={`stamp-location-status-${s.kind}`} className="text-xs text-muted-foreground">{s.locationStatus}</p>}
        </>
      ) : (
        <Button className={s.guided ? "h-12 text-base" : undefined} onClick={s.record} disabled={!s.canRecord}>{s.busy ? "Saving..." : (s.skipping ? text.recordSkipped : text.record)}</Button>
      )}

      {!s.canRecord && s.disabledReason && <p data-testid={`record-disabled-reason-${s.kind}`} className="text-sm text-muted-foreground">{s.disabledReason}</p>}

      {s.error && <p role="alert" className="text-sm text-red-600">{s.error}</p>}
    </>
  );
}
