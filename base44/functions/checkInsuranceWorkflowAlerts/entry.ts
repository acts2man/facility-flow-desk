import { createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

// ─────────────────────────────────────────────────────────────────────────────
// SCHEDULING REQUIREMENT
//
// This function MUST be registered to run ONCE PER DAY in the Base44 platform
// scheduler UI, alongside `checkInsuranceExpiration`. There is NO repo-level
// scheduler manifest — registration is a manual platform-side step.
//
// Rationale: every check it performs has day-level granularity (7-day stall,
// 14-day missing-case-number, 3-day post-admission), so once-daily is correct.
//
// See `docs/runbooks/scheduled-functions.md` for the full registration runbook.
// ─────────────────────────────────────────────────────────────────────────────
//
// Fires four workflow-related alert types (used alongside checkInsuranceExpiration):
//   - stalled_workflow: any non-terminal workflow with last_activity_at > 7 days ago. Re-fires every 7 days.
//   - missing_case_number: setup workflow with mc382_submitted_date > 14 days ago and no case_number_received_date.
//   - new_resident_setup_reminder: resident admitted > 3 days ago with no InsurancePolicy and no active setup workflow.
//   - insurance_workflow_followup_overdue: workflow has follow_up_date < today and no activity since that date.

const TERMINAL = new Set(["active", "renewed"]);
const SEVEN_DAYS_MS = 7 * 86400000;
const FOURTEEN_DAYS_MS = 14 * 86400000;
const THREE_DAYS_MS = 3 * 86400000;

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);

  // Allow scheduled invocation (no user) or manual run by platform admin /
  // executive_director / app_manager. RSC users do not run this function manually.
  const user = await base44.auth.me().catch(() => null);
  if (user) {
    const ownAssignments = await base44.asServiceRole.entities.FunctionalAssignment
      .filter({ user_email: user.email }).catch(() => []);
    const fr = ownAssignments?.[0]?.assigned_role || null;
    const allowed = user.role === "admin" || fr === "executive_director" || fr === "app_manager";
    if (!allowed) return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  const todayIso = today.toISOString();

  const [workflows, residents, policies, users, allAssignments, existingAlerts, allActivities] = await Promise.all([
    base44.asServiceRole.entities.InsuranceWorkflow.list(),
    base44.asServiceRole.entities.Resident.list(),
    base44.asServiceRole.entities.InsurancePolicy.list(),
    base44.asServiceRole.entities.User.list(),
    base44.asServiceRole.entities.FunctionalAssignment.list().catch(() => []),
    base44.asServiceRole.entities.InsuranceAlert.filter({ alert_date: todayStr }),
    base44.asServiceRole.entities.InsuranceWorkflowActivity.list().catch(() => []),
  ]);

  // Map workflow_id -> latest activity created_date (ms). Used for follow-up overdue check.
  const latestActivityByWorkflow: Record<string, number> = {};
  for (const act of (allActivities || [])) {
    if (!act.workflow_id || !act.created_date) continue;
    const t = new Date(act.created_date).getTime();
    if (isNaN(t)) continue;
    if (!latestActivityByWorkflow[act.workflow_id] || t > latestActivityByWorkflow[act.workflow_id]) {
      latestActivityByWorkflow[act.workflow_id] = t;
    }
  }

  const residentMap = Object.fromEntries(residents.map((r: any) => [r.id, r]));
  // Email recipients for RSC-targeted alerts: users whose functional role is RSC
  const rscEmails: string[] = (allAssignments || [])
    .filter((a: any) => a.assigned_role === "resident_services_coordinator")
    .map((a: any) => a.user_email)
    .filter(Boolean);

  const existingKeys = new Set(
    existingAlerts.map((a: any) => `${a.policy_id || a.resident_id}|${a.alert_type}|${a.target_role}`)
  );

  const alertsToCreate: any[] = [];
  const emailsToSend: any[] = [];
  const workflowUpdates: { id: string; updates: any }[] = [];

  // ── 1) Stalled workflow alerts ─────────────────────────────────────────────
  for (const w of workflows) {
    if (w.completed_at || TERMINAL.has(w.current_status)) continue;
    if (!w.last_activity_at) continue;
    const ageMs = Date.now() - new Date(w.last_activity_at).getTime();
    if (ageMs < SEVEN_DAYS_MS) continue;

    // Cadence: only re-fire if last fired > 7 days ago (or never fired)
    const lastFired = w.stalled_alert_last_fired_at ? new Date(w.stalled_alert_last_fired_at).getTime() : 0;
    if (Date.now() - lastFired < SEVEN_DAYS_MS) continue;

    const resident = residentMap[w.resident_id];
    const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown";
    const daysStalled = Math.floor(ageMs / 86400000);

    const key = `${w.policy_id || w.resident_id}|stalled_workflow|resident_services_coordinator`;
    if (!existingKeys.has(key)) {
      alertsToCreate.push({
        policy_id: w.policy_id || null,
        resident_id: w.resident_id,
        resident_name: residentName,
        policy_name: w.workflow_type === "setup" ? "Setup Workflow" : "Renewal Workflow",
        alert_type: "stalled_workflow",
        target_role: "resident_services_coordinator",
        is_read: false,
        alert_date: todayStr,
      });
      const subject = `⏸ Stalled Insurance Workflow — ${residentName}`;
      const body = `<p>Workflow has had no activity for ${daysStalled} day${daysStalled !== 1 ? 's' : ''}.</p>
        <p><strong>Resident:</strong> ${residentName}</p>
        <p><strong>Workflow Type:</strong> ${w.workflow_type}</p>
        <p><strong>Current Status:</strong> ${w.current_status}</p>`;
      // Notify the assignee + RSC team
      const recipients = new Set<string>();
      const assignee = users.find((u: any) => u.id === w.assigned_to);
      if (assignee?.email) recipients.add(assignee.email);
      for (const e of rscEmails) recipients.add(e);
      for (const to of recipients) emailsToSend.push({ to, subject, body });
    }
    workflowUpdates.push({ id: w.id, updates: { stalled_alert_last_fired_at: todayIso } });
  }

  // ── 2) Missing case number alerts ──────────────────────────────────────────
  for (const w of workflows) {
    if (w.completed_at || TERMINAL.has(w.current_status)) continue;
    if (w.workflow_type !== "setup") continue;
    if (!w.mc382_submitted_date) continue;
    if (w.case_number_received_date) continue;
    if (w.missing_case_number_alert_fired_at) continue;

    const submitted = new Date(w.mc382_submitted_date + "T12:00:00").getTime();
    if (Date.now() - submitted < FOURTEEN_DAYS_MS) continue;

    const resident = residentMap[w.resident_id];
    const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown";
    const key = `${w.policy_id || w.resident_id}|missing_case_number|resident_services_coordinator`;
    if (!existingKeys.has(key)) {
      alertsToCreate.push({
        policy_id: w.policy_id || null,
        resident_id: w.resident_id,
        resident_name: residentName,
        policy_name: "Setup Workflow",
        alert_type: "missing_case_number",
        target_role: "resident_services_coordinator",
        is_read: false,
        alert_date: todayStr,
      });
      const subject = `🔢 Missing Case Number — ${residentName}`;
      const body = `<p>MC 382 was submitted ${w.mc382_submitted_date} (more than 14 days ago) and no case number has been received yet.</p>
        <p><strong>Resident:</strong> ${residentName}</p>
        <p>Please follow up with the county.</p>`;
      const recipients = new Set<string>();
      const assignee = users.find((u: any) => u.id === w.assigned_to);
      if (assignee?.email) recipients.add(assignee.email);
      for (const e of rscEmails) recipients.add(e);
      for (const to of recipients) emailsToSend.push({ to, subject, body });
    }
    workflowUpdates.push({ id: w.id, updates: { missing_case_number_alert_fired_at: todayIso } });
  }

  // ── 3) New resident setup reminder ─────────────────────────────────────────
  // Build sets for fast lookup
  const residentsWithPolicy = new Set(policies.map((p: any) => p.resident_id));
  const residentsWithActiveSetup = new Set(
    workflows
      .filter((w: any) => !w.completed_at && !TERMINAL.has(w.current_status) && w.workflow_type === "setup")
      .map((w: any) => w.resident_id)
  );

  for (const r of residents) {
    const admit = r.admission_date || r.move_in_date;
    if (!admit) continue;
    const admitMs = new Date(admit + "T12:00:00").getTime();
    if (isNaN(admitMs)) continue;
    if (Date.now() - admitMs < THREE_DAYS_MS) continue;
    if (residentsWithPolicy.has(r.id)) continue;
    if (residentsWithActiveSetup.has(r.id)) continue;

    const key = `${r.id}|new_resident_setup_reminder|resident_services_coordinator`;
    if (existingKeys.has(key)) continue;

    const residentName = `${r.first_name} ${r.last_name}`;
    alertsToCreate.push({
      policy_id: null,
      resident_id: r.id,
      resident_name: residentName,
      policy_name: "—",
      alert_type: "new_resident_setup_reminder",
      target_role: "resident_services_coordinator",
      is_read: false,
      alert_date: todayStr,
    });

    const subject = `🆕 Insurance Setup Needed — ${residentName}`;
    const body = `<p>${residentName} was admitted ${admit} and has no insurance policy or setup workflow on file.</p>
      <p>Please initiate insurance setup.</p>`;
    for (const to of rscEmails) emailsToSend.push({ to, subject, body });
  }

  // ── 4) Follow-up overdue alerts ────────────────────────────────────────────
  // Fires when a workflow has a follow_up_date strictly before today AND no
  // InsuranceWorkflowActivity has been created on/after that follow_up_date.
  // Re-evaluated daily; auto-resolves when a fresh activity is logged or the
  // follow_up_date is bumped to a future day.
  for (const w of workflows) {
    if (w.completed_at || TERMINAL.has(w.current_status)) continue;
    if (!w.follow_up_date) continue;
    const followUpMs = new Date(w.follow_up_date + "T23:59:59").getTime();
    if (isNaN(followUpMs)) continue;
    if (followUpMs >= Date.now()) continue;

    // Suppress the alert if the user has already followed up after the follow_up_date was set.
    // - If follow_up_set_at is present (new records): only count activities created AFTER follow_up_set_at.
    // - Legacy fallback (follow_up_set_at is null): suppress if any activity exists on/after follow_up_date itself.
    const followUpStartMs = new Date(w.follow_up_date + "T00:00:00").getTime();
    const lastActMs = latestActivityByWorkflow[w.id] || 0;
    if (w.follow_up_set_at) {
      const setAtMs = new Date(w.follow_up_set_at).getTime();
      if (!isNaN(setAtMs) && lastActMs > setAtMs) continue;
    } else {
      if (lastActMs >= followUpStartMs) continue;
    }

    const resident = residentMap[w.resident_id];
    const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown";
    const key = `${w.policy_id || w.resident_id}|insurance_workflow_followup_overdue|resident_services_coordinator`;
    if (!existingKeys.has(key)) {
      alertsToCreate.push({
        policy_id: w.policy_id || null,
        resident_id: w.resident_id,
        resident_name: residentName,
        policy_name: w.workflow_type === "setup" ? "Setup Workflow" : "Renewal Workflow",
        alert_type: "insurance_workflow_followup_overdue",
        target_role: "resident_services_coordinator",
        is_read: false,
        alert_date: todayStr,
      });
    }
  }

  // Persist legacy InsuranceAlert rows (kept until sunset migration completes)
  // policy_id must be a non-empty string — strip null entries to satisfy validation.
  if (alertsToCreate.length > 0) {
    const sanitized = alertsToCreate.map((a: any) => ({
      ...a,
      policy_id: a.policy_id || "none",
    }));
    await base44.asServiceRole.entities.InsuranceAlert.bulkCreate(sanitized);
  }
  for (const wu of workflowUpdates) {
    await base44.asServiceRole.entities.InsuranceWorkflow.update(wu.id, wu.updates);
  }

  // Mirror to SystemAlert (alert_domain: "insurance") so sidebar + Alert Center
  // unify with the rest of the alert system. Dedupe via context_key tied to
  // (resident_id|alert_type|policy_id) — same dedup strategy as InsuranceAlert
  // above. When a policy is renewed/replaced (new policy_id), a fresh alert
  // chain begins, and stale entries are auto-resolved by the renewal flow that
  // updates InsuranceWorkflow.current_status to a TERMINAL value.
  const existingSystemInsurance = await base44.asServiceRole.entities.SystemAlert.filter({
    alert_domain: "insurance",
    resolved_at: null,
  }).catch(() => []);
  const existingByCtx = new Set((existingSystemInsurance || []).map((a: any) => a.context_key).filter(Boolean));

  const systemAlertsToCreate: any[] = [];
  for (const a of alertsToCreate) {
    const ctx = `insurance_workflow_${a.alert_type}_${a.policy_id || a.resident_id}`;
    if (existingByCtx.has(ctx)) continue;
    const titleByType: Record<string, string> = {
      stalled_workflow: `${a.resident_name} — Stalled insurance workflow`,
      missing_case_number: `${a.resident_name} — Missing case number (MC 382 > 14d)`,
      new_resident_setup_reminder: `${a.resident_name} — Insurance setup needed`,
      insurance_workflow_followup_overdue: `${a.resident_name} — Follow-up overdue`,
    };
    systemAlertsToCreate.push({
      alert_domain: "insurance",
      alert_type: a.alert_type,
      severity: a.alert_type === "missing_case_number" ? "warning" : "warning",
      resident_id: a.resident_id,
      triggered_at: todayIso,
      triggered_by_action: "checkInsuranceWorkflowAlerts",
      grace_period_minutes: 0,
      title: titleByType[a.alert_type] || `${a.resident_name} — ${a.alert_type}`,
      description: a.policy_name && a.policy_name !== "—"
        ? `${a.policy_name}. See resident insurance tab for details.`
        : `See resident insurance tab for details.`,
      action_url: `/residents/${a.resident_id}?tab=insurance`,
      context_key: ctx,
      notify_roles: ["resident_services_coordinator", "compliance_manager"],
    });
  }

  // Auto-resolve any open SystemAlert whose underlying workflow is now terminal
  // or whose resident now has an active policy / setup workflow (covers the
  // "new resident setup" reminder once setup is initiated).
  const stillStalled = new Set(
    workflows
      .filter((w: any) => !w.completed_at && !TERMINAL.has(w.current_status))
      .map((w: any) => w.policy_id || w.resident_id)
  );

  let autoResolved = 0;
  for (const open of (existingSystemInsurance || [])) {
    if (!open.context_key || !open.context_key.startsWith("insurance_workflow_")) continue;
    let shouldResolve = false;
    if (open.alert_type === "stalled_workflow" || open.alert_type === "missing_case_number") {
      // Resolve if no longer stalled (workflow is now terminal/complete)
      const key = open.context_key.replace(`insurance_workflow_${open.alert_type}_`, "");
      if (!stillStalled.has(key)) shouldResolve = true;
    } else if (open.alert_type === "insurance_workflow_followup_overdue") {
      // Resolve when:
      //  (a) the workflow has gone terminal/complete, OR
      //  (b) follow_up_date has been moved to today or later, OR
      //  (c) a new activity was logged on/after the recorded follow_up_date.
      const key = open.context_key.replace(`insurance_workflow_${open.alert_type}_`, "");
      if (!stillStalled.has(key)) {
        shouldResolve = true;
      } else {
        // Find the matching workflow by policy_id or resident_id (same shape used in the dedup key).
        const wf = workflows.find((w: any) =>
          !w.completed_at && !TERMINAL.has(w.current_status) && (w.policy_id === key || w.resident_id === key)
        );
        if (!wf || !wf.follow_up_date) {
          shouldResolve = true;
        } else {
          const followUpStartMs = new Date(wf.follow_up_date + "T00:00:00").getTime();
          const followUpEndMs = new Date(wf.follow_up_date + "T23:59:59").getTime();
          const lastActMs = latestActivityByWorkflow[wf.id] || 0;
          // Follow-up date moved to today or future → resolve
          if (followUpEndMs >= Date.now()) {
            shouldResolve = true;
          } else if (wf.follow_up_set_at) {
            // New records: resolve only if activity logged after follow_up_set_at
            const setAtMs = new Date(wf.follow_up_set_at).getTime();
            if (!isNaN(setAtMs) && lastActMs > setAtMs) shouldResolve = true;
          } else {
            // Legacy: resolve if any activity on/after follow_up_date
            if (lastActMs >= followUpStartMs) shouldResolve = true;
          }
        }
      }
    } else if (open.alert_type === "new_resident_setup_reminder") {
      // Resolve once resident has any policy or active setup workflow
      if (residentsWithPolicy.has(open.resident_id) || residentsWithActiveSetup.has(open.resident_id)) {
        shouldResolve = true;
      }
    }
    if (shouldResolve) {
      await base44.asServiceRole.entities.SystemAlert.update(open.id, {
        resolved_at: todayIso,
        resolved_by: "system",
      });
      autoResolved++;
    }
  }

  if (systemAlertsToCreate.length > 0) {
    await base44.asServiceRole.entities.SystemAlert.bulkCreate(systemAlertsToCreate);
  }

  let emailsSent = 0;
  for (const e of emailsToSend) {
    try {
      await base44.asServiceRole.integrations.Core.SendEmail({ to: e.to, subject: e.subject, body: e.body });
      emailsSent++;
    } catch (_e) { /* best-effort */ }
  }

  return Response.json({
    success: true,
    alerts_created: alertsToCreate.length,
    system_alerts_created: systemAlertsToCreate.length,
    system_alerts_auto_resolved: autoResolved,
    workflows_updated: workflowUpdates.length,
    emails_sent: emailsSent,
    date: todayStr,
  });
});