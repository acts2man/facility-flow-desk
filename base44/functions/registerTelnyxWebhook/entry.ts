import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user?.role === 'admin') {
      return Response.json({ error: 'Admin only' }, { status: 403 });
    }

    const telnyxApiKey = Deno.env.get('TELNYX_API_KEY');
    if (!telnyxApiKey) {
      return Response.json({ error: 'Telnyx API key not configured' }, { status: 500 });
    }

    const { webhookUrl } = await req.json();

    if (!webhookUrl) {
      return Response.json({ error: 'webhookUrl is required' }, { status: 400 });
    }

    // Register webhook with Telnyx
    const response = await fetch('https://api.telnyx.com/v2/webhooks/messaging', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${telnyxApiKey}`,
      },
      body: JSON.stringify({
        url: webhookUrl,
        events: [
          'call.initiated',
          'call.answered',
          'call.hangup',
          'dtmf.received',
        ],
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      return Response.json({ error: data.errors?.[0]?.detail || 'Failed to register webhook' }, { status: 500 });
    }

    return Response.json({
      success: true,
      webhookId: data.data.id,
      message: 'Webhook registered successfully',
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});