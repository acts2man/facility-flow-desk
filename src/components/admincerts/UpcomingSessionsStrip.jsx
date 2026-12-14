import React from "react";
import { CalendarClock } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { formatSessionTime, sessionKindLabel, upcomingSessions, UPCOMING_DAYS } from "@/lib/adminCertificates";

/** Booked sessions in the next 14 days (Pacific). Shown at the top of the tab so a class or exam is never a surprise. */
export default function UpcomingSessionsStrip({ sessions, certificates, persons, nowMs = Date.now() }) {
  const certById = new Map((certificates || []).map((c) => [c.id, c]));
  const personById = new Map((persons || []).map((p) => [p.id, p]));
  const upcoming = upcomingSessions(sessions, nowMs, UPCOMING_DAYS);
  return (
    <Card className="mb-4" data-testid="upcoming-strip">
      <CardContent className="p-4">
        <div className="flex items-center gap-2 text-sm font-medium mb-2">
          <CalendarClock className="w-4 h-4 text-muted-foreground" />
          Upcoming sessions <span className="text-muted-foreground font-normal">(next {UPCOMING_DAYS} days, Pacific time)</span>
        </div>
        {upcoming.length === 0 ? (
          <p className="text-sm text-muted-foreground">No classes or exams are booked in the next {UPCOMING_DAYS} days.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {upcoming.map((s) => {
              const person = personById.get(certById.get(s.certificate_id)?.person_id);
              return (
                <li key={s.id} className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
                  <div className="font-medium">{formatSessionTime(s.start_at)}</div>
                  <div>{sessionKindLabel(s.kind)}{s.title ? ` - ${s.title}` : ""}</div>
                  <div className="text-muted-foreground">{person?.legal_name || "Unknown person"}{s.location ? ` · ${s.location}` : ""}</div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
