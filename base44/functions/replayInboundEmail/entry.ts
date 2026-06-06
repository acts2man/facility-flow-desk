import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[replayInboundEmail]';

/**
 * Re-process a previously-received Resend inbound email by re-invoking
 * processInboundEmail with the stored webhook payload.
 *
 * Body — provide ANY ONE of these identifiers (checked in order):
 *   1. log_row_id        — ResendInboundWebhookLog entity id (most reliable)
 *   2. resend_event_id   — what `payload.id` was at receive time (often null)
 *   3. resend_email_id   — what `data.email_id || data.id` was at receive time
 *   4. message_id        — RFC 5322 Message-ID header value
 *   5. data_email_id     — `data.email_id` from the parsed payload — used to
 *                          recover *old* rows logged before the field-mapping
 *                          fix shipped, which have null in resend_email_id
 *                          and resend_event_id but still hold the UUID inside
 *                          raw_payload_json. Scans the 200 most recent rows.
 *
 * Authorization: platform admin only.
 */
Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return Response.json({ error: 'POST only' }, { status: 405 });
  }

  try {
    const base44 = createClientFromRequest(req);
    const me = await base44.auth.me().catch(() => null);
    if (!me) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (me.role !== 'admin') {
      return Response.json({ error: 'Admin only' }, { status: 403 });
    }

    let body: any = {};
    try { body = await req.json(); } catch { /* keep {} */ }
    const { log_row_id, resend_event_id, resend_email_id, message_id, data_email_id } = body;

    if (!log_row_id && !resend_event_id && !resend_email_id && !message_id && !data_email_id) {
      return Response.json(
        {
          error:
            'Provide one of: log_row_id, resend_event_id, resend_email_id, ' +
            'message_id, data_email_id',
        },
        { status: 400 },
      );
    }

    let log: any = null;
    let lookupMethod = '';

    if (log_row_id) {
      try {
        log = await base44.asServiceRole.entities.ResendInboundWebhookLog.get(log_row_id);
        if (log) lookupMethod = `log_row_id=${log_row_id}`;
      } catch (err) {
        console.warn(`${LOG} get(${log_row_id}) failed:`, (err as Error).message);
      }
    }

    if (!log && resend_event_id) {
      const logs = await base44.asServiceRole.entities.ResendInboundWebhookLog.filter({
        resend_event_id,
      });
      log = logs?.[0] || null;
      if (log) lookupMethod = `resend_event_id=${resend_event_id}`;
    }

    if (!log && resend_email_id) {
      const logs = await base44.asServiceRole.entities.ResendInboundWebhookLog.filter({
        resend_email_id,
      });
      log = logs?.[0] || null;
      if (log) lookupMethod = `resend_email_id=${resend_email_id}`;
    }

    if (!log && message_id) {
      const logs = await base44.asServiceRole.entities.ResendInboundWebhookLog.filter({
        message_id,
      });
      log = logs?.[0] || null;
      if (log) lookupMethod = `message_id=${message_id}`;
    }

    if (!log && data_email_id) {
      // Last resort for old rows where resend_email_id is null because of
      // the field-name asymmetry: scan recent rows and parse raw_payload_json.
      console.log(`${LOG} scanning recent rows for data.email_id=${data_email_id}`);
      const recent = await base44.asServiceRole.entities.ResendInboundWebhookLog.list(
        '-created_date',
        200,
      );
      log = (recent || []).find((r: any) => {
        if (!r.raw_payload_json) return false;
        try {
          const p = JSON.parse(r.raw_payload_json);
          return p?.data?.email_id === data_email_id;
        } catch {
          return false;
        }
      }) || null;
      if (log) lookupMethod = `data_email_id=${data_email_id}`;
    }

    if (!log) {
      return Response.json(
        {
          error: 'No ResendInboundWebhookLog row matches any provided identifier',
          tried: { log_row_id, resend_event_id, resend_email_id, message_id, data_email_id },
        },
        { status: 404 },
      );
    }

    if (!log.raw_payload_json) {
      return Response.json(
        { error: 'Webhook log row has no raw_payload_json — cannot replay', log_id: log.id },
        { status: 422 },
      );
    }

    let payload: any;
    try {
      payload = JSON.parse(log.raw_payload_json);
    } catch (e: any) {
      return Response.json(
        { error: 'Failed to parse raw_payload_json', detail: e.message, log_id: log.id },
        { status: 422 },
      );
    }

    console.log(
      `${LOG} replaying log_id=${log.id} (matched by ${lookupMethod}) ` +
        `previous_status=${log.processing_status}`,
    );

    // Pass _webhook_log_id so processInboundEmail's finally block updates
    // this exact row (preventing the stuck-pending bug from coming back on
    // replay).
    const result = await base44.asServiceRole.functions.invoke('processInboundEmail', {
      ...payload,
      _webhook_log_id: log.id,
    });

    return Response.json({
      success: true,
      log_id: log.id,
      lookup_method: lookupMethod,
      resend_event_id: log.resend_event_id,
      resend_email_id: log.resend_email_id,
      previous_status: log.processing_status,
      result: result?.data ?? result ?? null,
    });
  } catch (e: any) {
    console.error(`${LOG} fatal:`, e?.message || e, e?.stack);
    return Response.json(
      { error: 'Internal error', message: e?.message || String(e) },
      { status: 500 },
    );
  }
});
