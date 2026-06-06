/**
 * checkReceiptOverdue
 *
 * Runs hourly to check for overdue receipt submissions.
 * If a receipt is overdue:
 * 1. Update status to 'overdue'
 * 2. Send alert email to accounting managers and app managers
 * 3. Create SystemAlert
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

async function sendViaPingram(apiKey, recipientEmail, subject, htmlBody) {
  const res = await fetch('https://api.pingram.io/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({
      type: 'sacseniorcarecrm_sms',
      to: { id: recipientEmail, email: recipientEmail },
      email: {
        subject,
        html: htmlBody,
        senderName: 'Accounting System',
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

    const now = new Date();
    const pingramApiKey = Deno.env.get('PINGRAM_API_KEY');

    // Find all pending receipts where due_date < now
    const pendingReceipts = await base44.asServiceRole.entities.ReceiptPending.filter({
      status: { $in: ['pending', 'submitted'] },
      due_date: { $lt: now.toISOString() },
    });

    if (pendingReceipts.length === 0) {
      return Response.json({ checked: 0, marked_overdue: 0 });
    }

    // Fetch related data in parallel
    const cardholderIds = [...new Set(pendingReceipts.map(r => r.cardholder_id))];
    const llcIds = [...new Set(pendingReceipts.map(r => r.llc_id))];

    const [cardholders, users, llcs, facilities] = await Promise.all([
      base44.asServiceRole.entities.CardHolder.filter({ id: { $in: cardholderIds } }),
      base44.asServiceRole.entities.User.list(),
      base44.asServiceRole.entities.LLC.filter({ llc_id: { $in: llcIds } }),
      base44.asServiceRole.entities.Facility.list(),
    ]);

    const cardholderMap = Object.fromEntries(cardholders.map(c => [c.id, c]));
    const llcMap = Object.fromEntries(llcs.map(l => [l.llc_id, l]));
    const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));
    const notifyUsers = users.filter(u =>
      u.email && (u.functional_role === 'accounting_manager' || u.functional_role === 'app_manager')
    );

    let markedOverdue = 0;

    for (const receipt of pendingReceipts) {
      const cardholder = cardholderMap[receipt.cardholder_id];
      if (!cardholder) continue;

      // Mark as overdue
      await base44.asServiceRole.entities.ReceiptPending.update(receipt.id, { status: 'overdue' });

      // Create SystemAlert
      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'compliance',
        alert_type: 'receipt_overdue',
        severity: 'warning',
        resident_id: null,
        triggered_at: new Date().toISOString(),
        triggered_by_action: 'checkReceiptOverdue',
        grace_period_minutes: 0,
        title: `Receipt overdue: ${cardholder.name} — $${receipt.amount.toFixed(2)}`,
        description: `Receipt for $${receipt.amount.toFixed(2)} charge at ${receipt.vendor_name} on ${receipt.transaction_date} was due by ${receipt.due_date} but was not submitted. Amount: $${receipt.amount.toFixed(2)}.`,
        context_key: `receipt_overdue_${receipt.id}`,
      });

      markedOverdue++;

      // Send email to accounting managers
      if (notifyUsers.length > 0 && pingramApiKey) {
        const llc = llcMap[receipt.llc_id];
        const facility = receipt.facility_id ? facilityMap[receipt.facility_id] : null;
        const subject = `⚠️ Overdue Receipt — ${cardholder.name} ($${receipt.amount.toFixed(2)})`;
        const html = `
<p><strong>Receipt Submission Overdue</strong></p>
<table style="border-collapse: collapse; width: 100%;">
  <tr><td style="padding: 4px 8px; font-weight: bold;">Cardholder:</td><td style="padding: 4px 8px;">${cardholder.name}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Amount:</td><td style="padding: 4px 8px;">$${receipt.amount.toFixed(2)}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Vendor:</td><td style="padding: 4px 8px;">${receipt.vendor_name}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Transaction Date:</td><td style="padding: 4px 8px;">${receipt.transaction_date}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">Due Date:</td><td style="padding: 4px 8px;">${new Date(receipt.due_date).toLocaleString()}</td></tr>
  <tr><td style="padding: 4px 8px; font-weight: bold;">LLC:</td><td style="padding: 4px 8px;">${llc?.name || 'N/A'}</td></tr>
  ${facility ? `<tr><td style="padding: 4px 8px; font-weight: bold;">Facility:</td><td style="padding: 4px 8px;">${facility.name}</td></tr>` : ''}
</table>
<p style="margin-top: 16px;"><strong>Action Required:</strong> Contact cardholder ${cardholder.name} to collect receipt.</p>
`;

        for (const u of notifyUsers) {
          await sendViaPingram(pingramApiKey, u.email, subject, html);
        }
      }

      console.log(`[checkReceiptOverdue] ✓ Marked overdue: ${receipt.id}`);
    }

    return Response.json({ checked: pendingReceipts.length, marked_overdue: markedOverdue });

  } catch (error) {
    console.error('[checkReceiptOverdue] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});