import { createClientFromRequest } from 'npm:@base44/sdk@0.8.26';

Deno.serve(async (req) => {
  let event = {};
  try {
    event = await req.json();
  } catch (_) {}

  const eventType = event?.data?.event_type;
  const payload   = event?.data?.payload;
  const callId    = payload?.call_control_id;

  console.log("EVENT TYPE:", eventType);

  const respond = new Response("ok", { status: 200 });

  if (!callId) return respond;

  try {
    const apiKey = Deno.env.get("TELNYX_API_KEY");
    const base44 = createClientFromRequest(req).asServiceRole;

    const telnyxAPI = async (endpoint, data = {}) => {
      const res = await fetch(`https://api.telnyx.com/v2${endpoint}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(data),
      });
      const text = await res.text();
      console.log(`${endpoint}: ${res.status} - ${text}`);
      return res;
    };

    const decodeState = (b64) => {
      try { return JSON.parse(atob(b64 || "")); } catch (_) { return {}; }
    };

    // ─── call.initiated ──────────────────────────────────────────────────────
    if (eventType === "call.initiated") {
      if (payload?.direction === "outgoing") return respond;

      const normalize = (num) => num?.replace(/\D/g, '') || '';
      const normalizedTo = normalize(payload?.to);

      const allFacilities = await base44.entities.Facility.list();
      const facility = allFacilities.find(f =>
        f.telnyx_number && normalize(f.telnyx_number) === normalizedTo && f.is_active
      );

      if (!facility) {
        console.log(`No active facility found for ${payload?.to}`);
        await telnyxAPI(`/calls/${callId}/actions/hangup`);
        return respond;
      }

      console.log("call.initiated - from:", payload?.from, "to:", payload?.to, "full payload keys:", Object.keys(payload));
      console.log(`Found facility: ${facility.name} (${facility.id})`);
      await telnyxAPI(`/calls/${callId}/actions/answer`, {
        client_state: btoa(JSON.stringify({
          facility_id: facility.id,
          caller_number: payload?.from,
          receiving_number: payload?.to,
        })),
      });
    }

    // ─── call.answered ───────────────────────────────────────────────────────
    if (eventType === "call.answered") {
      const state = decodeState(payload?.client_state);
      if (!state.facility_id) return respond;

      const facility = await base44.entities.Facility.get(state.facility_id);

      // All routing data cached in client_state — no DB reads needed on digit press
      const routingState = {
        phase:                    "menu",
        facility_id:              state.facility_id,
        caller_number:            state.caller_number,
        receiving_number:         state.receiving_number,
        pre_action_audio_url:     facility.pre_action_audio_url || null,
        invalid_option_audio_url: facility.invalid_option_audio_url || null,
        welcome_audio_url:        facility.welcome_audio_url || null,
        home_digit:               facility.home_digit || "1",
        home_number:              facility.home_number || null,
        placement_digit:          facility.placement_digit || "2",
        placement_number:         facility.placement_number || null,
        admin_digit:              facility.admin_digit || "3",
        admin_number:             facility.admin_number || null,
      };

      // playback_start (not gather_using_audio) so call.dtmf.received fires instantly on digit press
      await telnyxAPI(`/calls/${callId}/actions/playback_start`, {
        audio_url:    facility.welcome_audio_url,
        client_state: btoa(JSON.stringify(routingState)),
      });
    }

    // ─── call.dtmf.received ──────────────────────────────────────────────────
    // Fires immediately when a digit is pressed — replaces call.gather.ended
    if (eventType === "call.dtmf.received") {
      const t0    = Date.now();
      const state = decodeState(payload?.client_state);

      // Only act during the menu phase
      if (!state.facility_id || state.phase !== "menu") return respond;

      const digit = payload?.digit;
      console.log(`[DTMF] digit="${digit}" +${Date.now() - t0}ms`);

      let targetNumber = null;
      if      (digit === state.home_digit)      targetNumber = state.home_number;
      else if (digit === state.placement_digit) targetNumber = state.placement_number;
      else if (digit === state.admin_digit)     targetNumber = state.admin_number;

      if (!targetNumber) {
        // Invalid digit — stop welcome audio, replay menu
        console.log(`[DTMF] invalid digit, replaying menu`);
        await telnyxAPI(`/calls/${callId}/actions/playback_stop`);
        await telnyxAPI(`/calls/${callId}/actions/playback_start`, {
          audio_url:    state.invalid_option_audio_url || state.welcome_audio_url,
          client_state: btoa(JSON.stringify(state)),
        });
        return respond;
      }

      // Valid digit — stop welcome audio immediately
      console.log(`[DTMF] valid digit → target ${targetNumber}, stopping welcome audio +${Date.now() - t0}ms`);
      await telnyxAPI(`/calls/${callId}/actions/playback_stop`);

      if (state.pre_action_audio_url) {
        // Play pre-transfer audio; transfer will execute on call.playback.ended
        await telnyxAPI(`/calls/${callId}/actions/playback_start`, {
          audio_url:    state.pre_action_audio_url,
          client_state: btoa(JSON.stringify({
            facility_id:  state.facility_id,
            caller_number: state.caller_number,
            receiving_number: state.receiving_number,
            next_action:  "transfer",
            target_number: targetNumber,
          })),
        });
        console.log(`[DTMF] pre-action audio started +${Date.now() - t0}ms`);
      } else {
        // No pre-action audio — transfer immediately
        await telnyxAPI(`/calls/${callId}/actions/transfer`, {
          to:          targetNumber,
          from:        payload.to,
          timeout_secs: 30,
        });
        console.log(`[DTMF] direct transfer initiated +${Date.now() - t0}ms`);
      }
    }

    // ─── call.playback.ended ─────────────────────────────────────────────────
    // Executes the transfer after pre-action audio finishes
    if (eventType === "call.playback.ended") {
      const state = decodeState(payload?.client_state);

      // Only transfer if this was the pre-action audio (next_action === "transfer")
      if (state.next_action === "transfer" && state.target_number) {
        // Don't transfer if the call already hung up during playback
        if (payload?.status === "call_hangup") {
          console.log("Playback ended due to hangup — skipping transfer");
          return respond;
        }
        console.log(`Transfer to ${state.target_number} after pre-action audio`);
        await telnyxAPI(`/calls/${callId}/actions/transfer`, {
          to:          state.target_number,
          from:        payload.to,
          timeout_secs: 30,
        });
      }
    }

    // ─── call.bridged ────────────────────────────────────────────────────────
    // Call is now connected to the transferred destination — start recording here
    if (eventType === "call.bridged") {
      // Only record on the inbound PSTN leg
      if (payload?.calling_party_type !== "pstn") return respond;
      
      console.log("Call bridged, starting recording for:", callId);
      await fetch(`https://api.telnyx.com/v2/calls/${callId}/actions/record_start`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          format: "mp3",
          channels: "single"
        })
      });
      console.log("Recording started for call:", callId);
    }

    // ─── call.recording.saved ───────────────────────────────────────────────────
    // Triggered when Telnyx saves a recording (alternative event)
    if (eventType === "call.recording.saved") {
      console.log("Recording saved payload:", JSON.stringify(payload));
      
      const recordingUrl = payload?.recording_urls?.mp3 || payload?.public_recording_urls?.mp3;
      const state = decodeState(payload?.client_state);
      console.log("Decoded client_state:", JSON.stringify(state));

      if (!recordingUrl) {
        console.log(`[Recording.Saved] Missing recording URL, skipping`);
        return respond;
      }

      // Calculate duration from timestamps
      const startTime = new Date(payload?.recording_started_at).getTime();
      const endTime = new Date(payload?.recording_ended_at).getTime();
      const durationSeconds = startTime && endTime ? Math.round((endTime - startTime) / 1000) : 0;

      console.log(`[Recording.Saved] Processing call_session_id=${payload?.call_session_id}`);
      console.log("Passing to processCallRecording - caller:", state.caller_number, "receiving:", state.receiving_number);

      try {
        await base44.functions.invoke('processCallRecording', {
          recordingUrl: recordingUrl,
          facilityId: state.facility_id || 'unknown',
          callControlId: payload?.call_session_id || callId,
          callerNumber: state.caller_number || "unknown",
          receivingNumber: state.receiving_number || "unknown",
          durationSeconds: durationSeconds,
        });
        console.log(`[Recording.Saved] Invoked processCallRecording`);
      } catch (err) {
        console.error(`[Recording.Saved] Error: ${err.message}`);
      }
    }

    // ─── call.recording.finished ─────────────────────────────────────────────
    // Triggered when Telnyx finishes recording a call
    if (eventType === "call.recording.finished") {
      const recordingUrl = payload?.recording_download_urls?.[0];
      const state = decodeState(payload?.client_state);

      if (!recordingUrl || !state.facility_id) {
        console.log(`[Recording] Missing recording URL or facility_id, skipping storage`);
        return respond;
      }

      console.log(`[Recording] Processing for facility ${state.facility_id}`);

      try {
        // Download recording from Telnyx
        const recordRes = await fetch(recordingUrl);
        if (!recordRes.ok) throw new Error(`Telnyx download failed: ${recordRes.status}`);
        const audioBuffer = await recordRes.arrayBuffer();
        console.log(`[Recording] Downloaded ${audioBuffer.byteLength} bytes`);

        // Initialize Supabase
        const supabaseUrl = Deno.env.get('SUPABASE_URL');
        const supabaseKey = Deno.env.get('SUPABASE_KEY');
        const supabase = await (await import('npm:@supabase/supabase-js@2.45.0')).createClient(supabaseUrl, supabaseKey);

        // Upload to Supabase
        const filePath = `${state.facility_id}/${Date.now()}-${callId}.mp3`;
        const { error: uploadError } = await supabase.storage
          .from('call-recordings')
          .upload(filePath, audioBuffer, { contentType: 'audio/mpeg', upsert: false });
        
        if (uploadError) throw uploadError;
        console.log(`[Recording] Uploaded to Supabase: ${filePath}`);

        // Create signed URL
        const { data: signedData } = await supabase.storage
          .from('call-recordings')
          .createSignedUrl(filePath, 60 * 60 * 24 * 7); // 7-day expiry
        
        const playbackUrl = signedData?.signedUrl || recordingUrl;

        // Store metadata in Base44
        await base44.entities.CallRecording.create({
          facility_id: state.facility_id,
          call_control_id: callId,
          caller_number: payload?.from || 'unknown',
          receiving_number: payload?.to || 'unknown',
          recording_url: playbackUrl,
          storage_path: filePath,
          bucket_name: 'call-recordings',
          duration_seconds: payload?.duration_seconds || 0,
          recorded_at: new Date().toISOString(),
          status: 'stored',
        });
        console.log(`[Recording] Stored metadata in Base44`);
      } catch (err) {
        console.error(`[Recording] Error storing: ${err.message}`);
        // Still mark as processed to avoid retry loops
        try {
          await base44.entities.CallRecording.create({
            facility_id: state.facility_id,
            call_control_id: callId,
            caller_number: payload?.from || 'unknown',
            receiving_number: payload?.to || 'unknown',
            status: 'error',
            error_message: err.message,
          });
        } catch (_) {}
      }
    }

  } catch (err) {
    console.error("ERROR:", err);
  }

  return respond;
});