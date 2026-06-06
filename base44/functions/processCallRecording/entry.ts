/**
 * processCallRecording - DEPRECATED
 * 
 * Recordings are now processed synchronously in telnyxIvrHandler.
 * This function is kept as a backup for async processing if needed.
 */

import { createClient } from 'npm:@base44/sdk@0.8.26';
import { createClient as createSupabaseClient } from 'npm:@supabase/supabase-js@2.45.0';

const base44 = createClient({
  appId: "69c4c32065e536b51efb03db",
  headers: {
    "api_key": "55d7a736bee04386a289a24fab817efc"
  }
});

Deno.serve(async (req) => {
  try {
    const payload = await req.json();
    console.log("RAW TELNYX PAYLOAD:", JSON.stringify(payload, null, 2));
    console.log("FULL PAYLOAD:", JSON.stringify(payload));
    
    const { recordingUrl, facilityId, callControlId, durationSeconds } = payload;

    // Extract from/to numbers with fallbacks
    const fromNumber = payload.callerNumber || payload.from || payload.from_number || payload.caller_id_number || payload.call_leg_id || 'unknown';
    const toNumber = payload.receivingNumber || payload.to || payload.to_number || payload.destination_number || 'unknown';
    const duration = durationSeconds || payload.duration_secs || payload.recording_duration || 0;
    
    console.log("Extracted - from:", fromNumber, "to:", toNumber, "duration:", duration);

    if (!recordingUrl || !facilityId || !callControlId) {
      return Response.json({ error: 'Missing parameters' }, { status: 400 });
    }

    console.log(`[processCallRecording] Backup async processing for ${callControlId}`);

    // Initialize Supabase (service role — no user auth needed)
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');
    const supabase = createSupabaseClient(supabaseUrl, supabaseKey);

    // Download
    const response = await fetch(recordingUrl);
    if (!response.ok) throw new Error(`Telnyx ${response.status}`);
    const fileBuffer = await response.arrayBuffer();
    console.log(`✓ Downloaded ${fileBuffer.byteLength} bytes`);

    // Upload to shared bucket
    const filePath = `${facilityId}/${Date.now()}-${callControlId}.mp3`;
    const { error: uploadError } = await supabase.storage
      .from('call-recordings')
      .upload(filePath, fileBuffer, { contentType: 'audio/mpeg', upsert: false });
    if (uploadError) throw uploadError;
    console.log(`✓ Uploaded`);

    // Generate signed URL
    const { data: signedData } = await supabase.storage
      .from('call-recordings')
      .createSignedUrl(filePath, 60 * 60 * 24 * 7);
    const playbackUrl = signedData?.signedUrl;

    // Store metadata using Base44 API key auth
    await base44.entities.CallRecording.create({
      facility_id: facilityId,
      call_control_id: callControlId,
      from_number: fromNumber,
      to_number: toNumber,
      caller_number: fromNumber,
      receiving_number: toNumber,
      recording_url: playbackUrl,
      storage_path: filePath,
      bucket_name: 'call-recordings',
      duration_seconds: duration,
      recorded_at: new Date().toISOString(),
      status: 'stored',
    });
    console.log(`✓ Stored`);

    return Response.json({ success: true, callControlId, filePath, storageUrl: playbackUrl });
  } catch (error) {
    console.error('[processCallRecording] Error:', error.message);
    return Response.json({ error: error.message, success: false }, { status: 200 });
    }
    });