import React from "react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { CheckCircle2, AlertTriangle } from "lucide-react";
import { apptDaysNotice, PRESCHEDULE_MIN_DAYS, preschedulingRecorded } from "@/lib/transportationPrescheduling";

/**
 * Pre-scheduled status pill for a resident_transportation row. Shared by the
 * resident Transportation tab and the Transportation report so both surfaces
 * read identically:
 *   prescheduled_6_days true  → green check pill (tooltip carries days_notice)
 *   false                     → amber "Not pre-scheduled" pill
 */
export default function PrescheduledPill({ appt, className = "" }) {
  if (!appt || !preschedulingRecorded(appt)) return null;
  const notice = apptDaysNotice(appt);
  const noticeText = notice === null ? null : `${notice} ${Math.abs(notice) === 1 ? "day" : "days"} notice`;

  const pill = appt.prescheduled_6_days ? (
    <Badge variant="outline" className={`text-xs bg-emerald-50 text-emerald-700 border-emerald-200 gap-1 ${className}`}>
      <CheckCircle2 className="w-3 h-3 shrink-0" />
      Pre-scheduled
    </Badge>
  ) : (
    <Badge variant="outline" className={`text-xs bg-amber-50 text-amber-700 border-amber-200 gap-1 ${className}`}>
      <AlertTriangle className="w-3 h-3 shrink-0" />
      Not pre-scheduled
    </Badge>
  );

  if (!noticeText) return pill;

  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">{pill}</span>
        </TooltipTrigger>
        <TooltipContent>
          <p className="text-xs">
            {noticeText}
            {notice < PRESCHEDULE_MIN_DAYS ? ` — under the ${PRESCHEDULE_MIN_DAYS}-day window` : ""}
          </p>
          {appt.scheduled_on && (
            <p className="text-[11px] text-muted-foreground">Booked with broker {appt.scheduled_on}</p>
          )}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
