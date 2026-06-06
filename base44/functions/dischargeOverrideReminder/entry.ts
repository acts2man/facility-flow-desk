/**
 * dischargeOverrideReminder
 * Runs every hour. Checks holds with discharge_pending_doc=true and sends
 * reminder emails at 24h, 48h, 72h to all manager-level users.
 * At 72h, creates a ResidentAlert and marks the hold as escalated.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const OVERRIDE_ROLE_LABELS = {
  home_admin: "Home Admin",
  home_director: "Home Director",
  executive_director: "Executive Director",
  compliance_manager: "Compliance Manager",
  accounting_manager: "Accounting Manager",
  app_manager: "App Manager",
};

const OVERRIDE_REASON_LABELS = {
  hospital_no_docs: "Hospital has not provided documents yet",
  after_hours: "After-hours return",
  emergency: "Emergency return",
  other: "Other",
};

function cleanFacilityName(name) {
  return (name || "").replace(/^#\d+\s*/, "").trim();
}

async function sendViaPingram(apiKey, recipientEmail, subject, htmlBody) {
  const res = await fetch('https://api.pingram.io/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({
      type: 'sacseniorcarecrm_sms',
      to: { id: recipientEmail, number: '+10000000000', email: recipientEmail },
      email: {
        subject,
        html: htmlBody,
        senderName: 'Compliance System',
        senderEmail: 'noreply@sacseniorcarecrm.com',
      },
    }),
  });
  return res.ok;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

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
    const testMode = Deno.env.get('TEST_MODE') === 'true';
    const testEmailOverride = Deno.env.get('TEST_EMAIL_OVERRIDE') || null;

    const now = new Date();

    // Load all holds with pending discharge docs
    const pendingHolds = await base44.asServiceRole.entities.ResidentHoldEvent.filter({
      discharge_override: true,
      discharge_pending_doc: true,
      status: "returned",
    });

    if (pendingHolds.length === 0) {
      return Response.json({ processed: 0, message: "No pending discharge overrides." });
    }

    // Load manager-level users to notify
    const allUsers = await base44.asServiceRole.entities.User.list();
    const notifyUsers = allUsers.filter(u =>
      (u.email) && (
        (u.functional_role && Object.keys(OVERRIDE_ROLE_LABELS).includes(u.functional_role)) ||
        u.role === 'admin'
      )
    );

    const residentIds = [...new Set(pendingHolds.map(h => h.resident_id))];
    const residents = await base44.asServiceRole.entities.Resident.filter({ id: { $in: residentIds } });
    const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));

    const facilityIds = [...new Set(residents.map(r => r.assigned_facility_id).filter(Boolean))];
    const facilities = facilityIds.length > 0
      ? await base44.asServiceRole.entities.Facility.filter({ id: { $in: facilityIds } })
      : [];
    const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));

    const processed = [];
    const skipped = [];

    for (const hold of pendingHolds) {
      const overrideAt = new Date(hold.discharge_override_at);
      const hoursElapsed = (now - overrideAt) / (1000 * 60 * 60);
      const sentMilestones = hold.discharge_doc_reminders_sent || [];

      const milestones = [
        { key: "24h", hours: 24 },
        { key: "48h", hours: 48 },
        { key: "72h", hours: 72 },
      ];

      const newMilestones = [];

      for (const { key, hours } of milestones) {
        if (hoursElapsed >= hours && !sentMilestones.includes(key)) {
          newMilestones.push(key);
        }
      }

      if (newMilestones.length === 0) {
        skipped.push({ hold_id: hold.id, reason: "no_new_milestones" });
        continue;
      }

      const resident = residentMap[hold.resident_id];
      const residentName = resident ? `${resident.first_name} ${resident.last_name}` : "Unknown Resident";
      const facility = resident?.assigned_facility_id ? facilityMap[resident.assigned_facility_id] : null;
      const facilityName = cleanFacilityName(facility?.name || "Unknown Facility");
      const overrideByEmail = hold.discharge_override_by || "Unknown";
      const overrideReason = OVERRIDE_REASON_LABELS[hold.discharge_override_reason] || hold.discharge_override_reason || "Unknown";
      const overrideDate = overrideAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });
      const expectedDate = hold.discharge_override_expected_date || "Not specified";
      const overrideNotes = hold.discharge_override_notes || "";

      for (const milestone of newMilestones) {
        const isEscalation = milestone === "72h";
        const urgencyLabel = isEscalation ? "🚨 ESCALATION — 72 Hours" : milestone === "48h" ? "⚠ Reminder — 48 Hours" : "📋 Reminder — 24 Hours";

        const subject = `${isEscalation ? "[ESCALATION] " : ""}Discharge Document Required — ${residentName} — ${milestone} Overdue`;

        const html = `
<p><strong>${urgencyLabel}: Discharge Documentation Still Pending</strong></p>
<p>This is an automated compliance reminder. The following resident was returned to the facility without discharge documentation. This document is still required.</p>
<table style="border-collapse: collapse; width: 100%;">
  <tr><td style="padding: 4px 8px; font-weight: bold;">Resident:</td><td style="padding: 4px 8px;">${residentName}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Facility:</td><td style="padding: 4px 8px;">${facilityName}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Return Date:</td><td style="padding: 4px 8px;">${overrideDate}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Override Performed By:</td><td style="padding: 4px 8px;">${overrideByEmail}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Override Reason:</td><td style="padding: 4px 8px;">${overrideReason}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Notes at Override:</td><td style="padding: 4px 8px;">${overrideNotes}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Expected Upload Date:</td><td style="padding: 4px 8px;">${expectedDate}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Hours Overdue:</td><td style="padding: 4px 8px;">${Math.floor(hoursElapsed)}h</td></tr>
</table>
${isEscalation ? `
<p style="color: red; font-weight: bold;">This is a 72-hour escalation. A compliance alert has been added to the resident's record. Immediate action is required.</p>
` : ""}
<p>Please upload the discharge document in the resident's billing record immediately.</p>
<br/>
<p><em>Do not reply to this email. Compliance System — SAC Senior Care CRM</em></p>
`;

        // Send to all manager-level users
        let sentCount = 0;
        for (const u of notifyUsers) {
          const recipient = testMode && testEmailOverride ? testEmailOverride : u.email;
          const ok = await sendViaPingram(pingramApiKey, recipient, subject, html);
          if (ok) sentCount++;
        }

        // At 72h: create ResidentAlert and mark escalated
        if (isEscalation && !hold.discharge_72h_escalated) {
          await base44.asServiceRole.entities.ResidentAlert.create({
            resident_id: hold.resident_id,
            alert_type: "compliance",
            label: `⚠ Discharge document overdue 72h — return override by ${overrideByEmail} on ${overrideDate}`,
            start_date: now.toISOString().slice(0, 10),
            is_active: true,
            notes: `Resident was returned without discharge documentation (override reason: ${overrideReason}). Document not uploaded after 72 hours. Override notes: ${overrideNotes}`,
            source_hold_event_id: hold.id,
          });
        }

        processed.push({ hold_id: hold.id, milestone, sent_to: sentCount });
      }

      // Update hold with sent milestones
      const updatedMilestones = [...sentMilestones, ...newMilestones];
      const updates = {
        discharge_doc_reminders_sent: updatedMilestones,
      };
      if (newMilestones.includes("72h") && !hold.discharge_72h_escalated) {
        updates.discharge_72h_escalated = true;
      }
      await base44.asServiceRole.entities.ResidentHoldEvent.update(hold.id, updates);
    }

    console.log(`[dischargeOverrideReminder] processed=${processed.length}, skipped=${skipped.length}`);
    return Response.json({ processed: processed.length, skipped: skipped.length, details: { processed, skipped } });

  } catch (error) {
    console.error("[dischargeOverrideReminder] fatal:", error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});