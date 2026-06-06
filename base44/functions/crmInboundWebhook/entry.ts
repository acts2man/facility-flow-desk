/**
 * crmInboundWebhook
 * Receives inbound messages from Pingram webhook.
 * Matches to a conversation by phone or email and stores as CRMMessage (direction=inbound).
 *
 * Expected Pingram inbound payload (approximate):
 * { from: { number: "+1...", email: "..." }, message: "...", subject: "...", type: "sms"|"email" }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

function normalizePhone(phone) {
  if (!phone) return '';
  return phone.replace(/\D/g, '');
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const body = await req.json();
    console.log('[crmInboundWebhook] payload:', JSON.stringify(body));

    // Support both Pingram payload shapes
    const fromPhone = body.from?.number || body.from?.phone || body.from_number || '';
    const fromEmail = body.from?.email || body.from_email || '';
    const msgType = body.type === 'email' ? 'email' : 'sms';
    const text = body.sms?.message || body.email?.text || body.message || body.text || '';
    const subject = body.email?.subject || body.subject || '';
    const pingramId = body.id || body.messageId || '';

    if (!text) {
      return Response.json({ error: 'No message text found in payload' }, { status: 400 });
    }

    // Build conversation_id — prefer phone for SMS, email for email
    const normalizedPhone = normalizePhone(fromPhone);
    const conversationId = msgType === 'sms'
      ? (normalizedPhone || fromEmail)
      : (fromEmail || normalizedPhone);

    if (!conversationId) {
      return Response.json({ error: 'Cannot determine conversation: no phone or email in payload' }, { status: 400 });
    }

    // Try to find an existing conversation to pull contact name
    const existing = await base44.asServiceRole.entities.CRMMessage.filter({ conversation_id: conversationId });
    const contactName = existing?.[0]?.contact_name || '';

    const msg = await base44.asServiceRole.entities.CRMMessage.create({
      conversation_id: conversationId,
      contact_name: contactName,
      contact_phone: fromPhone,
      contact_email: fromEmail,
      type: msgType,
      direction: 'inbound',
      text,
      subject,
      pingram_message_id: pingramId,
      sent_at: new Date().toISOString(),
    });

    console.log('[crmInboundWebhook] stored message:', msg.id);
    return Response.json({ success: true, message_id: msg.id });

  } catch (error) {
    console.error('[crmInboundWebhook] error:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});