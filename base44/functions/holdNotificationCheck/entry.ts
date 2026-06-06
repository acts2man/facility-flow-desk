/**
 * holdNotificationCheck
 * Runs every 5 minutes.
 *
 * Two jobs:
 *  1. 48-HOUR HOLD NOTIFICATION: For active MasterCare holds that have been
 *     out 48+ hours, send one notification email (guarded by notification_sent flag).
 *     ONLY fires for reasons: emergency_room, admitted_hospital, discharged_snf
 *     NEVER fires for: awol_elopement, signed_out_self, signed_out_other, other
 *
 *  2. RETURN NOTIFICATION: For holds just marked "returned" with return_notification_sent=false,
 *     send a return notification email with discharge doc attachment if available.
 *
 * Email format:
 *   Subject: Notification - Resident Name - MasterCare
 *   Body: Resident name / Facility name (no # prefix) / Payer / Date / Reason
 *   Footer: Do not reply — send all comms to Billing@sacseniorcarecrm.com
 *
 *   Long-term residents: discharge paperwork notice only (no recoup re-auth language)
 *   Recoup residents: full re-auth language included
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const MASTERCARE_CANONICALS = ["mastercare_recuperative", "mastercare_long_term"];
const DEFAULT_NOTIFICATION_REASONS = ["emergency_room", "admitted_hospital", "discharged_snf"];
const REASON_LABELS = {
  emergency_room:    "Sent To Emergency Room",
  admitted_hospital: "Admitted to Hospital",
  discharged_snf:    "Discharged to SNF",
  returned:          "Returned to the facility",
};

// Strip leading "#31 " style prefixes from facility names
function cleanFacilityName(name) {
  return (name || "").replace(/^#\d+\s*/, "").trim();
}

// Normalize "MasterCare Long-Term" / "MasterCare Long Term" → "MasterCare"
// Also fix RECOUP → Recuperative spelling
function cleanPayerLabel(label) {
  return (label || "")
    .replace(/\s+Long[- ]?Term/i, "")
    .replace(/RECOUP/i, "Recuperative")
    .trim();
}

async function getFacilityInfo(base44, facilityId) {
  if (!facilityId) return { name: "", address: "" };
  try {
    const facs = await base44.asServiceRole.entities.Facility.filter({ id: facilityId });
    return { name: cleanFacilityName(facs[0]?.name || ""), address: facs[0]?.address || "" };
  } catch { return { name: "", address: "" }; }
}

// Derives the resident's current facility via Assignment → Bed → Room → Facility (Architecture Rule #1).
// Falls back to assigned_facility_id only if no active assignment is found.
async function getFacilityFromAssignment(base44, resident) {
  try {
    const assignments = await base44.asServiceRole.entities.Assignment.filter({
      resident_id: resident.id,
      status: 'active',
    });
    const assignment = assignments?.sort((a, b) => new Date(b.start_date) - new Date(a.start_date))[0];
    if (assignment?.bed_id) {
      const beds = await base44.asServiceRole.entities.Bed.filter({ id: assignment.bed_id });
      const bed = beds?.[0];
      if (bed?.room_id) {
        const rooms = await base44.asServiceRole.entities.Room.filter({ id: bed.room_id });
        const room = rooms?.[0];
        if (room?.facility_id) {
          const facs = await base44.asServiceRole.entities.Facility.filter({ id: room.facility_id });
          if (facs?.[0]) {
            return { name: cleanFacilityName(facs[0].name || ""), address: facs[0].address || "" };
          }
        }
      }
    }
    // No active assignment found — fall back to denormalized field with a warning
    console.warn(`[holdNotificationCheck] No active assignment for resident ${resident.id} — falling back to assigned_facility_id`);
    return getFacilityInfo(base44, resident.assigned_facility_id);
  } catch (err) {
    console.warn(`[holdNotificationCheck] Assignment chain lookup failed for resident ${resident.id}: ${err.message}`);
    return getFacilityInfo(base44, resident.assigned_facility_id);
  }
}

