import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { to, message, subject, html } = await req.json();

    if (!to || !to.number) {
      return Response.json({ error: 'Phone number required' }, { status: 400 });
    }

    const apiKey = Deno.env.get('PINGRAM_API_KEY');
    if (!apiKey) {
      return Response.json({ error: 'Pingram API key not configured' }, { status: 500 });
    }

    const payload = {
      type: 'sacseniorcarecrm_sms',
      to: {
        id: to.id || to.number,
        number: to.number,
        ...(to.slackChannel && { slackChannel: to.slackChannel }),
        ...(to.email && { email: to.email })
      },
      sms: {
        message: message || 'Message from Senior Care CRM'
      }
    };

    if (subject || html) {
      payload.email = { subject: subject || 'Notification', html: html || '' };
    }

    const response = await fetch('https://api.pingram.io/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const errorData = await response.json();
      return Response.json({ error: errorData.message || 'Failed to send message' }, { status: response.status });
    }

    const result = await response.json();

    return Response.json({
      success: true,
      messageId: result.id || result.messageId,
      status: result.status || 'sent'
    });
  } catch (error) {
    console.error('Pingram SMS error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});