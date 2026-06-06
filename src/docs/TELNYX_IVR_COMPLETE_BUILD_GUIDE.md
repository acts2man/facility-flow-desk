# Telnyx IVR System — Complete Build Guide
**Version:** Production-Ready  
**Last Updated:** April 2026  
**Status:** Fully working, zero-latency digit response

---

## Table of Contents

1. [System Overview](#1-system-overview)
2. [Architecture Diagram](#2-architecture-diagram)
3. [Telnyx Account Setup](#3-telnyx-account-setup)
4. [Supabase Audio Storage Setup](#4-supabase-audio-storage-setup)
5. [Database Entities / Schema](#5-database-entities--schema)
6. [Backend Webhook Function](#6-backend-webhook-function)
7. [Complete Call Flow — Step by Step](#7-complete-call-flow--step-by-step)
8. [Critical Design Decisions](#8-critical-design-decisions)
9. [Known Telnyx Gotchas](#9-known-telnyx-gotchas)
10. [Audio File Requirements](#10-audio-file-requirements)
11. [Environment Variables / Secrets](#11-environment-variables--secrets)
12. [Testing Checklist](#12-testing-checklist)
13. [Troubleshooting Guide](#13-troubleshooting-guide)

---

## 1. System Overview

This is a **multi-facility IVR (Interactive Voice Response) system** built on top of Telnyx's Call Control API. It allows multiple care home facilities to share a single codebase while each having their own:

- Dedicated inbound phone number
- Custom welcome audio
- Custom pre-transfer ("this call may be recorded") audio
- Custom routing digits (e.g., "Press 1 for the home, Press 2 for placement")
- Custom destination phone numbers per menu option

### Tech Stack
- **Phone carrier / call control:** Telnyx (Call Control v2 API)
- **Audio file hosting:** Supabase Storage (public bucket)
- **Webhook handler:** Deno (serverless backend function)
- **Database:** Base44 entities (or any REST-accessible DB)
- **Frontend admin:** React (for managing facilities and audio)

---

## 2. Architecture Diagram

```
CALLER
  │
  │ dials Telnyx number (e.g. +19162373674)
  ▼
TELNYX
  │
  │ POST webhook events to your server
  ▼
WEBHOOK HANDLER (Deno function)
  │
  ├─ call.initiated     → answer the call
  ├─ call.answered      → play welcome audio (playback_start)
  ├─ call.dtmf.received → INSTANT digit response (stop audio → play pre-transfer audio)
  ├─ call.playback.ended → execute transfer (after pre-transfer audio finishes)
  └─ call.hangup        → ignored (handled gracefully)
  │
  ├─ Reads from: Facility DB (on call.answered only)
  └─ Calls: Telnyx API (answer, playback_start, playback_stop, transfer)

SUPABASE STORAGE
  └─ Hosts .mp3 audio files at public URLs
     └─ Used by Telnyx to stream audio to the caller
```

---

## 3. Telnyx Account Setup

### Step 1: Create a Telnyx Account
- Go to https://telnyx.com and sign up
- Complete identity verification

### Step 2: Buy Phone Numbers
- Go to **Numbers → Search & Buy**
- Buy one number per facility (or one shared number if you only have one facility)
- Note each number in E.164 format: `+19162373674`

### Step 3: Create a Call Control Application
- Go to **Voice → Call Control Applications → New Application**
- Name it (e.g., "IVR Webhook Handler")
- Set the **Webhook URL** to your deployed backend function URL
  - Example: `https://yourdomain.com/api/functions/telnyxVoiceWebhook`
- Set **Webhook API Version** to `API v2`
- Enable these webhook events:
  - `call.initiated`
  - `call.answered`
  - `call.dtmf.received` ← **CRITICAL — this is what enables instant digit response**
  - `call.playback.started`
  - `call.playback.ended`
  - `call.hangup`
- Save the application and note its **Application ID**

### Step 4: Assign Numbers to the Application
- Go to **Numbers → My Numbers**
- For each number, click it → set **Voice** to use your Call Control Application
- Save

### Step 5: Get Your API Key
- Go to **Auth → API Keys → Create API Key**
- Copy and store securely as `TELNYX_API_KEY`

---

## 4. Supabase Audio Storage Setup

### Step 1: Create a Supabase Project
- Go to https://supabase.com → New Project
- Note your **Project URL** and **anon key**

### Step 2: Create a Storage Bucket
- Go to **Storage → New Bucket**
- Name: `ivr-audio`
- Set to **Public** (Telnyx must be able to fetch the audio files without auth)

### Step 3: Set Bucket Policy
In the Supabase SQL editor, run:
```sql
-- Allow public read access to ivr-audio bucket
CREATE POLICY "Public read access for IVR audio"
ON storage.objects FOR SELECT
USING (bucket_id = 'ivr-audio');
```

### Step 4: Folder Structure
Organize audio files per facility using the facility's database ID:
```
ivr-audio/
  {facility_id}/
    welcome-{timestamp}.mp3
    preaction-{timestamp}.mp3
    invalid-{timestamp}.mp3
```

### Step 5: Audio Upload
When an admin uploads audio via your frontend:
1. Upload the file to Supabase Storage at `ivr-audio/{facility_id}/{type}-{Date.now()}.mp3`
2. Get the public URL: `https://{project}.supabase.co/storage/v1/object/public/ivr-audio/{facility_id}/{filename}.mp3`
3. Save that URL to the Facility record in your DB

### Audio URL Format
```
https://qepeuszaemuuurlpnjfl.supabase.co/storage/v1/object/public/ivr-audio/69c566442863c2f430be5fa4/welcome-1775250673049.mp3
```
Telnyx fetches this URL directly when it needs to play audio to the caller.

---

## 5. Database Entities / Schema

### Facility Entity
This is the core config record for each care home.

```json
{
  "name": "Facility",
  "properties": {
    "name": { "type": "string" },
    "address": { "type": "string" },
    "llc_id": { "type": "string" },
    "is_active": { "type": "boolean", "default": false },

    // Telnyx inbound number — must match exactly what Telnyx sends as `payload.to`
    "telnyx_number": { "type": "string", "description": "E.164 format: +19162373674" },

    // Destination numbers for each menu option
    "home_number":      { "type": "string", "description": "Where 'Care Home' calls route to" },
    "placement_number": { "type": "string", "description": "Where 'Placement' calls route to" },
    "admin_number":     { "type": "string", "description": "Where 'Admin' calls route to" },

    // Digits callers press to select each option
    "home_digit":      { "type": "string", "default": "1" },
    "placement_digit": { "type": "string", "default": "2" },
    "admin_digit":     { "type": "string", "default": "3" },

    // Audio file URLs (stored in Supabase, publicly accessible)
    "welcome_audio_url":        { "type": "string", "description": "Main menu greeting" },
    "pre_action_audio_url":     { "type": "string", "description": "Plays before transfer (e.g., 'this call may be recorded')" },
    "invalid_option_audio_url": { "type": "string", "description": "Plays when invalid digit pressed" }
  }
}
```

### FacilityIvrOption Entity (Optional — for custom menu items)
For facilities that need more than 3 routing options:
```json
{
  "name": "FacilityIvrOption",
  "properties": {
    "facility_id":         { "type": "string" },
    "digit":               { "type": "string" },
    "label":               { "type": "string" },
    "target_phone_number": { "type": "string" },
    "audio_url":           { "type": "string" },
    "is_active":           { "type": "boolean", "default": true }
  }
}
```

---

## 6. Backend Webhook Function

This is the complete, production-ready webhook handler. Deploy it as a serverless Deno function.

```javascript
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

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
      // Ignore outgoing legs (created by transfers — not real inbound calls)
      if (payload?.direction === "outgoing") return respond;

      const normalize = (num) => num?.replace(/\D/g, '') || '';
      const normalizedTo = normalize(payload?.to);

      // Find the facility whose Telnyx number matches the dialed number
      const allFacilities = await base44.entities.Facility.list();
      const facility = allFacilities.find(f =>
        f.telnyx_number && normalize(f.telnyx_number) === normalizedTo && f.is_active
      );

      if (!facility) {
        console.log(`No active facility found for ${payload?.to}`);
        await telnyxAPI(`/calls/${callId}/actions/hangup`);
        return respond;
      }

      console.log(`Found facility: ${facility.name} (${facility.id})`);

      // Answer the call. Seed facility_id into client_state for the next event.
      await telnyxAPI(`/calls/${callId}/actions/answer`, {
        client_state: btoa(JSON.stringify({ facility_id: facility.id })),
      });
    }

    // ─── call.answered ───────────────────────────────────────────────────────
    if (eventType === "call.answered") {
      const state = decodeState(payload?.client_state);
      if (!state.facility_id) return respond;

      // THIS IS THE ONLY DB READ IN THE ENTIRE CALL FLOW AFTER call.initiated
      const facility = await base44.entities.Facility.get(state.facility_id);

      // Cache ALL routing data into client_state so zero DB reads are needed later
      const routingState = {
        phase:                    "menu",   // ← used to guard against stale DTMF events
        facility_id:              state.facility_id,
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

      // IMPORTANT: Use playback_start (NOT gather_using_audio).
      // gather_using_audio delays call.gather.ended by ~5 seconds.
      // playback_start allows call.dtmf.received to fire instantly.
      await telnyxAPI(`/calls/${callId}/actions/playback_start`, {
        audio_url:    facility.welcome_audio_url,
        client_state: btoa(JSON.stringify(routingState)),
      });
    }

    // ─── call.dtmf.received ──────────────────────────────────────────────────
    // Fires INSTANTLY when a digit is pressed — this is the key to zero-latency routing.
    // Replaces call.gather.ended which has a built-in ~5 second delay on Telnyx's side.
    if (eventType === "call.dtmf.received") {
      const t0    = Date.now();
      const state = decodeState(payload?.client_state);

      // Guard: only act when we're in the menu phase
      // This prevents stale DTMF events from triggering after a transfer starts
      if (!state.facility_id || state.phase !== "menu") return respond;

      const digit = payload?.digit;
      console.log(`[DTMF] digit="${digit}" +${Date.now() - t0}ms`);

      // Resolve target phone number from cached routing state (zero DB reads)
      let targetNumber = null;
      if      (digit === state.home_digit)      targetNumber = state.home_number;
      else if (digit === state.placement_digit) targetNumber = state.placement_number;
      else if (digit === state.admin_digit)     targetNumber = state.admin_number;

      if (!targetNumber) {
        // Invalid digit — stop current audio and replay the menu
        console.log(`[DTMF] invalid digit "${digit}", replaying menu`);
        await telnyxAPI(`/calls/${callId}/actions/playback_stop`);
        await telnyxAPI(`/calls/${callId}/actions/playback_start`, {
          audio_url:    state.invalid_option_audio_url || state.welcome_audio_url,
          client_state: btoa(JSON.stringify(state)),
        });
        return respond;
      }

      // Valid digit — immediately stop the welcome audio
      console.log(`[DTMF] routing to ${targetNumber}, stopping welcome audio +${Date.now() - t0}ms`);
      await telnyxAPI(`/calls/${callId}/actions/playback_stop`);

      if (state.pre_action_audio_url) {
        // Start pre-transfer audio. Transfer will fire when this audio finishes (call.playback.ended).
        await telnyxAPI(`/calls/${callId}/actions/playback_start`, {
          audio_url:    state.pre_action_audio_url,
          client_state: btoa(JSON.stringify({
            facility_id:   state.facility_id,
            next_action:   "transfer",        // ← signals call.playback.ended to transfer
            target_number: targetNumber,
          })),
        });
        console.log(`[DTMF] pre-action audio started +${Date.now() - t0}ms`);
      } else {
        // No pre-transfer audio configured — transfer immediately
        await telnyxAPI(`/calls/${callId}/actions/transfer`, {
          to:           targetNumber,
          from:         payload.to,
          timeout_secs: 30,
        });
        console.log(`[DTMF] direct transfer initiated +${Date.now() - t0}ms`);
      }
    }

    // ─── call.playback.ended ─────────────────────────────────────────────────
    // Executes the transfer AFTER the pre-transfer audio finishes playing.
    if (eventType === "call.playback.ended") {
      const state = decodeState(payload?.client_state);

      if (state.next_action === "transfer" && state.target_number) {
        // Guard: if caller hung up during playback, Telnyx fires playback.ended with status="call_hangup"
        // Attempting to transfer a dead call returns 422. Skip it gracefully.
        if (payload?.status === "call_hangup") {
          console.log("Playback ended due to hangup — skipping transfer");
          return respond;
        }
        console.log(`Transferring to ${state.target_number} after pre-action audio`);
        await telnyxAPI(`/calls/${callId}/actions/transfer`, {
          to:           state.target_number,
          from:         payload.to,
          timeout_secs: 30,
        });
      }
    }

  } catch (err) {
    console.error("ERROR:", err);
  }

  return respond;
});
```

---

## 7. Complete Call Flow — Step by Step

### Full Timeline with Timestamps

```
T+0.0s  Caller dials +19162373674
T+0.1s  Telnyx fires: call.initiated (direction: "incoming")
        → Webhook: find facility by phone number → answer call
        → client_state: { facility_id: "abc123" }

T+1.0s  Telnyx fires: call.answered
        → Webhook: fetch facility from DB (ONLY DB read after initiated)
        → Cache all routing data into client_state
        → Call: playback_start (welcome audio)
        → client_state: { phase: "menu", home_digit: "1", home_number: "+1...", ... }

T+1.5s  Telnyx fires: call.playback.started (welcome audio begins)
        → Webhook: no action needed

T+3.0s  Caller presses "1"
T+3.0s  Telnyx fires: call.dtmf.received (INSTANT — fires the moment digit is pressed)
        → Webhook: decode state, match digit "1" to home_number
        → Call: playback_stop (stops welcome audio immediately)
        → Call: playback_start (pre-transfer audio: "This call may be recorded...")
        → client_state: { next_action: "transfer", target_number: "+19166939246" }

T+3.1s  Telnyx fires: call.playback.started (pre-transfer audio begins)
        → Webhook: no action needed

T+6.0s  Pre-transfer audio finishes
T+6.0s  Telnyx fires: call.playback.ended (status: "completed")
        → Webhook: next_action === "transfer" → execute transfer to +19166939246

T+6.1s  Transfer initiated — caller is bridged to destination
```

### Key Insight: Why NOT gather_using_audio

| Method | Digit Detection | Latency |
|--------|----------------|---------|
| `gather_using_audio` → `call.gather.ended` | ~5 seconds after digit pressed | ❌ Very slow |
| `playback_start` → `call.dtmf.received` | Instant (< 100ms) | ✅ Instant |

Telnyx's `gather_using_audio` + `call.gather.ended` has a built-in processing delay of 3–5 seconds because Telnyx waits for the gather timeout before firing the event. `call.dtmf.received` fires the millisecond the DTMF tone is detected.

---

## 8. Critical Design Decisions

### Decision 1: client_state as the State Machine
Every Telnyx webhook event carries the `client_state` field — a Base64-encoded JSON blob that you set and Telnyx echoes back on every event. This is used as the **single source of truth for call state**, eliminating all mid-call database reads.

**Data flow:**
```
call.initiated  → stores: { facility_id }
call.answered   → reads facility from DB, stores: { phase, all routing data }
call.dtmf.received → reads from state only (zero DB), stores: { next_action, target_number }
call.playback.ended → reads from state only (zero DB), executes transfer
```

### Decision 2: phase: "menu" Guard
The `phase: "menu"` flag in client_state prevents stale or duplicate DTMF events from firing after the user has already selected an option. Once the DTMF handler fires and switches to pre-transfer audio, the new client_state no longer has `phase: "menu"`, so any duplicate DTMF events are silently ignored.

### Decision 3: Handling hangup During Playback
When a caller hangs up while pre-transfer audio is playing, Telnyx fires `call.playback.ended` with `status: "call_hangup"`. If you attempt to transfer at this point, Telnyx returns a `422 Call has already ended` error. The handler explicitly checks for this status and skips the transfer.

### Decision 4: Direction Check on call.initiated
When a transfer is executed, Telnyx fires a `call.initiated` event for the **outgoing leg** of the transfer (direction: "outgoing"). Without the direction check, the webhook would try to find a facility for a non-inbound call and hang it up. Always filter out outgoing legs immediately.

### Decision 5: Normalizing Phone Numbers
Telnyx may deliver phone numbers in different formats (`+19162373674` vs `19162373674` vs `(916) 237-3674`). Strip all non-digit characters before comparing:
```javascript
const normalize = (num) => num?.replace(/\D/g, '') || '';
```

---

## 9. Known Telnyx Gotchas

### 1. gather_using_audio Has a ~5 Second Delay
**Problem:** `call.gather.ended` doesn't fire until Telnyx's gather timeout elapses.  
**Solution:** Use `playback_start` instead and listen to `call.dtmf.received`.

### 2. playback_stop Must Be Called Before playback_start
If you call `playback_start` while audio is already playing, Telnyx may queue it or ignore it. Always call `playback_stop` first, then immediately `playback_start`.

### 3. Transfer Creates a New call.initiated (Direction: outgoing)
Every `transfer` action creates a new outgoing call leg. This fires `call.initiated` again. Without filtering `direction === "outgoing"`, your webhook will try to answer it as an inbound call and break.

### 4. call.playback.ended Fires on Hangup Too
If a caller hangs up mid-audio, `call.playback.ended` fires with `status: "call_hangup"`. Attempting to transfer at this point returns HTTP 422. Always check the status before transferring.

### 5. client_state Must Be Base64-Encoded
Telnyx requires `client_state` to be a Base64-encoded string. Always:
```javascript
// Encode
btoa(JSON.stringify({ my: "data" }))

// Decode
JSON.parse(atob(encodedString))
```

### 6. Telnyx Numbers Must Match Exactly
The `payload.to` from Telnyx will always be in E.164 format (`+1XXXXXXXXXX`). If you store numbers differently in your DB, normalize both sides before comparing.

### 7. Always Return 200 Immediately
Telnyx will retry webhook delivery if it doesn't receive a 200 response quickly. Structure your code to return 200 at the start, not at the end of processing — or return it before any async DB/API calls in error paths.

---

## 10. Audio File Requirements

### Format
- **Codec:** MP3 or WAV (MP3 recommended for size)
- **Sample Rate:** 8000 Hz or 16000 Hz (match Telnyx's codec — usually PCMU at 8kHz)
- **Bitrate:** 64kbps is sufficient
- **Channels:** Mono

### Audio Files Needed Per Facility

| File | Purpose | Typical Content |
|------|---------|-----------------|
| `welcome.mp3` | Main menu greeting | "Thank you for calling [Facility Name]. Press 1 for the care home, Press 2 for placement..." |
| `preaction.mp3` | Pre-transfer notice | "Please hold while we connect your call. This call may be recorded for quality assurance." |
| `invalid.mp3` | Invalid digit response | "I'm sorry, that is not a valid option. Please press 1 for the care home..." |

### Hosting Requirements
- Files must be **publicly accessible** via HTTPS URL
- No authentication headers required (Telnyx fetches them directly)
- Supabase public storage bucket works perfectly

### Tips
- Keep `preaction.mp3` to 3–5 seconds. Long messages frustrate callers.
- Keep `welcome.mp3` under 15 seconds with all options listed.
- Record at a professional microphone or use text-to-speech (ElevenLabs, Google TTS, etc.)

---

## 11. Environment Variables / Secrets

| Variable | Value | Where to Get It |
|----------|-------|-----------------|
| `TELNYX_API_KEY` | `KEYxxxxx...` | Telnyx Dashboard → Auth → API Keys |
| `SUPABASE_URL` | `https://xxx.supabase.co` | Supabase → Project Settings → API |
| `SUPABASE_KEY` | `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...` | Supabase → Project Settings → API → anon key |

---

## 12. Testing Checklist

### Before Going Live
- [ ] Telnyx number purchased and assigned to Call Control Application
- [ ] Webhook URL is publicly accessible (not localhost)
- [ ] Webhook URL registered in Telnyx application settings
- [ ] `TELNYX_API_KEY` secret is set in your environment
- [ ] Facility record created with:
  - [ ] `telnyx_number` set (E.164 format: `+1XXXXXXXXXX`)
  - [ ] `is_active: true`
  - [ ] `welcome_audio_url` pointing to a valid public MP3
  - [ ] `pre_action_audio_url` pointing to a valid public MP3
  - [ ] At least one routing digit + destination number configured
- [ ] Audio files are publicly accessible (test by opening URL in browser)

### Test Scenarios

#### Test 1: Happy Path
1. Call the Telnyx number from a real phone
2. Hear welcome audio play
3. Press a valid digit (e.g., "1")
4. ✅ Welcome audio stops **immediately** (no delay)
5. ✅ Pre-transfer audio begins immediately
6. ✅ After pre-transfer audio ends, call rings through to destination number

#### Test 2: Invalid Digit
1. Call the Telnyx number
2. While welcome audio plays, press an invalid digit (e.g., "9")
3. ✅ Welcome audio stops
4. ✅ Invalid option audio plays
5. ✅ Menu repeats

#### Test 3: Hangup During Pre-Transfer Audio
1. Call the Telnyx number
2. Press a valid digit
3. During pre-transfer audio, hang up
4. ✅ No errors in logs (no 422 from Telnyx)
5. ✅ No phantom transfer attempted

#### Test 4: No Pre-Transfer Audio Configured
1. Set `pre_action_audio_url` to null in facility config
2. Call the Telnyx number
3. Press a valid digit
4. ✅ Welcome audio stops immediately
5. ✅ Call transfers directly (no intermediate audio)

---

## 13. Troubleshooting Guide

### "No active facility found for +1XXXXXXXXXX"
- Check that `facility.telnyx_number` is stored in E.164 format
- Check that `facility.is_active` is `true`
- Verify the Telnyx number in your DB matches the number purchased in Telnyx

### "422 Call has already ended" on transfer
- Caller hung up before transfer executed
- Add `if (payload?.status === "call_hangup") return;` check in `call.playback.ended`
- This is now handled in the production code above

### Welcome audio plays but pressing digit does nothing
- Check that `call.dtmf.received` is enabled in your Telnyx Call Control Application webhook settings
- Verify the event is being logged in your webhook handler
- Make sure `phase: "menu"` is in the client_state you're sending with `playback_start`

### Transfer audio plays but call never transfers
- Check `call.playback.ended` logs — look for `next_action: "transfer"`
- Verify `target_number` is in E.164 format in your client_state
- Check for `status: "call_hangup"` — caller may have hung up

### 5-second delay after digit press
- You're using `gather_using_audio` + `call.gather.ended` — switch to `playback_start` + `call.dtmf.received`
- This is the single most common Telnyx IVR performance issue

### Audio doesn't play / callers hear silence
- Verify audio URL is publicly accessible (open in browser — must download/play without auth)
- Check Supabase bucket is set to Public
- Check audio file format (MP3, 8kHz or 16kHz, mono preferred)
- Look for Telnyx API response errors in `playback_start` logs

### Transfer goes to wrong number
- Check the `home_digit`, `placement_digit`, `admin_digit` values in your facility record
- Log the digit received and the state — compare them character by character
- Phone number normalization: make sure destination numbers are stored in E.164 format

---

## Appendix A: Telnyx API Reference

### Base URL
```
https://api.telnyx.com/v2
```

### Answer a Call
```
POST /calls/{call_control_id}/actions/answer
{ "client_state": "base64string" }
```

### Start Audio Playback
```
POST /calls/{call_control_id}/actions/playback_start
{
  "audio_url": "https://yourdomain.com/audio.mp3",
  "client_state": "base64string"
}
```

### Stop Audio Playback
```
POST /calls/{call_control_id}/actions/playback_stop
{}
```

### Transfer a Call
```
POST /calls/{call_control_id}/actions/transfer
{
  "to": "+19166939246",
  "from": "+19162373674",
  "timeout_secs": 30
}
```

### Hang Up a Call
```
POST /calls/{call_control_id}/actions/hangup
{}
```

---

## Appendix B: Webhook Event Reference

| Event | When It Fires | Key Payload Fields |
|-------|--------------|-------------------|
| `call.initiated` | New call arrives | `direction`, `to`, `from`, `call_control_id` |
| `call.answered` | Call was answered by your webhook | `client_state` |
| `call.dtmf.received` | Caller pressed a digit | `digit` (single char), `client_state` |
| `call.playback.started` | Audio began playing to caller | `media_url`, `client_state` |
| `call.playback.ended` | Audio finished or call hung up | `status` ("completed" or "call_hangup"), `client_state` |
| `call.hangup` | Call ended | `hangup_cause`, `hangup_source` |

---

## Appendix C: client_state Payload Schemas

### Phase 1: After call.initiated → answer
```json
{
  "facility_id": "69c566442863c2f430be5fa4"
}
```

### Phase 2: After call.answered → welcome audio
```json
{
  "phase": "menu",
  "facility_id": "69c566442863c2f430be5fa4",
  "welcome_audio_url": "https://...supabase.co/.../welcome.mp3",
  "pre_action_audio_url": "https://...supabase.co/.../preaction.mp3",
  "invalid_option_audio_url": "https://...supabase.co/.../invalid.mp3",
  "home_digit": "1",
  "home_number": "+19166939246",
  "placement_digit": "2",
  "placement_number": "+19166939246",
  "admin_digit": "3",
  "admin_number": null
}
```

### Phase 3: After call.dtmf.received → pre-transfer audio
```json
{
  "facility_id": "69c566442863c2f430be5fa4",
  "next_action": "transfer",
  "target_number": "+19166939246"
}
```

---

*This document reflects the fully working, production-deployed Telnyx IVR system as of April 2026. Every design decision has been validated through live call testing and log analysis.*