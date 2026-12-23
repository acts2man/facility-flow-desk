// Is the calendar open for the signed-in person? Leadership, placement and office seats: always (by role). An Administrator Overseer: only while
// overseer_rule page_open.calendar is "true", or "test" for the test login (calendarOpenFor). Everyone else: never.
// The overseer's rules are read through useOverseerRules (one shared request); nobody else makes that request.
import { useAuth } from "@/lib/AuthContext";
import { useOverseerRules } from "@/hooks/useOverseerRules";
import { CALENDAR_OVERSEER_ROLE, calendarOpenFor, canViewOverseerCalendar } from "@/lib/overseerCalendar";

export function useCalendarOpen() {
  const { functionalRole, user } = useAuth();
  const isOverseer = functionalRole === CALENDAR_OVERSEER_ROLE;
  const { rules, loading } = useOverseerRules({ enabled: isOverseer });
  if (!canViewOverseerCalendar(functionalRole)) return { open: false, loading: false };
  return { open: calendarOpenFor({ role: functionalRole, rules, user }), loading: isOverseer && loading };
}
export default useCalendarOpen;
