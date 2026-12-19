// The steps between a lead and a placed resident, in plain words, so the screen
// can show where the lead is and what to do next. Pure: no database reads.
// Rules mirror stageMoveBlock (src/lib/stageMoveRules.js).

export const APPROVER_LABEL = "a Home Director or Executive Director";

/**
 * @returns {{ steps: {key,label,detail,state:'done'|'current'|'todo'}[], next: string }}
 */
export function placementSteps({ preDone, fullDone, approvalStatus, status }) {
  const placed = status === "placed";
  const approved = approvalStatus === "approved";
  const pending = approvalStatus === "pending";
  const denied = approvalStatus === "denied";
  const raw = [
    { key: "pre", label: "Pre-Assessment", detail: "Finish the Pre-Assessment form.", done: !!preDone },
    { key: "full", label: "Full Assessment", detail: "Finish the Full Assessment (in person).", done: !!fullDone },
    {
      key: "submit",
      label: "Submit for approval",
      detail: "On the Placement review card, press Submit for approval (the lead must be at the Decision stage).",
      done: pending || approved || placed,
    },
    {
      key: "approve",
      label: "Approval",
      detail: denied
        ? "Denied. Read the note on the Placement review card, fix it, and submit again."
        : `${APPROVER_LABEL[0].toUpperCase()}${APPROVER_LABEL.slice(1)} approves it on the Placement review card or the Pending Approvals list.`,
      done: approved || placed,
    },
    { key: "placed", label: "Move to Placed", detail: "Move the lead to Placed. That opens the move-in form.", done: placed },
  ];
  let currentSeen = false;
  const steps = raw.map((s) => {
    if (s.done) return { key: s.key, label: s.label, detail: s.detail, state: "done" };
    if (!currentSeen) { currentSeen = true; return { key: s.key, label: s.label, detail: s.detail, state: "current" }; }
    return { key: s.key, label: s.label, detail: s.detail, state: "todo" };
  });
  const cur = steps.find((s) => s.state === "current");
  return { steps, next: cur ? cur.detail : "All steps are done." };
}
