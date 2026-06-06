/**
 * sendReceiptNotification
 *
 * Triggered when a BankFeedTransaction is imported as a debit/expense.
 * Matches to CardHolder by card_last_four, creates ReceiptPending record,
 * and sends email + SMS notifications to cardholder.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function generateToken() {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function sendViaPingram(apiKey, recipientEmail, phone, subject, htmlBody, isSMS = false) {
  if (isSMS && !phone) return false;
  
  const res = await fetch('https://api.pingram.io/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({
      type: isSMS ? 'sacseniorcarecrm_sms' : 'sacseniorcarecrm_sms',
      to: isSMS ? { id: recipientEmail, number: phone } : { id: recipientEmail, email: recipientEmail },
      ...(isSMS
        ? { sms: { body: htmlBody } }
        : { email: { subject, html: htmlBody, senderName: 'Accounting System', senderEmail: 'noreply@sacseniorcarecrm.com' } }
      ),
    }),
  });
  return res.ok;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const { bank_feed_transaction_id } = await req.json();

    if (!bank_feed_transaction_id) {
      return Response.json({ error: 'Missing bank_feed_transaction_id' }, { status: 400 });
    }

    // Fetch the bank feed transaction
    const transactions = await base44.asServiceRole.entities.BankFeedTransaction.filter({ id: bank_feed_transaction_id });
    if (!transactions || transactions.length === 0) {
      return Response.json({ error: 'Transaction not found' }, { status: 404 });
    }
    const transaction = transactions[0];

    // Skip credits — only process debits/expenses
    if (transaction.transaction_type !== 'debit' && transaction.transaction_type !== 'expense') {
      return Response.json({ message: 'Skipping credit transaction' });
    }

    // Try to find matching cardholder by last_four
    let cardholder = null;
    if (transaction.card_last_four) {
      const cardholders = await base44.asServiceRole.entities.CardHolder.filter({
        card_last_four: transaction.card_last_four,
        active: true,
      });
      if (cardholders && cardholders.length > 0) {
        cardholder = cardholders[0];
      }
    }

    // If no cardholder found, log and skip
    if (!cardholder) {
      console.log(`[sendReceiptNotification] No matching cardholder for transaction ${bank_feed_transaction_id}`);
      return Response.json({ message: 'No matching cardholder' });
    }

    // Skip if notifications are disabled
    if (!cardholder.notification_email && !cardholder.notification_sms) {
      console.log(`[sendReceiptNotification] Cardholder ${cardholder.id} has notifications disabled`);
      return Response.json({ message: 'Notifications disabled for cardholder' });
    }

    // Determine facility_id
    let facilityId = cardholder.facility_ids?.[0] || null;

    // Create ReceiptPending record
    const submissionToken = generateToken();
    const dueDate = new Date(new Date(transaction.transaction_date).getTime() + 24 * 60 * 60 * 1000);

    const receiptRecord = await base44.asServiceRole.entities.ReceiptPending.create({
      bank_feed_transaction_id: transaction.id,
      cardholder_id: cardholder.id,
      llc_id: transaction.llc_id,
      facility_id: facilityId,
      amount: Math.abs(transaction.amount),
      vendor_name: transaction.vendor_name || transaction.description,
      transaction_date: transaction.transaction_date,
      status: 'pending',
      submission_token: submissionToken,
      due_date: dueDate.toISOString(),
    });

    // Build submission link
    const appUrl = Deno.env.get('APP_URL') || 'https://app.sacseniorcarecrm.com';
    const submissionLink = `${appUrl}/submit-receipt/${submissionToken}`;

    // Prepare notification content
    const subject = `Receipt needed: $${Math.abs(transaction.amount).toFixed(2)} charge at ${transaction.vendor_name}`;
    const htmlBody = `
<p>Hi ${cardholder.name},</p>
<p>A charge of <strong>$${Math.abs(transaction.amount).toFixed(2)}</strong> was posted to your card at <strong>${transaction.vendor_name}</strong> on <strong>${new Date(transaction.transaction_date).toLocaleDateString()}</strong>.</p>
<p><strong>Please submit your receipt and GL code within 24 hours:</strong></p>
<p style="text-align: center; margin: 20px 0;">
  <a href="${submissionLink}" style="display: inline-block; padding: 12px 24px; background-color: #3b82f6; color: white; text-decoration: none; border-radius: 6px; font-weight: bold;">
    Submit Receipt →
  </a>
</p>
<p>If you have any questions, contact your accounting manager.</p>
<p>Billing System — SAC Senior Care CRM</p>
`;

    const smsBody = `${cardholder.name}: Charge of $${Math.abs(transaction.amount).toFixed(2)} at ${transaction.vendor_name}. Submit receipt: ${submissionLink}`;

    const pingramApiKey = Deno.env.get('PINGRAM_API_KEY');

    // Send notifications
    const emailSent = cardholder.notification_email && pingramApiKey
      ? await sendViaPingram(pingramApiKey, cardholder.email, null, subject, htmlBody, false)
      : false;

    const smsSent = cardholder.notification_sms && cardholder.phone && pingramApiKey
      ? await sendViaPingram(pingramApiKey, cardholder.email, cardholder.phone, null, smsBody, true)
      : false;

    console.log(`[sendReceiptNotification] ✓ Receipt pending created ${receiptRecord.id} | Email: ${emailSent} | SMS: ${smsSent}`);
    return Response.json({ receipt_pending_id: receiptRecord.id, email_sent: emailSent, sms_sent: smsSent });

  } catch (error) {
    console.error('[sendReceiptNotification] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});