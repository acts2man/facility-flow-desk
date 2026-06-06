import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

// Milestones (days before expiry) that trigger user alerts
const USER_MILESTONES = [60, 30, 15, 7, 1];
const ALERT_TYPE_MAP = { 60: "expiring_60", 30: "expiring_30", 15: "expiring_15", 7: "expiring_7", 1: "expiring_1" };

const STATUS_LABELS: Record<string, string> = {
  setup_not_started: "Setup — Not Started",
  mc382_pending_signature: "MC 382 Pending Signature",
  mc382_signed_awaiting_submission: "MC 382 Signed — Awaiting Submission",
  mc382_submitted: "MC 382 Submitted",
  awaiting_ssn_from_resident: "Awaiting SSN from Resident",
  ssn_submitted_awaiting_case_number: "SSN Submitted — Awaiting Case Number",
  case_number_received: "Case Number Received",
  documents_requested: "Documents Requested",
  documents_submitted_awaiting_approval: "Documents Submitted — Awaiting Approval",
  county_transfer_pending: "County Transfer Pending",
  other: "Other",
  active: "Active",
  renewal_not_started: "Renewal — Not Started",
  call_placed_awaiting_callback: "Call Placed — Awaiting Callback",
  callback_received: "Callback Received",
  renewed: "Renewed",
};

