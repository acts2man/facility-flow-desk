// Plain-English cadence line for the Recurring Tasks settings page (PURE). Display only.
const DAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

export function cadenceLabel(t) {
  switch (t?.cadence) {
    case "work_day": return "Every work day";
    case "weekly": return `Every ${DAYS[t.weekday] || "week"}`;
    case "every_other_week": return `Every other ${DAYS[t.weekday] || "week"}, starting ${t.anchor_date || "?"}`;
    case "monthly_first_work_day": return "First work day of each month";
    case "monthly_day": return `Day ${t.month_day} of each month`;
    case "monthly_last_week_monday": return "Monday of the last business week of each month";
    default: return String(t?.cadence || "");
  }
}
