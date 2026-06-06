import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * notifyCardHolderContacts
 * Triggered by entity automation on BankTransaction create.
 *
 * When a new BankTransaction has card_last_four populated and status = pending_coding:
 *   1. Finds the matching CardHolder by card_last_four
 *   2. Queries active CardHolderContacts with notification_email = true
 *   3. Sends each contact an email via Resend
 *   4. Sets notified_at on the BankTransaction
 */

function formatDate(dateStr) {
  if (!dateStr) return 'N/A';
  try {
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  } catch (_) {
    return dateStr;
  }
}

function formatAmount(amount) {
  return '$' + Math.abs(amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function buildEmailHtml({ contactName, cardNickname, txDate, txAmount, vendorName, description }) {
  return `
<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"></head>
<body style="font-family: Arial, sans-serif; font-size: 14px; color: #1a1a1a; line-height: 1.6; max-width: 640px; margin: 0 auto; padding: 20px;">

  <p>Hi ${contactName},</p>

  <p>A transaction has been posted to your card and is pending receipt submission.</p>

  <table cellpadding="0" cellspacing="0" border="0" style="width: 100%; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 16px 0;">
    <tr><td style="padding: 6px 0; font-weight: 600; width: 140px; color: #64748b; font-size: 13px;">Card</td><td style="font-size: 14px;">${cardNickname}</td></tr>
    <tr><td style="padding: 6px 0; font-weight: 600; color: #64748b; font-size: 13px;">Date</td><td style="font-size: 14px;">${txDate}</td></tr>
    <tr><td style="padding: 6px 0; font-weight: 600; color: #64748b; font-size: 13px;">Amount</td><td style="font-size: 14px; font-weight: 700; color: #1e293b;">${txAmount}</td></tr>
    <tr><td style="padding: 6px 0; font-weight: 600; color: #64748b; font-size: 13px;">Vendor</td><td style="font-size: 14px;">${vendorName || 'N/A'}</td></tr>
    <tr><td style="padding: 6px 0; font-weight: 600; color: #64748b; font-size: 13px;">Description</td><td style="font-size: 13px; color: #475569;">${description || 'N/A'}</td></tr>
  </table>

  <p>Please submit your receipt as soon as possible so this transaction can be properly coded.</p>

  <hr style="border: none; border-top: 1px solid #e0e0e0; margin: 24px 0;" />

  <table cellpadding="0" cellspacing="0" border="0" style="font-size: 13px; color: #444;">
    <tr>
      <td style="border-left: 3px solid #2563eb;">&nbsp;&nbsp;</td>
      <td style="padding-left: 12px;">
        <div style="font-weight: 700; font-size: 14px; color: #1a1a1a;">Accounting Department</div>
        <div style="color: #555; font-size: 13px;">Sacramento Senior Care</div>
        <div style="margin-top: 4px;">
          <a href="mailto:accounting@sacseniorcarecrm.com" style="color: #2563eb; text-decoration: none; font-size: 12px;">accounting@sacseniorcarecrm.com</a>
        </div>
        <div style="margin-top: 8px; font-size: 11px; color: #999;">
          This is an automated notification. Please do not reply to this email.
        </div>
      </td>
    </tr>
  </table>

</body>
</html>`;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const body = await req.json();
    const entityId = body?.event?.entity_id;
    const txData = body?.data;

    if (!entityId) {
      return Response.json({ error: 'Missing entity_id' }, { status: 400 });
    }

    // Fetch the transaction (use payload data or fetch)
    const tx = txData || await base44.asServiceRole.entities.BankTransaction.get(entityId);

    if (!tx) {
      return Response.json({ error: 'Transaction not found' }, { status: 404 });
    }

    // Only proceed if card_last_four is populated and status is pending_coding
    if (!tx.card_last_four) {
      console.log(`[notifyCardHolderContacts] No card_last_four on transaction ${entityId}, skipping`);
      return Response.json({ skipped: true, reason: 'no_card_last_four' });
    }

    if (tx.status !== 'pending_coding') {
      console.log(`[notifyCardHolderContacts] Transaction ${entityId} status=${tx.status}, skipping`);
      return Response.json({ skipped: true, reason: 'not_pending_coding' });
    }

    // Find matching CardHolder by card_last_four
    const allCardholders = await base44.asServiceRole.entities.CardHolder.filter({ card_last_four: tx.card_last_four });
    const cardholder = allCardholders.find(ch => ch.active !== false);

    if (!cardholder) {
      console.log(`[notifyCardHolderContacts] No active CardHolder found for last_four=${tx.card_last_four}`);
      return Response.json({ skipped: true, reason: 'no_matching_cardholder' });
    }

    console.log(`[notifyCardHolderContacts] Matched CardHolder: ${cardholder.card_nickname || cardholder.id}`);

    // Get active contacts with email notifications enabled
    const allContacts = await base44.asServiceRole.entities.CardHolderContact.filter({
      cardholder_id: cardholder.id,
    });

    const emailContacts = allContacts.filter(c => c.active !== false && c.notification_email !== false);

    if (emailContacts.length === 0) {
      console.log(`[notifyCardHolderContacts] No email contacts for cardholder ${cardholder.id}`);
      return Response.json({ skipped: true, reason: 'no_email_contacts' });
    }

    const resendKey = Deno.env.get('RESEND_API_KEY');
    if (!resendKey) {
      return Response.json({ error: 'RESEND_API_KEY not configured' }, { status: 500 });
    }

    const cardNickname = cardholder.card_nickname || `Card ending in ${tx.card_last_four}`;
    const txDate = formatDate(tx.transaction_date);
    const txAmount = formatAmount(tx.amount);

    const results = [];

    for (const contact of emailContacts) {
      const htmlBody = buildEmailHtml({
        contactName: contact.name,
        cardNickname,
        txDate,
        txAmount,
        vendorName: tx.vendor_name || '',
        description: tx.description || '',
      });

      const subject = `Card Transaction Alert — ${cardNickname} · ${txAmount} on ${txDate}`;

      const resendRes = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: 'Accounting Department <accounting@sacseniorcarecrm.com>',
          to: [contact.email],
          reply_to: 'accounting@sacseniorcarecrm.com',
          subject,
          html: htmlBody,
        }),
      });

      const resendData = await resendRes.json();
      if (resendRes.ok) {
        console.log(`[notifyCardHolderContacts] Email sent to ${contact.email}: ${resendData.id}`);
        results.push({ email: contact.email, success: true, resend_id: resendData.id });
      } else {
        console.error(`[notifyCardHolderContacts] Resend error for ${contact.email}:`, JSON.stringify(resendData));
        results.push({ email: contact.email, success: false, error: resendData.message });
      }
    }

    // Set notified_at on the transaction
    await base44.asServiceRole.entities.BankTransaction.update(entityId, {
      notified_at: new Date().toISOString().split('T')[0], // date only
    });

    console.log(`[notifyCardHolderContacts] Done. Notified ${results.length} contact(s) for transaction ${entityId}`);
    return Response.json({ success: true, notified: results });

  } catch (error) {
    console.error('[notifyCardHolderContacts] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});