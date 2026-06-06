# Telnyx Audio IVR Implementation Guide

## Overview
Complete guide for implementing pre-recorded audio IVR system with Telnyx and Supabase.

**Key Changes from Text-to-Speech:**
- ❌ No more `speak` actions
- ✅ All playback uses `playback_start` with audio URLs
- ✅ All audio stored in Supabase as configuration URLs
- ✅ Proper sequencing: playback → delay → gather → DTMF handling

---

## Architecture

```
┌─────────────────┐
│  Incoming Call  │
└────────┬────────┘
         │
         ▼
┌─────────────────────────────────┐
│ 1. Answer Call                  │
└────────┬────────────────────────┘
         │
         ▼
┌─────────────────────────────────┐
│ 2. Fetch Facility + IVR Menu    │
│    (from Supabase)              │
└────────┬────────────────────────┘
         │
         ▼
┌─────────────────────────────────┐
│ 3. Play Welcome Audio           │
│    (playback_start)             │
└────────┬────────────────────────┘
         │
         ▼
┌─────────────────────────────────┐
│ 4. Wait for Audio Completion    │
│    (~3-4 seconds)               │
└────────┬────────────────────────┘
         │
         ▼
┌─────────────────────────────────┐
│ 5. Play Menu Audio(s)           │
│    (combined or sequential)     │
└────────┬────────────────────────┘
         │
         ▼
┌─────────────────────────────────┐
│ 6. Start Gather (DTMF)          │
│    (minimum_digits: 1)          │
└────────┬────────────────────────┘
         │
         ▼
┌─────────────────────────────────┐
│ 7. Process DTMF & Route Call    │
│    (hangup, transfer, or retry) │
└─────────────────────────────────┘
```

---

## Step 1: Apply Database Migration

Run this SQL in Supabase to add audio URL fields:

```sql
-- In Supabase SQL Editor, copy and run:
-- database/migration-audio-urls.sql
```

**What's Added:**
- `facilities.welcome_audio_url` — Welcome message
- `facilities.invalid_option_audio_url` — Invalid DTMF fallback
- `facility_ivr_options.audio_url` — Per-option audio

---

## Step 2: Deploy Backend Functions

All functions are auto-deployed:

| Function | Purpose |
|----------|---------|
| `telnyxAudioIvrWebhook` | Main webhook handler (call.initiated → gather → routing) |
| `updateFacilityAudioUrlsFunction` | Update facility audio URLs |
| `updateIvrOptionAudioFunction` | Update IVR option audio URL |

---

## Step 3: Configure Telnyx Webhook

1. Go to **Telnyx Portal** → **Call Control API** → **Outbound Calls** → **Webhooks**
2. Set webhook URL to your function endpoint
3. Subscribe to events:
   - `call.initiated`
   - `call.gather.finish`

**Webhook URL Pattern:**
```
https://base44.app/api/functions/telnyxAudioIvrWebhook
```

---

## Step 4: Upload Audio Files

Audio files must be:
- ✅ Public HTTPS URLs (S3, CloudFront, Bunny CDN, etc.)
- ✅ MP3 or WAV format
- ✅ Accessible without authentication
- ✅ CORS enabled (for browser playback in admin panel)

### Recommended: AWS S3 with CloudFront