async function sendViaPingram(pingramApiKey, recipientEmail, subject, htmlBody, attachments = []) {
  const res = await fetch('https://api.pingram.io/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${pingramApiKey}` },
    body: JSON.stringify({
      type: 'sacseniorcarecrm_sms',
      to: { id: recipientEmail, number: '+10000000000', email: recipientEmail },
      email: {
        subject,
        html: htmlBody,
        senderName: 'Billing System',
        senderEmail: 'noreply@sacseniorcarecrm.com',
      },
      options: { email: { attachments } },
    }),
  });
  return res;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Allow scheduled trigger (no user) or admin manual trigger
    let isAdmin = false;
    try {
      const user = await base44.auth.me();
      isAdmin = user?.role === 'admin';
    } catch {
      isAdmin = true;
    }
    if (!isAdmin) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const pingramApiKey = Deno.env.get('PINGRAM_API_KEY');
    if (!pingramApiKey) {
      return Response.json({ error: 'PINGRAM_API_KEY not configured' }, { status: 500 });
    }

    const now = new Date();
    const cutoff48h = new Date(now.getTime() - 48 * 60 * 60 * 1000);

    // Load active holds not yet notified (48h check)
    const activeHolds = await base44.asServiceRole.entities.ResidentHoldEvent.filter({
      status: "active",
      notification_sent: false,
    });

    // Load returned holds not yet sent a return notification
    const returnedHolds = await base44.asServiceRole.entities.ResidentHoldEvent.filter({
      status: "returned",
      return_notification_sent: false,
    });

    if (activeHolds.length === 0 && returnedHolds.length === 0) {
      return Response.json({ notified: 0, return_notified: 0, skipped: 0, message: "No pending hold notifications." });
    }

    const payerAliases = await base44.asServiceRole.entities.PayerAlias.list();
    const aliasMap = Object.fromEntries(payerAliases.map(a => [a.id, a]));
    const billingProfiles = await base44.asServiceRole.entities.BillingProfile.list();
    const profileMap = Object.fromEntries(billingProfiles.map(p => [p.id, p]));

    const allHolds = [...activeHolds, ...returnedHolds];
    const residentIds = [...new Set(allHolds.map(h => h.resident_id))];
    const residents = residentIds.length > 0
      ? await base44.asServiceRole.entities.Resident.filter({ id: { $in: residentIds } })
      : [];
    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));

    const notified = [];
    const skipped = [];

    // ── JOB 1: 48-hour notifications ─────────────────────────────────────────
    for (const hold of activeHolds) {
      try {
      const holdStart = new Date(hold.hold_start);

      if (holdStart > cutoff48h) {
        skipped.push({ hold_id: hold.id, reason: "not_yet_48h" });
        continue;
      }

      // Resolve payer canonical + alias record
      let canonical = (hold.payer_alias_canonical || "").toLowerCase();
      let aliasRecord = null;

      if (!canonical && hold.billing_profile_id) {
        const profile = profileMap[hold.billing_profile_id];
        if (profile?.payer_alias_id) {
          aliasRecord = aliasMap[profile.payer_alias_id];
          canonical = (aliasRecord?.canonical || "").toLowerCase();
        }
      } else {
        aliasRecord = payerAliases.find(a => a.canonical?.toLowerCase() === canonical) || null;
      }

      if (!MASTERCARE_CANONICALS.includes(canonical)) {
        skipped.push({ hold_id: hold.id, reason: `non_mastercare_payer (${canonical || "unknown"})` });
        continue;
      }

      // Enforce notification reason whitelist
      const allowedReasons = (aliasRecord?.notify_for_hold_reasons?.length > 0)
        ? aliasRecord.notify_for_hold_reasons
        : DEFAULT_NOTIFICATION_REASONS;
      if (!allowedReasons.includes(hold.hold_reason)) {
        skipped.push({ hold_id: hold.id, reason: `excluded_reason (${hold.hold_reason})` });
        continue;
      }

      const rawRecipient = aliasRecord?.hold_notification_email || null;
      if (!rawRecipient) {
        console.warn(`[holdNotificationCheck] No hold_notification_email for "${aliasRecord?.alias || canonical}" — skipping.`);
        skipped.push({ hold_id: hold.id, reason: `no_hold_notification_email (${canonical})` });
        continue;
      }

      const testMode = Deno.env.get('TEST_MODE') === 'true';
      const testEmailOverride = Deno.env.get('TEST_EMAIL_OVERRIDE') || null;
      const recipientEmail = testMode && testEmailOverride ? testEmailOverride : rawRecipient;

      const resident = residentMap[hold.resident_id];
      const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown Resident";
      const facilityInfo = await getFacilityFromAssignment(base44, resident);
      const facilityName = cleanFacilityName(facilityInfo.name);
      const facilityAddress = facilityInfo.address;
      const payerLabel = cleanPayerLabel(aliasRecord?.alias || canonical);
      const reasonLabel = REASON_LABELS[hold.hold_reason] || hold.hold_reason || "Unknown";
      const eventDate = holdStart.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });

      const emailBody = `
<p>Dear MasterCare,</p>
<p>This is an automated notification that the following resident has been absent from the facility for 48 hours or more.</p>
<p>
  <strong>Resident:</strong> ${residentName}<br/>
  <strong>Facility:</strong> ${facilityName || "N/A"}<br/>
  <strong>Address:</strong> ${facilityAddress || "N/A"}<br/>
  <strong>Date of Absence:</strong> ${eventDate}<br/>
  <strong>Reason:</strong> ${reasonLabel}<br/>
  <strong>Payer Program:</strong> ${payerLabel}
</p>

<p>Regards,<br/>Billing System</p>
<br/>
<p><em>Do not reply to this email. Please send all communications to Billing@sacseniorcarecrm.com</em></p>
`;

      const notifSubject = `Notification — ${residentName} — MasterCare`;
      const sendRes = await sendViaPingram(pingramApiKey, recipientEmail, notifSubject, emailBody);
      if (!sendRes.ok) {
        const errText = await sendRes.text();
        skipped.push({ hold_id: hold.id, reason: `pingram_error:${sendRes.status}:${errText.slice(0, 200)}` });
        continue;
      }

      await base44.asServiceRole.entities.ResidentHoldEvent.update(hold.id, {
        notification_sent: true,
        notification_sent_at: new Date().toISOString(),
      });

      notified.push({ hold_id: hold.id, resident_id: hold.resident_id, canonical, sent_to: recipientEmail });
      } catch (err) {
        skipped.push({ hold_id: hold.id, reason: `error: ${err.message}` });
      }
    }

    // ── JOB 2: Return notifications ───────────────────────────────────────────
    const returnNotified = [];
    const returnSkipped = [];

    for (const hold of returnedHolds) {
      try {
      // Skip if out less than 24 hours
      if (hold.hold_start && hold.hold_end) {
        const hoursOut = (new Date(hold.hold_end) - new Date(hold.hold_start)) / (1000 * 60 * 60);
        if (hoursOut < 24) {
          returnSkipped.push({ hold_id: hold.id, reason: `under_24h_out (${hoursOut.toFixed(1)}h)` });
          await base44.asServiceRole.entities.ResidentHoldEvent.update(hold.id, {
            return_notification_sent: true,
            return_notification_sent_at: new Date().toISOString(),
          });
          continue;
        }
      }

      let canonical = (hold.payer_alias_canonical || "").toLowerCase();
      let aliasRecord = null;

      if (!canonical && hold.billing_profile_id) {
        const profile = profileMap[hold.billing_profile_id];
        if (profile?.payer_alias_id) {
          aliasRecord = aliasMap[profile.payer_alias_id];
          canonical = (aliasRecord?.canonical || "").toLowerCase();
        }
      } else {
        aliasRecord = payerAliases.find(a => a.canonical?.toLowerCase() === canonical) || null;
      }

      if (!MASTERCARE_CANONICALS.includes(canonical)) {
        returnSkipped.push({ hold_id: hold.id, reason: `non_mastercare (${canonical})` });
        continue;
      }

      const rawRecipient = aliasRecord?.hold_notification_email || null;
      if (!rawRecipient) {
        returnSkipped.push({ hold_id: hold.id, reason: `no_hold_notification_email (${canonical})` });
        continue;
      }

      const testMode = Deno.env.get('TEST_MODE') === 'true';
      const testEmailOverride = Deno.env.get('TEST_EMAIL_OVERRIDE') || null;
      const recipientEmail = testMode && testEmailOverride ? testEmailOverride : rawRecipient;

      const resident = residentMap[hold.resident_id];
      const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown Resident";
      const facilityInfo = await getFacilityFromAssignment(base44, resident);
      const facilityName = cleanFacilityName(facilityInfo.name);
      const facilityAddress = facilityInfo.address;
      const payerLabel = cleanPayerLabel(aliasRecord?.alias || canonical);
      const returnDate = hold.hold_end
        ? new Date(hold.hold_end).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })
        : new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

      const totalHoursOut = hold.hold_start && hold.hold_end
        ? (new Date(hold.hold_end) - new Date(hold.hold_start)) / (1000 * 60 * 60)
        : null;
      const daysOutDisplay = totalHoursOut !== null ? (totalHoursOut / 24).toFixed(1) : "Unknown";

      // If discharge is pending override, send a different notification (no attachment)
      if (hold.discharge_pending_doc) {
        const pendingSubject = `Resident Return Notification (Discharge Pending) — MasterCare`;
        const pendingBody = `
<p>Dear MasterCare,</p>
<p>This is an automated notification that the following resident has returned to the facility. Please note that discharge documentation is <strong>pending</strong> and will be provided as soon as it is available.</p>
<p>
  <strong>Resident:</strong> ${residentName}<br/>
  <strong>Facility:</strong> ${facilityName || "N/A"}<br/>
  <strong>Return Date:</strong> ${returnDate}<br/>
  <strong>Total Days Out:</strong> ${daysOutDisplay} days<br/>
  <strong>Payer Program:</strong> ${payerLabel}
</p>
<p>Discharge documentation is pending. We will send a follow-up notification with the attached documents once received.</p>
<br/>
<p><em>*Do not reply to this email, please send all communications to Billing@sacseniorcarecrm.com</em></p>
`;
        const sendRes = await sendViaPingram(pingramApiKey, recipientEmail, pendingSubject, pendingBody);
        if (!sendRes.ok) {
          const errText = await sendRes.text();
          returnSkipped.push({ hold_id: hold.id, reason: `pingram_error:${sendRes.status}:${errText.slice(0, 200)}` });
          continue;
        }
        await base44.asServiceRole.entities.ResidentHoldEvent.update(hold.id, {
          return_notification_sent: true,
          return_notification_sent_at: new Date().toISOString(),
        });
        returnNotified.push({ hold_id: hold.id, resident_id: hold.resident_id, canonical, sent_to: recipientEmail, note: "discharge_pending_email" });
        continue;
      }

      // Recuperative residents get re-auth language; long-term residents do not
      const isRecoup = canonical === "mastercare_recuperative";
      const bottomSection = isRecoup
        ? `<p><strong>Please see the attached discharge paperwork and begin re-authorization or authorization restart, as of the return date listed above, as applicable under MasterCare Recuperative guidelines.</strong></p>
<p><strong>Please email the new Recuperative Agreement to: Billing@sacseniorcarecrm.com for signature.</strong></p>`
        : `<p><strong>Please see the attached discharge paperwork.</strong></p>`;

      const returnEmailBody = `
<p>Dear MasterCare,</p>
<p>This is an automated notification that the following resident has returned to the facility.</p>
<p>
  <strong>Resident:</strong> ${residentName}<br/>
  <strong>Facility:</strong> ${facilityName || "N/A"}<br/>
  <strong>Address:</strong> ${facilityAddress || "N/A"}<br/>
  <strong>Return Date:</strong> ${returnDate}<br/>
  <strong>Total Days Out:</strong> ${daysOutDisplay} days<br/>
  <strong>Payer Program:</strong> ${payerLabel}
</p>
${bottomSection}
<br/>
<p><em>*Do not reply to this email, please send all communications to Billing@sacseniorcarecrm.com</em></p>
`;

      const returnSubject = `Resident Return Notification — MasterCare`;
      const sendRes = await sendViaPingram(pingramApiKey, recipientEmail, returnSubject, returnEmailBody);
      if (!sendRes.ok) {
        const errText = await sendRes.text();
        returnSkipped.push({ hold_id: hold.id, reason: `pingram_error:${sendRes.status}:${errText.slice(0, 200)}` });
        continue;
      }

      await base44.asServiceRole.entities.ResidentHoldEvent.update(hold.id, {
        return_notification_sent: true,
        return_notification_sent_at: new Date().toISOString(),
      });

      returnNotified.push({ hold_id: hold.id, resident_id: hold.resident_id, canonical, sent_to: recipientEmail });
      } catch (err) {
        returnSkipped.push({ hold_id: hold.id, reason: `error: ${err.message}` });
      }
    }

    console.log(`[holdNotificationCheck] 48h_notified=${notified.length}, return_notified=${returnNotified.length}, skipped=${skipped.length + returnSkipped.length}`);

    return Response.json({
      notified: notified.length,
      return_notified: returnNotified.length,
      skipped: skipped.length,
      return_skipped: returnSkipped.length,
      details: { notified, return_notified: returnNotified, skipped, return_skipped: returnSkipped },
    });

  } catch (error) {
    console.error("[holdNotificationCheck] fatal:", error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});