function relativeDaysAgo(iso: string | null | undefined): string {
  if (!iso) return "n/a";
  const ms = Date.now() - new Date(iso).getTime();
  const d = Math.floor(ms / 86400000);
  if (d <= 0) return "today";
  if (d === 1) return "1 day ago";
  return `${d} days ago`;
}

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);

  // Allow both scheduled (no user) and manual admin invocation
  const user = await base44.auth.me().catch(() => null);
  if (user && user.role !== 'admin') {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayStr = today.toISOString().slice(0, 10);

  // Load data
  const [policies, residents, users, existingAlerts, allWorkflows] = await Promise.all([
    base44.asServiceRole.entities.InsurancePolicy.list(),
    base44.asServiceRole.entities.Resident.list(),
    base44.asServiceRole.entities.User.list(),
    base44.asServiceRole.entities.InsuranceAlert.filter({ alert_date: todayStr }),
    base44.asServiceRole.entities.InsuranceWorkflow.list().catch(() => []),
  ]);

  // Map: policy_id → active (non-terminal) renewal workflow
  const TERMINAL = new Set(["active", "renewed"]);
  const workflowByPolicy: Record<string, any> = {};
  for (const w of allWorkflows) {
    if (w.completed_at || TERMINAL.has(w.current_status)) continue;
    if (w.policy_id && w.workflow_type === "renewal") workflowByPolicy[w.policy_id] = w;
  }

  const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));
  const userUsers   = users.filter(u => u.role === 'user');
  const adminUsers  = users.filter(u => u.role === 'admin');

  // Track what alerts already exist today (to avoid duplicates)
  const existingKeys = new Set(existingAlerts.map(a => `${a.policy_id}|${a.alert_type}|${a.target_role}`));

  const alertsToCreate = [];
  const emailsToSend   = [];

  for (const policy of policies) {
    // Skip renewed policies with a future expiry date (handled)
    if (
      policy.status === 'renewed' &&
      policy.insurance_expiration_date &&
      new Date(policy.insurance_expiration_date) > today
    ) continue;

    if (!policy.insurance_expiration_date) continue;

    const expDate = new Date(policy.insurance_expiration_date);
    expDate.setHours(0, 0, 0, 0);
    const daysLeft = Math.round((expDate - today) / 86400000);

    const resident = residentMap[policy.resident_id];
    if (!resident) continue;
    const residentName = `${resident.first_name} ${resident.last_name}`;

    // ── User alerts: 30/15/7/1 day warnings + expired ──────────────────────
    const isMilestone = USER_MILESTONES.includes(daysLeft);
    const isExpired   = daysLeft < 0;
    const isExpiredToday = daysLeft === 0;

    if (isMilestone || isExpired || isExpiredToday) {
      const alertType = daysLeft >= 0 ? (ALERT_TYPE_MAP[daysLeft] || "expired") : "expired";

      const userKey = `${policy.id}|${alertType}|resident_services_coordinator`;
      if (!existingKeys.has(userKey)) {
        alertsToCreate.push({
          policy_id: policy.id,
          resident_id: policy.resident_id,
          resident_name: residentName,
          policy_name: policy.policy_name,
          insurance_expiration_date: policy.insurance_expiration_date,
          alert_type: alertType,
          days_until_expiry: daysLeft,
          target_role: 'resident_services_coordinator',
          is_read: false,
          alert_date: todayStr,
        });
        // Also create for compliance_manager
        alertsToCreate.push({
          policy_id: policy.id,
          resident_id: policy.resident_id,
          resident_name: residentName,
          policy_name: policy.policy_name,
          insurance_expiration_date: policy.insurance_expiration_date,
          alert_type: alertType,
          days_until_expiry: daysLeft,
          target_role: 'compliance_manager',
          is_read: false,
          alert_date: todayStr,
        });

        // Email all users — enrich with workflow context if a renewal is in progress
        const wf = workflowByPolicy[policy.id];
        const wfContext = wf
          ? `<p><strong>Renewal in progress</strong> — last activity ${relativeDaysAgo(wf.last_activity_at)}, status: ${STATUS_LABELS[wf.current_status] || wf.current_status}${wf.custom_status_note ? ` (${wf.custom_status_note})` : ""}</p>`
          : "";
        const subject = daysLeft >= 0
          ? `⚠️ Insurance Expiring in ${daysLeft} day${daysLeft !== 1 ? 's' : ''} — ${residentName}`
          : `🚨 Insurance EXPIRED — ${residentName}`;
        const body = `
          <p>This is an automated alert from your resident management system.</p>
          <p><strong>Resident:</strong> ${residentName}</p>
          <p><strong>Policy:</strong> ${policy.policy_name}</p>
          <p><strong>Expiration Date:</strong> ${policy.insurance_expiration_date}</p>
          <p><strong>Status:</strong> ${daysLeft >= 0 ? `Expires in ${daysLeft} day${daysLeft !== 1 ? 's' : ''}` : `EXPIRED ${Math.abs(daysLeft)} day${Math.abs(daysLeft) !== 1 ? 's' : ''} ago`}</p>
          ${wfContext}
          <p>Please log in and renew this policy as soon as possible.</p>
        `;
        for (const u of userUsers) {
          if (u.email) emailsToSend.push({ to: u.email, subject, body });
        }
      }

      // ── Admin escalation: at 1 day or if already expired ─────────────────
      if (daysLeft <= 1) {
        const adminKey = `${policy.id}|admin_escalation|app_manager`;
        if (!existingKeys.has(adminKey)) {
          alertsToCreate.push({
            policy_id: policy.id,
            resident_id: policy.resident_id,
            resident_name: residentName,
            policy_name: policy.policy_name,
            insurance_expiration_date: policy.insurance_expiration_date,
            alert_type: 'admin_escalation',
            days_until_expiry: daysLeft,
            target_role: 'app_manager',
            is_read: false,
            alert_date: todayStr,
          });

          const adminSubject = daysLeft >= 0
            ? `🚨 Admin Escalation: Insurance expiring TOMORROW — ${residentName}`
            : `🚨 Admin Escalation: Insurance EXPIRED & unhandled — ${residentName}`;
          const adminBody = `
            <p><strong>ESCALATION:</strong> This insurance policy has not been renewed.</p>
            <p><strong>Resident:</strong> ${residentName}</p>
            <p><strong>Policy:</strong> ${policy.policy_name}</p>
            <p><strong>Expiration Date:</strong> ${policy.insurance_expiration_date}</p>
            <p><strong>Status:</strong> ${daysLeft >= 0 ? 'Expires TOMORROW' : `EXPIRED ${Math.abs(daysLeft)} day${Math.abs(daysLeft) !== 1 ? 's' : ''} ago`}</p>
            <p>Please follow up immediately.</p>
          `;
          for (const a of adminUsers) {
            if (a.email) emailsToSend.push({ to: a.email, subject: adminSubject, body: adminBody });
          }
        }
      }
    }
  }

  // Bulk create in-app alerts (InsuranceAlert entity — for dashboard banners)
  let createdCount = 0;
  if (alertsToCreate.length > 0) {
    await base44.asServiceRole.entities.InsuranceAlert.bulkCreate(alertsToCreate);
    createdCount = alertsToCreate.length;
  }

  // Also write to SystemAlert (for Alert Center → Insurance Alerts tab)
  // Deduplicate: one SystemAlert per policy per alert_type (use context_key)
  // Backward-compat: read both old "compliance" rows and new "insurance" rows so
  // pre-migration alerts dedupe and auto-resolve correctly.
  const [existingSystemAlertsInsurance, existingSystemAlertsCompliance] = await Promise.all([
    base44.asServiceRole.entities.SystemAlert.filter({
      alert_domain: "insurance",
      alert_type: "insurance_expiring",
    }),
    base44.asServiceRole.entities.SystemAlert.filter({
      alert_domain: "compliance",
      alert_type: "insurance_expiring",
    }),
  ]);
  const existingSystemAlerts = [...existingSystemAlertsInsurance, ...existingSystemAlertsCompliance];
  const existingSystemKeys = new Set(existingSystemAlerts.filter(a => !a.resolved_at).map(a => a.context_key));

  const systemAlertsToCreate = [];
  for (const policy of policies) {
    if (!policy.insurance_expiration_date) continue;
    if (policy.status === 'renewed' && new Date(policy.insurance_expiration_date) > today) continue;

    const expDate = new Date(policy.insurance_expiration_date);
    expDate.setHours(0, 0, 0, 0);
    const daysLeft = Math.round((expDate - today) / 86400000);

    // Show in Alert Center: all expired OR expiring within 30 days
    if (daysLeft > 30) continue;

    const resident = residentMap[policy.resident_id];
    if (!resident) continue;
    const residentName = `${resident.first_name} ${resident.last_name}`;

    const contextKey = `insurance_${policy.id}`;
    if (existingSystemKeys.has(contextKey)) continue;

    const severity = daysLeft <= 0 ? "critical" : daysLeft <= 7 ? "critical" : "warning";
    const titleSuffix = daysLeft < 0
      ? `EXPIRED ${Math.abs(daysLeft)}d ago`
      : daysLeft === 0 ? "expires TODAY"
      : `expires in ${daysLeft}d`;

    systemAlertsToCreate.push({
      alert_domain: "insurance",
      alert_type: "insurance_expiring",
      severity,
      resident_id: policy.resident_id,
      title: `${residentName} — ${policy.policy_name} ${titleSuffix}`,
      description: `Policy expiration: ${policy.insurance_expiration_date}. Please renew or update this policy.`,
      action_url: `/residents/${policy.resident_id}?tab=insurance`,
      context_key: contextKey,
      triggered_at: new Date().toISOString(),
      triggered_by_action: "checkInsuranceExpiration",
      grace_period_minutes: 0,
      notify_roles: ["resident_services_coordinator", "compliance_manager"],
    });
  }

  if (systemAlertsToCreate.length > 0) {
    await base44.asServiceRole.entities.SystemAlert.bulkCreate(systemAlertsToCreate);
  }

  // Auto-resolve SystemAlerts for policies that are now renewed or removed
  const activeSystemAlerts = existingSystemAlerts.filter(a => !a.resolved_at);
  const policyIds = new Set(policies.map(p => p.id));
  for (const sa of activeSystemAlerts) {
    const policyId = sa.context_key?.replace("insurance_", "");
    const policy = policies.find(p => p.id === policyId);
    // Resolve if policy no longer exists, is renewed with future expiry, or is no longer expiring
    if (!policy || (policy.status === 'renewed' && new Date(policy.insurance_expiration_date) > today)) {
      await base44.asServiceRole.entities.SystemAlert.update(sa.id, {
        resolved_at: new Date().toISOString(),
        resolved_by: "system",
      });
    }
  }

  // Send emails
  let emailsSent = 0;
  for (const email of emailsToSend) {
    await base44.asServiceRole.integrations.Core.SendEmail({
      to: email.to,
      subject: email.subject,
      body: email.body,
    });
    emailsSent++;
  }

  return Response.json({
    success: true,
    alerts_created: createdCount,
    emails_sent: emailsSent,
    checked_policies: policies.length,
    date: todayStr,
  });
});