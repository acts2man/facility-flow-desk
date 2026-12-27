import { format, parseISO } from "date-fns";
import { todayLA } from "@/lib/dateLA";

// Text of the "Pause billing?" confirm on the day-30 coverage-lapse task (owner request 2026-12-26).
export function lapsePauseWarning(count, today = todayLA()) {
  const day = format(parseISO(today), "MMMM d, yyyy");
  return {
    title: "Pause billing?",
    body: `MasterCare billing will stop as of today, ${day}, on ${count} profile(s) for this resident. ` +
      "Days from today on will not be billed, including on a final bill if the resident leaves. Other payers are not touched. " +
      "Are you sure you want to pause billing?",
  };
}