1. Create S3 bucket: `telnyx-audio-files`
2. Upload MP3 files to: `/audio/welcome-[facility-name].mp3`
3. Create CloudFront distribution
4. Set bucket policy to public read:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::telnyx-audio-files/*"
    }
  ]
}
```

### Alternative Audio Hosting

- **Bunny CDN** (cheap, fast)
- **Cloudflare R2** (S3-compatible)
- **Azure Blob Storage** (with public access)
- **Google Cloud Storage** (with public access)

---

## Step 5: Configure Audio URLs via Admin Panel

1. Navigate to `/telnyx-audio-ivr` in your app
2. Select a facility
3. Click **Edit** on Welcome Audio, Invalid Option Audio, or IVR options
4. Paste full HTTPS URLs to your audio files
5. Click **Save**

### Audio URL Examples

```
https://my-bucket.s3.amazonaws.com/audio/welcome-care-home.mp3
https://cdn.example.com/telnyx/invalid-option.mp3
https://storage.bunny.com/telnyx/press-1-placement.mp3
```

---

## Step 6: Webhook Behavior

### Call Flow: `call.initiated`

```javascript
// 1. Call arrives
eventType === 'call.initiated'

// 2. Answer call
POST /calls/{callId}/actions/answer

// 3. Lookup facility in Supabase
GET from facilities WHERE telnyx_number = incomingNumber

// 4. Play welcome audio
POST /calls/{callId}/actions/playback_start
{
  "audio_url": "https://..."
}

// 5. Wait for audio completion
setTimeout(4000) // ~3-4 seconds for typical welcome

// 6. Play menu audio (combined or sequential)
POST /calls/{callId}/actions/playback_start
{
  "audio_url": "https://..." // Combined menu OR first option
}

// 7. Start DTMF gather
POST /calls/{callId}/actions/gather_start
{
  "minimum_digits": 1,
  "maximum_digits": 1,
  "timeout_millis": 5000,
  "valid_digits": "123" // From facility_ivr_options
}
```

### Call Flow: `call.gather.finish`

```javascript
// 1. DTMF received
eventType === 'call.gather.finish'
dtmfDigits === '2' // User pressed 2

// 2. Lookup matching option in facility_ivr_options
matchedOption = facility.options.find(o => o.digit === '2')

// 3. If valid → dial
POST /calls/{callId}/actions/dial
{
  "to": { "phone_number": matchedOption.targetNumber },
  "from": { "phone_number": facility.telnyxNumber } // Mask caller ID
}

// 4. If invalid → play fallback + retry gather
POST /calls/{callId}/actions/playback_start
{
  "audio_url": facility.invalid_option_audio_url
}
setTimeout(2000)
POST /calls/{callId}/actions/gather_start { ... } // Restart
```

---

## Timing & Delays

**Critical for proper sequencing:**

| Action | Delay | Reason |
|--------|-------|--------|
| Answer → Welcome Playback | 1s | Allow call setup |
| Welcome Audio → Menu Audio | 3-4s | Let welcome finish + buffer |
| Menu Audio → Gather Start | 2-3s | Let menu finish + buffer |
| Invalid Audio → Gather Restart | 2s | Let invalid finish + buffer |

**Adjust based on your audio lengths:**
- Short welcome (< 2s): use 2s delay
- Long menu (> 3s): use 4s delay
- Always add 500ms buffer

---

## Audio File Recommendations

### Welcome Audio
- **Duration:** 3-5 seconds
- **Content:** "Welcome to [Facility Name]. Press 1 for placement, press 2 for care home, press 3 for admin."
- **Format:** MP3, 16kHz mono

### IVR Option Audio
- **Duration:** 1-2 seconds per option
- **Content:** "Press 1 for Placement Department" (spoken separately)
- **Format:** MP3, 16kHz mono
- **Alternative:** Single combined menu file (4-5s)

### Invalid Option Audio
- **Duration:** 1-2 seconds
- **Content:** "Invalid option. Please try again."
- **Format:** MP3, 16kHz mono

---

## Testing Checklist

### Manual Testing

1. ✅ Call your Telnyx number
2. ✅ Verify welcome audio plays
3. ✅ Press DTMF digit (e.g., 1)
4. ✅ Verify transfer to destination
5. ✅ Test invalid DTMF (press 9)
6. ✅ Verify invalid audio plays + menu restarts

### In Admin Panel

1. ✅ Create/update facility with audio URLs
2. ✅ Click play icon to preview audio (browser playback)
3. ✅ Verify all option audios are configured
4. ✅ Test with different facilities

### Logs

Check Telnyx logs in Portal:
- Call status: `completed` or `hung_up`
- Actions: `answer`, `playback_start`, `gather_start`, `dial`
- DTMF: `digits` field

---

## Webhook Code Highlights

### Key Function: Get Facility + Menu

```javascript
async function getFacilityAndMenu(telnyxNumber) {
  const { data } = await supabase.rpc('get_facility_ivr_menu', {
    p_telnyx_number: telnyxNumber,
  });

  const { data: facility } = await supabase
    .from('facilities')
    .select('*')
    .eq('id', data[0].facility_id)
    .single();

  return {
    facilityId: facility.id,
    welcomeAudioUrl: facility.welcome_audio_url,
    invalidOptionAudioUrl: facility.invalid_option_audio_url,
    options: data.map(row => ({
      digit: row.digit,
      label: row.label,
      actionType: row.action_type,
      targetNumber: row.target_number,
      audioUrl: row.audio_url,
    })),
  };
}
```

### Key Function: Play Audio + Delay

```javascript
async function playAudioWithDelay(callId, audioUrl, delayMs) {
  await callTelnyxAPI('POST', `/calls/${callId}/actions/playback_start`, {
    audio_url: audioUrl,
  });
  console.log(`🔊 Playing: ${audioUrl}`);
  
  // Wait for audio to complete before next action
  await new Promise(resolve => setTimeout(resolve, delayMs));
}
```

### Key Function: DTMF Routing

```javascript
if (eventType === 'call.gather.finish') {
  const dtmfDigits = payload?.digits;
  const matchedOption = facilityData.options.find(o => o.digit === dtmfDigits);

  if (!matchedOption) {
    // Invalid → play fallback + retry
    await playAudioWithDelay(callId, facility.invalid_option_audio_url, 2000);
    await startGather(callId, facilityData.options);
  } else if (matchedOption.actionType === 'transfer') {
    // Valid → dial
    await callTelnyxAPI('POST', `/calls/${callId}/actions/dial`, {
      to: { phone_number: matchedOption.targetNumber },
      from: { phone_number: facilityData.telnyxNumber },
    });
  }
}
```

---

## Troubleshooting

### Audio Not Playing

**Symptom:** Call completes silently, no audio heard

**Causes:**
1. ❌ Invalid audio URL format
2. ❌ Audio file doesn't exist (404)
3. ❌ Not using HTTPS
4. ❌ Audio file is too large (> 25MB)

**Fix:**
- Verify URL in admin panel → try **Play** button
- Check browser console for CORS errors
- Ensure URL returns `200 OK` with audio MIME type

### DTMF Not Detected

**Symptom:** Gather times out, no DTMF registration

**Causes:**
1. ❌ Gather not started after menu audio completes
2. ❌ `timeout_millis` too short
3. ❌ `valid_digits` incorrect

**Fix:**
- Increase `timeout_millis` to 8000
- Verify `valid_digits` includes pressed digit
- Check logs for `gather_start` action

### Transfer Not Working

**Symptom:** Call hangs up instead of connecting

**Causes:**
1. ❌ Invalid target phone number
2. ❌ Telnyx account lacks outbound permissions
3. ❌ Number format not E.164 (+1...)

**Fix:**
- Verify number format: `+19165551234`
- Test number in Telnyx portal
- Enable outbound calling in Telnyx API settings

### Audio Too Fast/Slow

**Symptom:** Menu starts before welcome finishes

**Causes:**
1. ❌ Delay not matching audio duration

**Fix:**
- Measure actual audio length
- Set delay to: `audio_length_seconds * 1000 + 500`
- Example: 3.2s audio → use `3700ms` delay

---

## Database Schema Reference

### `facilities` Table

```sql
id                          | UUID          | Primary key
name                        | TEXT          | Facility name
telnyx_number              | TEXT          | Incoming Telnyx # (unique)
placement_number           | TEXT          | Department routing #
home_number                | TEXT          | Department routing #
admin_number               | TEXT          | Department routing #
welcome_audio_url          | TEXT          | Welcome audio file
invalid_option_audio_url   | TEXT          | Fallback invalid audio
is_active                  | BOOLEAN       | Soft-delete flag
created_at                 | TIMESTAMP     | Auto-set
updated_at                 | TIMESTAMP     | Auto-update on change
```

### `facility_ivr_options` Table

```sql
id                  | UUID      | Primary key
facility_id         | UUID      | Foreign key → facilities
digit               | TEXT      | Menu digit (0-9, *, #)
label               | TEXT      | Display label
action_type         | TEXT      | "transfer", "hangup", etc.
target_number       | TEXT      | Routing destination
target_key          | TEXT      | Alternative routing key
audio_url           | TEXT      | IVR option audio file
sort_order          | INTEGER   | Menu display order
is_active           | BOOLEAN   | Soft-delete flag
created_at          | TIMESTAMP | Auto-set
updated_at          | TIMESTAMP | Auto-update on change
```

---

## Production Checklist

Before going live:

- ✅ All audio files uploaded to CDN
- ✅ Audio URLs configured in Supabase
- ✅ Webhook URL set in Telnyx portal
- ✅ Test calls successful
- ✅ Invalid DTMF retry working
- ✅ Transfer to all departments working
- ✅ Facility numbers in E.164 format
- ✅ Timeouts adjusted for audio lengths
- ✅ Logging enabled for debugging
- ✅ After-hours routing configured (if needed)

---

## Future Enhancements

1. **Call Recording:** Store `call_logs` table with DTMF pressed
2. **Analytics:** Track which options are pressed most
3. **A/B Testing:** Multiple welcome audios per facility
4. **After-Hours:** Different menu outside business hours
5. **Voicemail:** Route to department voicemail instead of hangup
6. **Speech Recognition:** Use Telnyx speech API instead of DTMF
7. **Multi-Language:** Region-specific audio files

---

**Version:** 1.0  
**Last Updated:** 2026-04-03  
**Status:** Production-Ready