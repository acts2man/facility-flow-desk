import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.45.0';

Deno.serve(async (req) => {
  try {
    console.log(`=== WEBHOOK RECEIVED ===`);
    console.log(`Method: ${req.method}`);
    console.log(`URL: ${req.url}`);
    
    const telnyxApiKey = Deno.env.get('TELNYX_API_KEY');
    if (!telnyxApiKey) {
      console.error('Telnyx API key not configured');
      return Response.json({ error: 'Telnyx API key not configured' }, { status: 500 });
    }

    let body;
    try {
      body = await req.json();
      console.log(`✓ Parsed JSON body`);
    } catch (e) {
      console.error(`❌ Failed to parse JSON:`, e.message);
      return Response.json({ error: 'Invalid JSON' }, { status: 400 });
    }
    
    console.log(`Raw webhook body:`, JSON.stringify(body, null, 2));
    
    const webhookData = body.data || body;

    if (!webhookData) {
      console.log('No webhook data found');
      return Response.json({ success: true });
    }

    const eventType = webhookData.event_type;
    const callId = webhookData.call_control_id;
    const fromNumber = webhookData.from?.phone_number || webhookData.from;
    const toNumber = webhookData.to?.phone_number || webhookData.to;

    console.log(`=== Webhook Event ===`);
    console.log(`Event Type: ${eventType}`);
    console.log(`Call ID: ${callId}`);
    console.log(`From: ${fromNumber}`);
    console.log(`To: ${toNumber}`);
    if (webhookData.digit) console.log(`Digit: ${webhookData.digit}`);

    const base44 = createClientFromRequest(req);

    // Helper to make Telnyx API calls
    const telnyxAPI = async (method, endpoint, data) => {
      const options = {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${telnyxApiKey}`,
        },
      };

      if (data) options.body = JSON.stringify(data);

      const url = `https://api.telnyx.com/v2${endpoint}`;
      console.log(`Telnyx ${method} ${url}`);
      
      const response = await fetch(url, options);
      const result = await response.json();
      
      if (!response.ok) {
        console.error(`Telnyx API error:`, result);
      }
      
      return result;
    };

    // Handle call.initiated - find facility by Telnyx number
    if (eventType === 'call.initiated') {
      try {
        const facilities = await base44.asServiceRole.entities.Facility.filter({
          telnyx_number: toNumber,
        });

        if (!facilities || facilities.length === 0) {
          console.log(`No facility found for number ${toNumber}`);
          // Hangup if no facility
          await telnyxAPI('POST', `/calls/${callId}/actions/hangup`, {});
          return Response.json({ success: true });
        }

        const facility = facilities[0];
        console.log(`Found facility: ${facility.name}`);

        // Answer call
        await telnyxAPI('POST', `/calls/${callId}/actions/answer`, {});

        // START RECORDING immediately after answering
        console.log('Starting call recording');
        await telnyxAPI('POST', `/calls/${callId}/actions/record_start`, {
          format: 'mp3',
          channels: 'dual',
        });
        console.log('✓ Recording started');

        // Play welcome audio if configured
        if (facility.welcome_audio_url) {
          console.log(`Playing welcome audio: ${facility.welcome_audio_url}`);
          await telnyxAPI('POST', `/calls/${callId}/actions/playback_start`, {
            audio_url: facility.welcome_audio_url,
          });
        }

        // Start gathering DTMF input
        console.log('Starting DTMF gather');
        await telnyxAPI('POST', `/calls/${callId}/actions/gather`, {
          timeout_millis: 5000,
          valid_digits: '0123456789*#',
          max_digits: 1,
        });
      } catch (err) {
        console.error('Error handling call.initiated:', err);
      }
      return Response.json({ success: true });
    }

    // Handle dtmf.received - digit was pressed
    if (eventType === 'dtmf.received') {
      try {
        const digit = webhookData.digit;
        console.log(`=== DTMF Received: ${digit} ===`);

        // Find facility by Telnyx number
        const facilities = await base44.asServiceRole.entities.Facility.filter({
          telnyx_number: toNumber,
        });

        if (!facilities || facilities.length === 0) {
          console.log(`❌ Facility not found for ${toNumber}`);
          return Response.json({ success: true });
        }

        const facility = facilities[0];
        console.log(`✓ Found facility: ${facility.name}`);
        console.log(`  Home digit: ${facility.home_digit}, Placement: ${facility.placement_digit}, Admin: ${facility.admin_digit}`);
        console.log(`  Pre-action audio URL: ${facility.pre_action_audio_url}`);
        console.log(`  Pre-action for: ${facility.pre_action_for}`);

        // Determine target number and label based on digit
        let targetNumber = null;
        let label = null;
        let matchedRoute = null;

        if (digit === facility.home_digit) {
          targetNumber = facility.home_number;
          label = 'Care Home & Operations';
          matchedRoute = 'home';
          console.log(`✓ Digit ${digit} matches home_digit`);
        } else if (digit === facility.placement_digit) {
          targetNumber = facility.placement_number;
          label = 'Placement Department';
          matchedRoute = 'placement';
          console.log(`✓ Digit ${digit} matches placement_digit`);
        } else if (digit === facility.admin_digit) {
          targetNumber = facility.admin_number;
          label = 'Admin';
          matchedRoute = 'admin';
          console.log(`✓ Digit ${digit} matches admin_digit`);
        }

        // If no facility-level match, check FacilityIvrOption
        let audioUrl = null;
        if (!targetNumber) {
          const options = await base44.asServiceRole.entities.FacilityIvrOption.filter({
            facility_id: facility.id,
            digit: digit,
            is_active: true,
          });

          if (options && options.length > 0) {
            const option = options[0];
            targetNumber = option.target_phone_number;
            label = option.label;
            audioUrl = option.audio_url;
            console.log(`✓ Found IVR option: ${label}`);
          }
        }

        // No match found
        if (!targetNumber) {
          console.log(`❌ No route found for digit ${digit}`);
          
          if (facility.invalid_option_audio_url) {
            console.log(`→ Playing invalid option audio`);
            await telnyxAPI('POST', `/calls/${callId}/actions/playback_start`, {
              audio_url: facility.invalid_option_audio_url,
            });
          }

          console.log(`→ Re-gathering DTMF`);
          await telnyxAPI('POST', `/calls/${callId}/actions/gather`, {
            timeout_millis: 5000,
            valid_digits: '0123456789*#',
            max_digits: 1,
          });

          return Response.json({ success: true });
        }

        // Decide which audio to play before transfer
        let audioBeforeTransfer = audioUrl;
        if (!audioBeforeTransfer && facility.pre_action_audio_url && facility.pre_action_for !== 'none') {
          const preActionFor = facility.pre_action_for || 'all';
          const shouldPlay = 
            preActionFor === 'all' ||
            (preActionFor === 'home' && matchedRoute === 'home') ||
            (preActionFor === 'placement' && matchedRoute === 'placement') ||
            (preActionFor === 'admin' && matchedRoute === 'admin');
          
          if (shouldPlay) {
            audioBeforeTransfer = facility.pre_action_audio_url;
            console.log(`✓ Using facility pre-action audio (pre_action_for: ${preActionFor})`);
          }
        }

        // Execute transfer with or without audio
        if (audioBeforeTransfer) {
          console.log(`→ Playing pre-action audio: ${audioBeforeTransfer.substring(0, 50)}...`);
          await telnyxAPI('POST', `/calls/${callId}/actions/playback_start`, {
            audio_url: audioBeforeTransfer,
          });
          console.log(`✓ Audio playback queued`);
        }
        
        console.log(`→ Transferring to ${targetNumber}`);
        await telnyxAPI('POST', `/calls/${callId}/actions/transfer`, {
          to: targetNumber,
        });
        console.log(`✓ Transfer command sent`);
      } catch (err) {
        console.error('❌ Error handling dtmf.received:', err);
      }
      return Response.json({ success: true });
    }

    // Handle call.recording.saved - download and store recording
    if (eventType === 'call.recording.saved') {
      try {
        const recordingUrl = webhookData.recording_urls?.mp3;
        const durationSeconds = webhookData.duration_secs;

        if (!recordingUrl) {
          console.warn('No recording URL in payload');
          return Response.json({ success: true });
        }

        // Find facility by Telnyx number
        const facilities = await base44.asServiceRole.entities.Facility.filter({
          telnyx_number: toNumber,
        });

        const facility = facilities?.[0];
        if (!facility) {
          console.warn(`Could not find facility for ${toNumber}`);
          return Response.json({ success: true });
        }

        console.log(`[call.recording.saved] Processing for facility ${facility.id}`);

        // Download recording from Telnyx
        const response = await fetch(recordingUrl);
        if (!response.ok) {
          throw new Error(`Telnyx returned ${response.status}`);
        }
        const fileBuffer = await response.arrayBuffer();
        console.log(`✓ Downloaded ${fileBuffer.byteLength} bytes`);

        // Initialize Supabase with service role key
        const supabaseUrl = Deno.env.get('SUPABASE_URL');
        const supabaseKey = Deno.env.get('SUPABASE_KEY');
        const supabase = createClient(supabaseUrl, supabaseKey);

        // Upload to shared bucket with folder organization
        const filePath = `${facility.id}/${Date.now()}-${callId}.mp3`;
        console.log(`[call.recording.saved] Uploading to call-recordings/${filePath}`);

        const { error: uploadError } = await supabase.storage
          .from('call-recordings')
          .upload(filePath, fileBuffer, {
            contentType: 'audio/mpeg',
            upsert: false,
          });

        if (uploadError) throw uploadError;
        console.log(`✓ Uploaded to Supabase`);

        // Generate signed URL (7 days)
        const { data: signedData } = await supabase.storage
          .from('call-recordings')
          .createSignedUrl(filePath, 60 * 60 * 24 * 7);

        const playbackUrl = signedData?.signedUrl;
        console.log(`✓ Signed URL generated`);

        // Store metadata using Base44 service role
        await base44.asServiceRole.entities.CallRecording.create({
          facility_id: facility.id,
          call_control_id: callId,
          caller_number: fromNumber || 'unknown',
          receiving_number: toNumber || 'unknown',
          recording_url: playbackUrl,
          storage_path: filePath,
          bucket_name: 'call-recordings',
          duration_seconds: durationSeconds,
          recorded_at: new Date().toISOString(),
          status: 'stored',
        });
        console.log(`✓ Metadata stored in database`);

      } catch (err) {
        console.error('Error handling call.recording.saved:', err.message);
      }
      return Response.json({ success: true });
    }

    // Log other events
    console.log(`Event ${eventType} received`);
    return Response.json({ success: true });
  } catch (error) {
    console.error('Webhook handler error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});