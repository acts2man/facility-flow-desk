import { createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

/**
 * checkW9Expiration — daily scheduled W-9 alert sweep.
 *
 * Fires both alert classes from W-9 Part 2 in a single pass:
 *
 *   1) EIN W-9 renewal ladder (30 / 15 / 7 / 3 days before w9_expires_at)
 *      For vendors with tax_id_type === "ein" and a w9_url on file.
 *
 *   2) Missing-W-9 reminder (7 / 30 days after vendor creation)
 *      For 1099-eligible vendors (payee_type ∈ {1099_contractor, attorney})
 *      that have no w9_url.
 *
 * Pattern mirrors base44/functions/checkMCLongTermAuthExpiration:
 *   - SystemAlert with alert_domain "compliance" + notify_roles.
 *   - Email both Office Manager and Accounting Manager users in parallel.
 *   - context_key carries vendor_id + ladder rung (+ cycle year on renewals)
 *     so each rung is one-shot per vendor per cycle.
 *
 * Auto-drop cure pass: open alerts whose vendor has since been cured
 * (renewed W-9 or W-9 uploaded for a previously-missing vendor) are
 * marked resolved at the top of the run.
 *
 * DRY-RUN / SIMULATE MODE — see §3 below for the request shape. Returns
 * exactly what would fire/resolve without touching the database or
 * sending email. Use this to verify ladder math against real vendor data
 * any day of the year.
 *
 * Request body (all fields optional):
 *   {
 *     "simulated_today": "2027-01-16",   // ISO date; defaults to real today
 *     "dry_run": true                    // default false; true = no writes/emails
 *   }
 */

const RENEWAL_RUNGS = [30, 15, 7, 3] as const;
const MISSING_RUNGS = [7, 30] as const;
const NOTIFY_ROLES = ["office_manager", "accounting_manager"] as const;

function daysBetween(later: Date, earlier: Date): number {
  return Math.round((later.getTime() - earlier.getTime()) / 86400000);
}

function fmtDate(d: Date | string): string {
  const dd = typeof d === "string" ? new Date(d) : d;
  return dd.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (user && user.role !== "admin") {
      return Response.json({ error: "Forbidden: Admin access required" }, { status: 403 });
    }

    let body: any = {};
    try { body = await req.json(); } catch { /* body optional */ }
    const dryRun: boolean = !!body?.dry_run;

    const today = body?.simulated_today ? new Date(body.simulated_today + "T00:00:00") : new Date();
    today.setHours(0, 0, 0, 0);
    const todayISO = today.toISOString().slice(0, 10);

    // Pre-fetch everything we need in one pass.
    // NOTE: functional roles (office_manager, accounting_manager, etc.) live
    // on FunctionalAssignment.assigned_role keyed by user_email — NOT on
    // User.role (which is the platform admin/user axis). This mirrors the
    // canonical lookup used by revealSSN and friends.
    const [vendors, openAlerts, assignments] = await Promise.all([
      base44.asServiceRole.entities.Vendor.list("-created_date", 10000),
      base44.asServiceRole.entities.SystemAlert.filter({
        resolved_at: null,
        triggered_by_action: "checkW9Expiration",
      }),
      base44.asServiceRole.entities.FunctionalAssignment.filter({}),
    ]);

    const recipientEmails = [...new Set(
      (assignments || [])
        .filter((a: any) =>
          a.assigned_role === "office_manager" ||
          a.assigned_role === "accounting_manager"
        )
        .map((a: any) => a.user_email)
        .filter(Boolean)
    )];

    const existingKeys = new Set(openAlerts.map((a: any) => a.context_key));

    const vendorById: Record<string, any> = Object.fromEntries(vendors.map((v: any) => [v.id, v]));
    const activeVendors = vendors.filter((v: any) => v.is_active !== false);

    const plannedAlerts: any[] = [];
    const plannedEmails: any[] = [];
    const plannedResolutions: any[] = []; // {id, reason}

    // ── 0) AUTO-DROP CURE PASS ────────────────────────────────────────────────
    for (const alert of openAlerts) {
      const key = alert.context_key as string;
      if (!key) continue;
      const isRenewal = key.startsWith("w9_renewal_");
      const isMissing = key.startsWith("w9_missing_");
      if (!isRenewal && !isMissing) continue;

      // context_key shape:
      //   w9_renewal_<vendor_id>_<exp_year>_<rung>
      //   w9_missing_<vendor_id>_<rung>
      const parts = key.split("_");
      // vendor_id can itself contain underscores in some Base44 ids — reconstruct
      // by removing the known prefix and trailing rung (+ year for renewals).
      let vendorId: string;
      if (isRenewal) {
        // last two segments are exp_year and rung
        vendorId = parts.slice(2, parts.length - 2).join("_");
      } else {
        // last segment is rung
        vendorId = parts.slice(2, parts.length - 1).join("_");
      }
      const v = vendorById[vendorId];
      if (!v) continue;

      if (isMissing && v.w9_url) {
        plannedResolutions.push({ id: alert.id, reason: "missing_w9_uploaded" });
        continue;
      }
      if (isRenewal && v.w9_expires_at) {
        const exp = new Date(v.w9_expires_at + "T00:00:00");
        // Cured if the on-file W-9 now extends beyond the renewal-window upper bound.
        if (daysBetween(exp, today) > 30) {
          plannedResolutions.push({ id: alert.id, reason: "ein_w9_renewed" });
        }
      }
    }
    // Skip rung-creation for any vendor we just auto-resolved (avoid same-run
    // refire on a stale context_key in existingKeys).
    const resolvedIds = new Set(plannedResolutions.map(r => r.id));
    const stillOpenKeys = new Set(
      openAlerts.filter((a: any) => !resolvedIds.has(a.id)).map((a: any) => a.context_key)
    );

    // ── 1) EIN RENEWAL LADDER ────────────────────────────────────────────────
    for (const v of activeVendors) {
      if (v.tax_id_type !== "ein") continue;
      if (!v.w9_url || !v.w9_expires_at) continue; // no upload => missing-W-9 covers it

      const exp = new Date(v.w9_expires_at + "T00:00:00");
      exp.setHours(0, 0, 0, 0);
      const daysLeft = daysBetween(exp, today);
      if (!RENEWAL_RUNGS.includes(daysLeft as any)) continue;

      const cycleYear = exp.getFullYear();
      const contextKey = `w9_renewal_${v.id}_${cycleYear}_${daysLeft}`;
      if (stillOpenKeys.has(contextKey)) continue;

      const severity = daysLeft <= 7 ? "critical" : "warning";
      const deadlineStr = fmtDate(exp);

      plannedAlerts.push({
        alert_domain: "compliance",
        alert_type: `w9_renewal_${daysLeft}`,
        severity,
        triggered_at: new Date().toISOString(),
        triggered_by_action: "checkW9Expiration",
        title: `W-9 renewal due for ${v.display_name} by ${deadlineStr}`,
        description: `EIN W-9 for ${v.display_name} (${v.legal_name || "—"}) expires ${deadlineStr} — ${daysLeft} day${daysLeft === 1 ? "" : "s"} remaining. Upload the renewed W-9 from the Vendor record.`,
        action_url: "/vendors",
        context_key: contextKey,
        grace_period_minutes: 0,
        notify_roles: [...NOTIFY_ROLES],
      });

      for (const to of recipientEmails) {
        plannedEmails.push({
          to,
          subject: `⚠ W-9 renewal due in ${daysLeft} day${daysLeft === 1 ? "" : "s"} — ${v.display_name}`,
          body: `Hi,\n\nThe EIN W-9 for ${v.display_name} expires on ${deadlineStr} — ${daysLeft} day${daysLeft === 1 ? "" : "s"} from today.\n\nPlease obtain a renewed W-9 from the vendor and upload it via the Vendors page so the 1099 cycle stays clean.\n\nVendor: ${v.display_name}\nLegal name: ${v.legal_name || "—"}\nExpires: ${deadlineStr}\n\n— Sacramento Senior Care System`,
        });
      }
    }

    // ── 2) MISSING-W-9 REMINDER ──────────────────────────────────────────────
    for (const v of activeVendors) {
      if (v.w9_url) continue;
      if (v.payee_type !== "1099_contractor" && v.payee_type !== "attorney") continue;

      const createdRaw = v.created_at || v.created_date;
      if (!createdRaw) continue;
      const created = new Date(createdRaw);
      created.setHours(0, 0, 0, 0);
      const daysSince = daysBetween(today, created);
      if (!MISSING_RUNGS.includes(daysSince as any)) continue;

      const contextKey = `w9_missing_${v.id}_${daysSince}`;
      if (stillOpenKeys.has(contextKey)) continue;

      const severity = daysSince >= 30 ? "critical" : "warning";
      const createdStr = fmtDate(created);

      plannedAlerts.push({
        alert_domain: "compliance",
        alert_type: `w9_missing_${daysSince}`,
        severity,
        triggered_at: new Date().toISOString(),
        triggered_by_action: "checkW9Expiration",
        title: `Missing W-9 for ${v.display_name} (created ${createdStr})`,
        description: `Vendor ${v.display_name} is 1099-eligible (payee_type=${v.payee_type}) and has no W-9 on file — needed for 1099 reporting. Created ${createdStr} (${daysSince} days ago).`,
        action_url: "/vendors",
        context_key: contextKey,
        grace_period_minutes: 0,
        notify_roles: [...NOTIFY_ROLES],
      });

      for (const to of recipientEmails) {
        plannedEmails.push({
          to,
          subject: `Missing W-9 — ${v.display_name} (created ${createdStr})`,
          body: `Hi,\n\n${v.display_name} was added as a ${v.payee_type === "1099_contractor" ? "1099 contractor" : "attorney"} on ${createdStr} (${daysSince} days ago) and still has no W-9 on file. This is needed for year-end 1099 reporting.\n\nPlease collect and upload the signed W-9 via the Vendors page.\n\nVendor: ${v.display_name}\nPayee type: ${v.payee_type}\nCreated: ${createdStr}\n\n— Sacramento Senior Care System`,
        });
      }
    }

    // ── EXECUTE (unless dry-run) ─────────────────────────────────────────────
    let alertsCreated = 0;
    let alertsResolved = 0;
    let emailsSent = 0;

    if (!dryRun) {
      if (plannedResolutions.length > 0) {
        for (const r of plannedResolutions) {
          await base44.asServiceRole.entities.SystemAlert.update(r.id, {
            resolved_at: new Date().toISOString(),
            resolved_by: `checkW9Expiration:${r.reason}`,
          });
          alertsResolved++;
        }
      }
      if (plannedAlerts.length > 0) {
        await base44.asServiceRole.entities.SystemAlert.bulkCreate(plannedAlerts);
        alertsCreated = plannedAlerts.length;
      }
      for (const e of plannedEmails) {
        await base44.asServiceRole.integrations.Core.SendEmail(e);
        emailsSent++;
      }
    }

    return Response.json({
      success: true,
      dry_run: dryRun,
      simulated_today: body?.simulated_today || null,
      today: todayISO,
      vendors_scanned: activeVendors.length,
      open_alerts_before: openAlerts.length,
      planned_alerts: dryRun ? plannedAlerts.map(a => ({
        alert_type: a.alert_type,
        severity: a.severity,
        title: a.title,
        context_key: a.context_key,
      })) : undefined,
      planned_email_recipients: dryRun ? recipientEmails : undefined,
      planned_email_count: plannedEmails.length,
      planned_resolutions: dryRun ? plannedResolutions : undefined,
      alerts_created: alertsCreated,
      alerts_resolved: alertsResolved,
      emails_sent: emailsSent,
    });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
});
