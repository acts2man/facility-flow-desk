import React, { useState } from "react";
import { ChevronDown, ChevronRight, Clock } from "lucide-react";
import { usePersistedBoolean } from "@/hooks/usePersistedBoolean";
import {
  findRelatedThreads, formatEmailDateTime, formatEmailDateTimeLong, describeOffset, threadSenderEmail,
} from "@/lib/emailTimes";

/**
 * "Emails around this one": other emails received within two hours of the open
 * one, same sender first. Built only from the threads already loaded for this
 * person, so it never shows a thread they cannot open. Helps match a code email
 * (no resident name) with the link email that arrived just before it.
 */
export default function RelatedEmails({ thread, allThreads, onOpenThread }) {
  const [open, setOpen] = usePersistedBoolean("comms_related_emails_open_v1", true);
  const [wide, setWide] = useState(false);
  const related = findRelatedThreads(thread, allThreads, { windowMinutes: wide ? 24 * 60 : 120, limit: 8 });
  const sender = threadSenderEmail(thread);

  return (
    <div className="border-b border-border bg-card shrink-0" data-testid="related-emails">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        className="flex items-center gap-1.5 w-full px-5 py-1.5 text-left text-[12px] font-semibold text-foreground hover:bg-muted/40"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        <Clock className="w-3.5 h-3.5 text-muted-foreground" />
        Emails around this one ({related.length})
        <span className="ml-2 font-normal text-muted-foreground">
          {formatEmailDateTime(thread?.last_message_at)}{sender ? ` · ${sender}` : ""}
        </span>
      </button>
      {open && (
        <div className="px-5 pb-2">
          {related.length === 0 ? (
            <p className="m-0 text-[12px] text-muted-foreground">
              Nothing else arrived {wide ? "within a day of" : "within 2 hours of"} this email.
            </p>
          ) : (
            <ul className="m-0 p-0 list-none flex flex-col gap-0.5">
              {related.map(({ thread: t, minutes, sameSender }) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => onOpenThread(t.id)}
                    title={formatEmailDateTimeLong(t.last_message_at)}
                    className="flex items-center gap-2 w-full text-left text-[12px] px-2 py-1 rounded hover:bg-muted/50"
                  >
                    <span className="tabular-nums text-muted-foreground w-[118px] shrink-0">
                      {formatEmailDateTime(t.last_message_at)}
                    </span>
                    {sameSender && (
                      <span className="shrink-0 text-[10px] font-semibold px-1.5 rounded-full bg-primary/10 text-primary">
                        Same sender
                      </span>
                    )}
                    <span className="truncate flex-1 min-w-0">
                      {t.subject || t.last_message_preview || "(no subject)"}
                    </span>
                    <span className="shrink-0 text-muted-foreground">{describeOffset(minutes)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={() => setWide(v => !v)}
            className="mt-1 text-[11px] text-primary hover:underline bg-transparent border-0 p-0 cursor-pointer"
          >
            {wide ? "Show only the last 2 hours" : "Look a full day either side"}
          </button>
        </div>
      )}
    </div>
  );
}
