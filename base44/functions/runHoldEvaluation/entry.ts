/**
 * runHoldEvaluation — Admin testing function
 *
 * Allows admins to manually trigger hold notification evaluation,
 * with an optional hours_override to simulate time passing.
 *
 * Usage:
 *   { }                          → evaluate all holds using real time (same as scheduler)
 *   { hours_override: 25 }       → treat holds as if they are 25h old (test 24h Recoup cutoff)
 *   { hours_override: 49 }       → test 48h notification trigger
 *   { hours_override: 384 }      → test day 16 Long Term tier
 *   { hours_override: 768 }      → test day 32 Long Term tier
 *   { hold_id: "abc", hours_override: 49 } → test a specific hold only
 *
 * Admin only. Never modifies notification_sent — always dry_run unless dry_run=false.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const MASTERCARE_CANONICALS = ["mastercare_recoup", "mastercare_alft", "mastercare_long_term"];

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const user = await base44.auth.me();
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const hoursOverride = typeof body.hours_override === 'number' ? body.hours_override : null;
    const holdIdFilter = body.hold_id || null;
    const dryRun = body.dry_run !== false; // default: dry run (safe)

    const now = new Date();

    // Effective "now" for simulation: if hours_override provided, shift backward so hold appears older
    // e.g. hours_override=49 means: pretend each hold started 49 hours ago relative to its actual start
    // Implementation: we move the cutoff window forward instead
    const effectiveCutoff48h = hoursOverride !== null
      ? new Date(now.getTime() - hoursOverride * 60 * 60 * 1000)
      : new Date(now.getTime() - 48 * 60 * 60 * 1000);

    const filter = { status: "active" };
    if (holdIdFilter) filter.id = holdIdFilter;

    const activeHolds = await base44.asServiceRole.entities.ResidentHoldEvent.filter(filter);

    if (activeHolds.length === 0) {
      return Response.json({ message: "No active holds found.", results: [] });
    }

    const payerAliases = await base44.asServiceRole.entities.PayerAlias.list();
    const billingProfiles = await base44.asServiceRole.entities.BillingProfile.list();
    const profileMap = Object.fromEntries(billingProfiles.map(p => [p.id, p]));
    const residentIds = [...new Set(activeHolds.map(h => h.resident_id))];
    const residents = await base44.asServiceRole.entities.Resident.filter({ id: { $in: residentIds } });
    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));

    const results = [];

    for (const hold of activeHolds) {
      const holdStart = new Date(hold.hold_start);

      // Compute simulated age
      const simulatedAgeMs = hoursOverride !== null
        ? hoursOverride * 60 * 60 * 1000
        : now - holdStart;
      const simulatedDaysOut = simulatedAgeMs / (1000 * 60 * 60 * 24);
      const simulatedHoursOut = simulatedAgeMs / (1000 * 60 * 60);
      const wouldTrigger48h = simulatedHoursOut >= 48;

      let canonical = (hold.payer_alias_canonical || "").toLowerCase();
      let aliasRecord = null;

      if (!canonical && hold.billing_profile_id) {
        const profile = profileMap[hold.billing_profile_id];
        if (profile?.payer_alias_id) {
          aliasRecord = payerAliases.find(a => a.id === profile.payer_alias_id);
          canonical = (aliasRecord?.canonical || "").toLowerCase();
        }
      } else {
        aliasRecord = payerAliases.find(a => a.canonical?.toLowerCase() === canonical) || null;
      }

      const isMasterCare = MASTERCARE_CANONICALS.includes(canonical);
      const resident = residentMap[hold.resident_id];
      const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown";

      // Determine billing tier for this simulated state
      let billingTier = "unknown";
      let billingNote = "";
      if (canonical === "mastercare_recoup") {
        if (simulatedHoursOut < 24) {
          billingTier = "full_100";
          billingNote = "Under 24h — full rate";
        } else {
          billingTier = "zero";
          billingNote = "Over 24h — $0 billing";
        }
      } else if (canonical === "mastercare_long_term" || canonical === "mastercare_alft") {
        if (simulatedDaysOut <= 15) {
          billingTier = "full_100";
          billingNote = "Days 1–15 — 100% billing";
        } else if (simulatedDaysOut <= 31) {
          billingTier = "half_50";
          billingNote = "Days 16–31 — 50% billing";
        } else {
          billingTier = "zero";
          billingNote = "Day 32+ — $0 billing";
        }
      } else {
        billingTier = "no_change";
        billingNote = "Non-MasterCare — no billing change";
      }

      const holdNotifEmail = aliasRecord?.hold_notification_email || null;

      // If not dry run and is MasterCare, would trigger 48h notification, and not yet sent
      let actionTaken = "none";
      if (!dryRun && isMasterCare && wouldTrigger48h && !hold.notification_sent && holdNotifEmail) {
        const testMode = Deno.env.get('TEST_MODE') === 'true';
        const testEmailOverride = Deno.env.get('TEST_EMAIL_OVERRIDE') || null;
        const recipientEmail = testMode && testEmailOverride ? testEmailOverride : holdNotifEmail;

        const payerLabel = aliasRecord?.alias || canonical;
        const holdReason = (hold.hold_reason || "").replace(/_/g, " ");
        const pingramApiKey = Deno.env.get('PINGRAM_API_KEY');

        if (!pingramApiKey) {
          actionTaken = "error:PINGRAM_API_KEY_not_configured";
        } else {
          const emailBody = `<p><strong>[TEST — hours_override=${hoursOverride}]</strong></p><p>Resident: ${residentName}<br/>Reason: ${holdReason}<br/>Simulated hours out: ${simulatedHoursOut.toFixed(1)}h<br/>Payer: ${payerLabel}</p>`;
          const pingramPayload = {
            type: 'sacseniorcarecrm_sms',
            to: { id: recipientEmail, number: '+10000000000', email: recipientEmail },
            email: {
              subject: `[TEST] 48-Hour Hold Notification — ${residentName} (${simulatedHoursOut.toFixed(0)}h simulated) — ${payerLabel}`,
              html: emailBody,
              senderName: 'Billing System',
              senderEmail: 'noreply@sacseniorcarecrm.com',
            },
            options: { email: { attachments: [] } },
          };
          const sendRes = await fetch('https://api.pingram.io/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${pingramApiKey}` },
            body: JSON.stringify(pingramPayload),
          });
          if (sendRes.ok) {
            await base44.asServiceRole.entities.ResidentHoldEvent.update(hold.id, {
              notification_sent: true,
              notification_sent_at: new Date().toISOString(),
            });
            actionTaken = `notification_sent_to:${recipientEmail}`;
          } else {
            const errText = await sendRes.text();
            actionTaken = `error:${sendRes.status}:${errText.slice(0, 200)}`;
          }
        }
      }

      results.push({
        hold_id: hold.id,
        resident_name: residentName,
        hold_reason: hold.hold_reason,
        canonical,
        is_mastercare: isMasterCare,
        simulated_hours_out: Math.round(simulatedHoursOut * 10) / 10,
        simulated_days_out: Math.round(simulatedDaysOut * 10) / 10,
        would_trigger_48h_notification: wouldTrigger48h,
        notification_already_sent: hold.notification_sent,
        billing_tier: billingTier,
        billing_note: billingNote,
        hold_notification_email: holdNotifEmail,
        action_taken: actionTaken,
        dry_run: dryRun,
      });
    }

    return Response.json({
      dry_run: dryRun,
      hours_override: hoursOverride,
      evaluated: results.length,
      results,
    });

  } catch (error) {
    console.error("[runHoldEvaluation] error:", error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});