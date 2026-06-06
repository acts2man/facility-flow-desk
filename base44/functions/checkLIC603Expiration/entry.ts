import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const USER_MILESTONES = [30, 15, 7, 3, 1];
const ALERT_TYPE_MAP = { 30: "expiring_30", 15: "expiring_15", 7: "expiring_7", 3: "expiring_3", 1: "expiring_1" };

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);

  const user = await base44.auth.me().catch(() => null);
  if (user && user.role !== 'admin') {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayStr = today.toISOString().slice(0, 10);

  const [records, residents, users, existingAlerts] = await Promise.all([
    base44.asServiceRole.entities.LIC603Record.list(),
    base44.asServiceRole.entities.Resident.list(),
    base44.asServiceRole.entities.User.list(),
    base44.asServiceRole.entities.LIC603Alert.filter({ alert_date: todayStr }),
  ]);

  const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));
  const userUsers   = users.filter(u => u.role === 'user');
  const adminUsers  = users.filter(u => u.role === 'admin');

  // One record per resident — use latest
  const latestByResident = {};
  for (const rec of records) {
    const existing = latestByResident[rec.resident_id];
    if (!existing || new Date(rec.created_date) > new Date(existing.created_date)) {
      latestByResident[rec.resident_id] = rec;
    }
  }

  const existingKeys = new Set(existingAlerts.map(a => `${a.record_id}|${a.alert_type}|${a.target_role}`));

  const alertsToCreate = [];
  const emailsToSend   = [];

  for (const rec of Object.values(latestByResident)) {
    // Skip if a renewed document has been uploaded (document_url present and expiry in the future)
    if (rec.document_url && rec.expiration_date && new Date(rec.expiration_date) > today) {
      const daysCheck = Math.round((new Date(rec.expiration_date) - today) / 86400000);
      if (daysCheck > 30) continue; // still plenty of time, skip all alerts
    }

    if (!rec.expiration_date) continue;

    const expDate = new Date(rec.expiration_date);
    expDate.setHours(0, 0, 0, 0);
    const daysLeft = Math.round((expDate - today) / 86400000);

    const resident = residentMap[rec.resident_id];
    if (!resident) continue;
    const residentName = `${resident.first_name} ${resident.last_name}`;

    const isMilestone = USER_MILESTONES.includes(daysLeft);
    const isExpired   = daysLeft < 0;

    if (isMilestone || isExpired) {
      const alertType = daysLeft >= 0 ? (ALERT_TYPE_MAP[daysLeft] || "expired") : "expired";

      const userKey = `${rec.id}|${alertType}|rsc`;
      if (!existingKeys.has(userKey)) {
        const routineRoles = ['resident_services_coordinator', 'compliance_manager', 'home_admin'];
        for (const role of routineRoles) {
          alertsToCreate.push({
            record_id: rec.id,
            resident_id: rec.resident_id,
            resident_name: residentName,
            expiration_date: rec.expiration_date,
            alert_type: alertType,
            days_until_expiry: daysLeft,
            target_role: role,
            is_read: false,
            alert_date: todayStr,
          });
        }

        const subject = daysLeft >= 0
          ? `⚠️ LIC 603 Expiring in ${daysLeft} day${daysLeft !== 1 ? 's' : ''} — ${residentName}`
          : `🚨 LIC 603 EXPIRED — ${residentName}`;
        const body = `
          <p>This is an automated alert from your resident management system.</p>
          <p><strong>Resident:</strong> ${residentName}</p>
          <p><strong>LIC 603 Expiration Date:</strong> ${rec.expiration_date}</p>
          <p><strong>Status:</strong> ${daysLeft >= 0 ? `Expires in ${daysLeft} day${daysLeft !== 1 ? 's' : ''}` : `EXPIRED ${Math.abs(daysLeft)} day${Math.abs(daysLeft) !== 1 ? 's' : ''} ago`}</p>
          <p>Please log in, obtain the renewed LIC 603, and upload the signed document as soon as possible.</p>
        `;
        for (const u of userUsers) {
          if (u.email) emailsToSend.push({ to: u.email, subject, body });
        }
      }

      // Admin escalation at 3 days or less
      if (daysLeft <= 3) {
        const adminKey = `${rec.id}|admin_escalation|home_director`;
        if (!existingKeys.has(adminKey)) {
          alertsToCreate.push({
            record_id: rec.id,
            resident_id: rec.resident_id,
            resident_name: residentName,
            expiration_date: rec.expiration_date,
            alert_type: 'admin_escalation',
            days_until_expiry: daysLeft,
            target_role: 'home_director',
            is_read: false,
            alert_date: todayStr,
          });

          const adminSubject = daysLeft >= 0
            ? `🚨 Admin Escalation: LIC 603 expiring in ${daysLeft} day${daysLeft !== 1 ? 's' : ''} — ${residentName}`
            : `🚨 Admin Escalation: LIC 603 EXPIRED & unsigned — ${residentName}`;
          const adminBody = `
            <p><strong>ESCALATION:</strong> This LIC 603 has not been renewed and a new signed document has not been uploaded.</p>
            <p><strong>Resident:</strong> ${residentName}</p>
            <p><strong>Expiration Date:</strong> ${rec.expiration_date}</p>
            <p><strong>Status:</strong> ${daysLeft >= 0 ? `Expires in ${daysLeft} day${daysLeft !== 1 ? 's' : ''}` : `EXPIRED ${Math.abs(daysLeft)} day${Math.abs(daysLeft) !== 1 ? 's' : ''} ago`}</p>
            <p>Please follow up and ensure the updated document is scanned and uploaded immediately.</p>
          `;
          for (const a of adminUsers) {
            if (a.email) emailsToSend.push({ to: a.email, subject: adminSubject, body: adminBody });
          }
        }
      }
    }
  }

  if (alertsToCreate.length > 0) {
    await base44.asServiceRole.entities.LIC603Alert.bulkCreate(alertsToCreate);
  }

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
    alerts_created: alertsToCreate.length,
    emails_sent: emailsSent,
    checked_records: Object.keys(latestByResident).length,
    date: todayStr,
  });
});
