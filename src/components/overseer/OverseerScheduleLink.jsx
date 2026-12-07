// The Administrator Overseer's Schedule tab on a care-home page (Troy 2026-12-03: one source of truth).
// The old ScheduleTab placeholder is not shown to her; she gets a link into the EXISTING scheduling board, opened on this home,
// view only (Scheduling.jsx readOnly reads the narrow view schedule_assignment_overseer). No second schedule is built here.
import React from "react";
import { Link } from "react-router-dom";
import { CalendarRange } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { overseerScheduleHref } from "@/lib/overseerAccess";

export default function OverseerScheduleLink({ facilityId }) {
  return (
    <Card>
      <CardContent className="p-6 space-y-3">
        <p className="text-sm text-muted-foreground">
          The schedule for this home is on the scheduling board. You can view it; you cannot change it.
        </p>
        <Button asChild size="sm">
          <Link to={overseerScheduleHref(facilityId)}>
            <CalendarRange className="w-4 h-4 mr-1.5" />Open the schedule for this home
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}
