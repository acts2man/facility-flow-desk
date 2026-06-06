import { createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

// ─────────────────────────────────────────────────────────────────────────────
// wipeInsuranceTestData — one-shot destructive cleanup
//
// Deletes ALL records from:
//   - InsurancePolicy
//   - InsuranceAlert
//   - InsuranceWorkflow
//   - InsuranceWorkflowActivity
//   - SSNAccessLog
//   - SystemAlert (only rows where alert_type === 'insurance_expiring')
//
// Also resets PIN-attempt counters and lockouts on every User but PRESERVES the
// ssn_pin_hash field if set.
//
// Authorization: PLATFORM ADMIN ONLY (User.role === "admin"). This is a
// destructive operation and is intentionally NOT routed through canAccessSSN.
//
// Idempotent: running on already-empty tables returns zeros and succeeds.
// ─────────────────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me().catch(() => null);
  if (!user || user.role !== "admin") {
    return Response.json({ error: "Forbidden — platform admin required" }, { status: 403 });
  }

  // ── Snapshot BEFORE counts ────────────────────────────────────────────────
  const [
    policiesBefore,
    alertsBefore,
    workflowsBefore,
    activitiesBefore,
    ssnLogsBefore,
    insuranceSystemAlertsBefore,
    usersBefore,
  ] = await Promise.all([
    base44.asServiceRole.entities.InsurancePolicy.list().catch(() => []),
    base44.asServiceRole.entities.InsuranceAlert.list().catch(() => []),
    base44.asServiceRole.entities.InsuranceWorkflow.list().catch(() => []),
    base44.asServiceRole.entities.InsuranceWorkflowActivity.list().catch(() => []),
    base44.asServiceRole.entities.SSNAccessLog.list().catch(() => []),
    base44.asServiceRole.entities.SystemAlert.filter({ alert_type: "insurance_expiring" }).catch(() => []),
    base44.asServiceRole.entities.User.list().catch(() => []),
  ]);

  const before = {
    InsurancePolicy: policiesBefore.length,
    InsuranceAlert: alertsBefore.length,
    InsuranceWorkflow: workflowsBefore.length,
    InsuranceWorkflowActivity: activitiesBefore.length,
    SSNAccessLog: ssnLogsBefore.length,
    SystemAlert_insurance_expiring: insuranceSystemAlertsBefore.length,
    Users_with_locked_pin: usersBefore.filter((u: any) => u.ssn_pin_locked_until || u.ssn_pin_failed_attempts).length,
  };

  console.log("[wipeInsuranceTestData] BEFORE counts:", JSON.stringify(before));

  // ── Delete each row ───────────────────────────────────────────────────────
  const deletedCounts: Record<string, number> = {};

  async function deleteAll(entityName: string, rows: any[]) {
    let count = 0;
    for (const r of rows) {
      try {
        await base44.asServiceRole.entities[entityName].delete(r.id);
        count++;
      } catch (e) {
        console.error(`[wipeInsuranceTestData] Failed to delete ${entityName} ${r.id}:`, e?.message || e);
      }
    }
    deletedCounts[entityName] = count;
    console.log(`[wipeInsuranceTestData] deleted ${count}/${rows.length} from ${entityName}`);
  }

  // Delete activities BEFORE workflows (FK-ish dependency) for cleaner logs
  await deleteAll("InsuranceWorkflowActivity", activitiesBefore);
  await deleteAll("InsuranceWorkflow", workflowsBefore);
  await deleteAll("InsuranceAlert", alertsBefore);
  await deleteAll("InsurancePolicy", policiesBefore);
  await deleteAll("SSNAccessLog", ssnLogsBefore);
  await deleteAll("SystemAlert", insuranceSystemAlertsBefore);

  // ── Reset PIN attempt counters on all users (preserve ssn_pin_hash) ───────
  let usersReset = 0;
  for (const u of usersBefore) {
    if (u.ssn_pin_locked_until || (u.ssn_pin_failed_attempts || 0) > 0) {
      try {
        await base44.asServiceRole.entities.User.update(u.id, {
          ssn_pin_failed_attempts: 0,
          ssn_pin_locked_until: null,
        });
        usersReset++;
      } catch (e) {
        console.error(`[wipeInsuranceTestData] Failed to reset PIN state on user ${u.id}:`, e?.message || e);
      }
    }
  }
  console.log(`[wipeInsuranceTestData] reset PIN state on ${usersReset} user(s)`);

  // ── Snapshot AFTER counts ─────────────────────────────────────────────────
  const [
    policiesAfter,
    alertsAfter,
    workflowsAfter,
    activitiesAfter,
    ssnLogsAfter,
    insuranceSystemAlertsAfter,
    usersAfter,
  ] = await Promise.all([
    base44.asServiceRole.entities.InsurancePolicy.list().catch(() => []),
    base44.asServiceRole.entities.InsuranceAlert.list().catch(() => []),
    base44.asServiceRole.entities.InsuranceWorkflow.list().catch(() => []),
    base44.asServiceRole.entities.InsuranceWorkflowActivity.list().catch(() => []),
    base44.asServiceRole.entities.SSNAccessLog.list().catch(() => []),
    base44.asServiceRole.entities.SystemAlert.filter({ alert_type: "insurance_expiring" }).catch(() => []),
    base44.asServiceRole.entities.User.list().catch(() => []),
  ]);

  const after = {
    InsurancePolicy: policiesAfter.length,
    InsuranceAlert: alertsAfter.length,
    InsuranceWorkflow: workflowsAfter.length,
    InsuranceWorkflowActivity: activitiesAfter.length,
    SSNAccessLog: ssnLogsAfter.length,
    SystemAlert_insurance_expiring: insuranceSystemAlertsAfter.length,
    Users_with_locked_pin: usersAfter.filter((u: any) => u.ssn_pin_locked_until || (u.ssn_pin_failed_attempts || 0) > 0).length,
  };

  console.log("[wipeInsuranceTestData] AFTER counts:", JSON.stringify(after));

  return Response.json({
    success: true,
    invoked_by: user.email,
    before,
    deleted: deletedCounts,
    users_pin_state_reset: usersReset,
    after,
  });
});
