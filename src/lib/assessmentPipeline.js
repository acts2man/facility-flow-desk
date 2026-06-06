// Assessment pipeline stage definitions
// Each stage defines: label, color, SLA hours, next stage, and action label

export const PIPELINE_STAGES = [
  {
    key: "new",
    label: "New",
    color: "bg-slate-100 text-slate-700",
    borderColor: "border-slate-300",
    slaHours: 24,
    slaWarningHours: 20,
    nextStage: "pre_assess_scheduled",
    actionLabel: "Schedule Pre-Assessment",
  },
  {
    key: "pre_assess_scheduled",
    label: "Pre-Assess Scheduled",
    color: "bg-blue-100 text-blue-700",
    borderColor: "border-blue-300",
    slaHours: 48,
    slaWarningHours: 36,
    nextStage: "pre_assess_complete",
    actionLabel: "Complete Pre-Assessment",
  },
  {
    key: "pre_assess_complete",
    label: "Pre-Assess Complete",
    color: "bg-teal-100 text-teal-700",
    borderColor: "border-teal-300",
    slaHours: 48,
    slaWarningHours: 36,
    nextStage: "in_person_scheduled",
    actionLabel: "Schedule In-Person",
  },
  {
    key: "in_person_scheduled",
    label: "In-Person Scheduled",
    color: "bg-orange-100 text-orange-700",
    borderColor: "border-orange-300",
    slaHours: 72,
    slaWarningHours: 48,
    nextStage: "in_person_complete",
    actionLabel: "Complete In-Person Assessment",
  },
  {
    key: "in_person_complete",
    label: "In-Person Complete",
    color: "bg-purple-100 text-purple-700",
    borderColor: "border-purple-300",
    slaHours: 48,
    slaWarningHours: 36,
    nextStage: "facility_tour",
    actionLabel: "Schedule Facility Tour",
  },
  {
    key: "facility_tour",
    label: "Facility Tour",
    color: "bg-violet-100 text-violet-700",
    borderColor: "border-violet-300",
    slaHours: 48,
    slaWarningHours: 36,
    nextStage: "decision_pending",
    actionLabel: "Record Decision",
  },
  {
    key: "decision_pending",
    label: "Decision Pending",
    color: "bg-yellow-100 text-yellow-700",
    borderColor: "border-yellow-300",
    slaHours: 24,
    slaWarningHours: 18,
    nextStage: "placed",
    actionLabel: "Complete Placement",
  },
  {
    key: "placed",
    label: "Placed",
    color: "bg-emerald-100 text-emerald-700",
    borderColor: "border-emerald-300",
    slaHours: null,
    nextStage: null,
    actionLabel: null,
  },
  {
    key: "closed_lost",
    label: "Closed Lost",
    color: "bg-red-100 text-red-600",
    borderColor: "border-red-300",
    slaHours: null,
    nextStage: null,
    actionLabel: null,
  },
];

export const STAGE_MAP = Object.fromEntries(PIPELINE_STAGES.map(s => [s.key, s]));

// Active pipeline columns (exclude terminal states from Kanban)
export const ACTIVE_STAGES = PIPELINE_STAGES.filter(s => s.key !== "placed" && s.key !== "closed_lost");

/**
 * Calculate SLA status for a lead based on when it entered the current stage.
 * Returns: { hoursElapsed, status: 'green' | 'yellow' | 'red', label }
 */
export function calcSlaStatus(lead) {
  const stage = STAGE_MAP[lead.status];
  if (!stage || !stage.slaHours || !lead.stage_entered_at) return null;

  const hoursElapsed = (Date.now() - new Date(lead.stage_entered_at)) / 3600000;

  let status = "green";
  if (hoursElapsed >= stage.slaHours) status = "red";
  else if (hoursElapsed >= stage.slaWarningHours) status = "yellow";

  const hoursRemaining = Math.max(0, stage.slaHours - hoursElapsed);
  const label = hoursElapsed >= stage.slaHours
    ? `Breached ${Math.round(hoursElapsed - stage.slaHours)}h ago`
    : `${Math.round(hoursRemaining)}h remaining`;

  return { hoursElapsed, hoursRemaining, status, label };
}