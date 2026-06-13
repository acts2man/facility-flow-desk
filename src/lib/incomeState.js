// Single source of truth for charity-secondary income-setup state.
//
// Both the intake engine (computeIntakeChecklist) and the Billing-tab
// IncomeSetupSection derive their "done / overdue / label" from this helper, so
// the compliance checklist and the section badge can never disagree.
//
// A submitted packet is considered done once it reaches submitted_to_payee /
// approved / established — EXCEPT a submitted packet whose follow-up date has
// passed (overdue), which reopens for action. All date math is DATE-ONLY
// (YYYY-MM-DD lexical compare), ignoring time and timezone.

function dateOnly(value) {
  if (!value) return null;
  return String(value).slice(0, 10);
}

/**
 * @param {object} resident  resident record (reads income_setup_status, income_followup_date)
 * @param {Date}   today     defaults to now; injectable for tests
 * @returns {{ status: string|null, done: boolean, overdue: boolean, label: string }}
 */
export function getIncomeState(resident, today = new Date()) {
  const status = resident?.income_setup_status || null;
  const fu = dateOnly(resident?.income_followup_date);
  const todayStr = today.toISOString().split("T")[0];
  const fuPassed = !!fu && fu < todayStr;
  const overdue = status === "submitted_to_payee" && fuPassed;
  const done =
    (status === "submitted_to_payee" ||
      status === "approved" ||
      status === "established") &&
    !overdue;

  let label;
  if (status === "established") label = "Established";
  else if (status === "approved") label = "Approved";
  else if (status === "submitted_to_payee" && overdue) label = "Follow-up overdue" + (fu ? ` · ${fu}` : "");
  else if (status === "submitted_to_payee") label = "Submitted to payee" + (fu ? ` · F/U ${fu}` : "");
  else if (status === "packet_in_progress") label = "Packet in progress";
  else if (status === "declined_temp") label = "Declined (temporary)";
  else label = "Not started";

  return { status, done, overdue, label };
}

export default getIncomeState;
