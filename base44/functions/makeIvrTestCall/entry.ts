import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { facilityId, toNumber } = await req.json();

    if (!facilityId || !toNumber) {
      return Response.json({ error: 'Missing facilityId or toNumber' }, { status: 400 });
    }

    const telnyxApiKey = Deno.env.get('TELNYX_API_KEY');
    if (!telnyxApiKey) {
      return Response.json({ error: 'Telnyx API key not configured' }, { status: 500 });
    }

    // Fetch facility details
    const facility = await base44.asServiceRole.entities.Facility.filter({ id: facilityId });

    if (!facility || facility.length === 0) {
      return Response.json({ error: 'Facility not found' }, { status: 404 });
    }

    const fac = facility[0];

    if (!fac.telnyx_number) {
      return Response.json({ error: 'Facility has no Telnyx number' }, { status: 400 });
    }

    // Make a call via Telnyx API
    const response = await fetch('https://api.telnyx.com/v2/calls', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${telnyxApiKey}`,
      },
      body: JSON.stringify({
        to: toNumber.replace(/\D/g, '').replace(/^1/, '+1'),
        from: fac.telnyx_number,
        connection_id: null, // Telnyx will use default connection
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      return Response.json({ error: error.errors?.[0]?.detail || 'Failed to initiate call' }, { status: 500 });
    }

    const data = await response.json();

    return Response.json({
      success: true,
      callId: data.data.id,
      message: `Test call initiated to ${toNumber}`,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});