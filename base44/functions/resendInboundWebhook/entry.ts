import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[resendInboundWebhook]';

Deno.serve(async (req) => {
  const method = (req.method || 'GET').toUpperCase();
  const timestamp = new Date().toISOString();

  console.log(`${LOG} [${timestamp}] Received ${method} request`);

  // Always handle GET
  if (method === 'GET') {
    return Response.json(
      { status: 'ok', message: 'Webhook endpoint is live', timestamp },
      { status: 200 }
    );
  }

  // For POST: ALWAYS return 200, regardless of what happens
  if (method === 'POST') {
    console.log(`${LOG} [${timestamp}] Processing POST request`);

    try {
      const base44 = createClientFromRequest(req);
      const rawBody = await req.text();

      console.log(`${LOG} [${timestamp}] Body received: ${rawBody.length} bytes`);

      let payload;
      try {
        payload = JSON.parse(rawBody);
      } catch (e) {
        console.error(`${LOG} [${timestamp}] JSON parse failed:`, e.message);
        return Response.json({ success: true, error: 'parse_error' }, { status: 200 });
      }

      const eventType = payload.type || 'unknown';
      const data = payload.data || {};
      // Resend's actual payload puts the canonical email id at `data.email_id`
      // (verified against live ResendInboundWebhookLog rows via
      // inspectResendWebhookLogs). Earlier code read only `data.id` and stored
      // null, which broke replayInboundEmail's lookup. Mirror the fallback
      // chain processInboundEmail.entry.ts:221 already uses for body-fetch.
      const resendEmailId = data.email_id || data.id || payload.email_id || null;
      // Resend's webhook envelope id likewise lives at `payload.id`, but
      // observed rows have payload.id === null too. Fall back to email_id so
      // the log has *some* deterministic identifier the processor can match.
      const resendEventId = payload.id || resendEmailId || null;
      const headerMessageId =
        data.message_id || data.headers?.['message-id'] || data.headers?.['Message-ID'] || null;

      console.log(
        `${LOG} [${timestamp}] Event: ${eventType} | event_id: ${resendEventId} email_id: ${resendEmailId}`,
      );

      // Store webhook log. Capture the new row's id so processInboundEmail
      // can update *exactly* this row in its finally block, instead of
      // re-querying by resend_event_id (which can be null on some Resend
      // payload shapes and would either match nothing or the wrong row).
      let webhookLogId = null;
      try {
        const newLog = await base44.asServiceRole.entities.ResendInboundWebhookLog.create({
          event_type: eventType,
          resend_event_id: resendEventId,
          resend_email_id: resendEmailId,
          message_id: headerMessageId,
          raw_payload_json: rawBody,
          processing_status: 'pending',
          webhook_signature_verified: false,
        });
        webhookLogId = newLog?.id || null;
        console.log(`${LOG} [${timestamp}] ✓ Logged (log_id=${webhookLogId})`);
      } catch (e) {
        console.error(`${LOG} [${timestamp}] Log error:`, e.message);
      }

      // Process if email.received
      if (eventType === 'email.received') {
        try {
          // Pass `_webhook_log_id` so processInboundEmail's finally block
          // can update this exact row to success/failed regardless of which
          // code path it exits through. Prevents the stuck-pending bug.
          const result = await base44.asServiceRole.functions.invoke(
            'processInboundEmail',
            { ...payload, _webhook_log_id: webhookLogId },
          );
          console.log(`${LOG} [${timestamp}] ✓ Processing complete`);
        } catch (e) {
          console.error(`${LOG} [${timestamp}] Processing error:`, e.message);
        }
      }

      return Response.json({ success: true, event: eventType }, { status: 200 });
    } catch (error) {
      console.error(`${LOG} [${timestamp}] Fatal:`, error.message);
      return Response.json({ success: true, error: error.message }, { status: 200 });
    }
  }

  // Fallback: return 405 for other methods
  return Response.json({ error: 'Method not allowed' }, { status: 405 });
});