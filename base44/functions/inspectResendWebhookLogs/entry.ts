import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[inspectResendWebhookLogs]';

/**
 * One-shot diagnostic that returns the most recent ResendInboundWebhookLog
 * rows in full, with the raw_payload_json **un-truncated** so we can confirm
 * exactly which Resend payload field holds the canonical email id.
 *
 * Why this exists: the InboundEmailDiagnostics page truncates raw_payload_json
 * to 500 chars in its <details> view and doesn't surface resend_email_id /
 * message_id as their own columns — both of which we need to diagnose why
 * replayInboundEmail's `{ resend_email_id: ... }` filter returns no match
 * while the email itself reached Resend successfully.
 *
 * Body (optional):
 *   { limit?: number }        // default 5, max 50
 *
 * Response:
 *   {
 *     count: number,
 *     rows: Array<{
 *       id, created_date, event_type,
 *       resend_event_id, resend_email_id, message_id,
 *       processing_status, error_message,
 *       webhook_signature_verified, signature_verification_error,
 *       raw_payload_json,           // raw string
 *       parsed_payload,             // JSON.parse(raw_payload_json) for convenience
 *       payload_field_summary: {    // surfaces the field-name asymmetry directly
 *         data_id: string | null,
 *         data_email_id: string | null,
 *         payload_email_id: string | null,
 *         data_headers_message_id: string | null,
 *       }
 *     }>
 *   }
 *
 * Authorization: platform admin only.
 */
Deno.serve(async (req) => {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return Response.json({ error: 'POST or GET only' }, { status: 405 });
  }

  try {
    const base44 = createClientFromRequest(req);
    const me = await base44.auth.me().catch(() => null);
    if (!me) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (me.role !== 'admin') {
      return Response.json({ error: 'Admin only' }, { status: 403 });
    }

    let body: any = {};
    if (req.method === 'POST') {
      try { body = await req.json(); } catch { /* keep {} */ }
    }
    const requested = Number(body.limit) || 5;
    const limit = Math.min(Math.max(requested, 1), 50);

    console.log(`${LOG} fetching ${limit} most recent ResendInboundWebhookLog rows`);
    const rows = await base44.asServiceRole.entities.ResendInboundWebhookLog.list(
      '-created_date',
      limit,
    );

    const enriched = (rows || []).map((row: any) => {
      let parsed: any = null;
      try {
        parsed = row.raw_payload_json ? JSON.parse(row.raw_payload_json) : null;
      } catch {
        parsed = { _parse_error: 'raw_payload_json is not valid JSON' };
      }

      const data = parsed?.data || {};
      return {
        id: row.id,
        created_date: row.created_date,
        event_type: row.event_type,
        resend_event_id: row.resend_event_id,
        resend_email_id: row.resend_email_id,
        message_id: row.message_id,
        processing_status: row.processing_status,
        error_message: row.error_message ?? null,
        webhook_signature_verified: row.webhook_signature_verified,
        signature_verification_error: row.signature_verification_error ?? null,
        raw_payload_json: row.raw_payload_json,
        parsed_payload: parsed,
        payload_field_summary: {
          data_id: data?.id ?? null,
          data_email_id: data?.email_id ?? null,
          payload_email_id: parsed?.email_id ?? null,
          data_headers_message_id:
            data?.headers?.['message-id'] ?? data?.headers?.['Message-ID'] ?? null,
        },
      };
    });

    return Response.json({ count: enriched.length, rows: enriched });
  } catch (e: any) {
    console.error(`${LOG} fatal:`, e?.message || e, e?.stack);
    return Response.json(
      { error: 'Internal error', message: e?.message || String(e) },
      { status: 500 },
    );
  }
});
