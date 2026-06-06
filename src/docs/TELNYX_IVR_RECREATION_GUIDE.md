# Telnyx IVR — Complete Recreation Guide

> Use this document to set up the exact same multi-facility IVR system from scratch in any new environment.

---

## What This System Does

- Inbound calls to a Telnyx number are answered automatically
- A welcome audio message plays
- A DTMF menu plays (press 1 for Placement, press 2 for Care Home, etc.)
- The caller's keypress routes the call to the correct department number
- Invalid keypresses trigger a fallback audio and restart the menu
- All facility data (numbers, audio URLs, menu options) is stored in Supabase

---

## Prerequisites

| Item | Required |
|------|----------|
| Telnyx account | Yes — with a purchased inbound phone number |
| Supabase project | Yes — free tier works |
| Base44 app | Yes — for backend functions |
| Audio files (MP3/WAV) | Yes — hosted on public HTTPS CDN |

---

## Step 1: Supabase Database Setup

Go to **Supabase → SQL Editor** and run the following:

```sql
-- ============================================================
-- TABLE: facilities
-- ============================================================
CREATE TABLE IF NOT EXISTS facilities (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                      TEXT NOT NULL,
  telnyx_number             TEXT UNIQUE NOT NULL,  -- E.164 format e.g. +19165551234
  placement_number          TEXT,                  -- Transfer destination
  home_number               TEXT,                  -- Transfer destination
  admin_number              TEXT,                  -- Transfer destination
  welcome_audio_url         TEXT,                  -- HTTPS URL to welcome MP3
  invalid_option_audio_url  TEXT,                  -- HTTPS URL to invalid-option MP3
  is_active                 BOOLEAN DEFAULT TRUE,
  created_at                TIMESTAMP DEFAULT now(),
  updated_at                TIMESTAMP DEFAULT now()
);

-- ============================================================
-- TABLE: facility_ivr_options
-- ============================================================
CREATE TABLE IF NOT EXISTS facility_ivr_options (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id     UUID REFERENCES facilities(id) ON DELETE CASCADE,
  digit           TEXT NOT NULL,         -- "1", "2", "3", etc.
  label           TEXT NOT NULL,         -- "Placement Department"
  action_type     TEXT NOT NULL DEFAULT 'transfer',  -- transfer | hangup
  target_number   TEXT,                  -- E.164 destination number
  target_key      TEXT,
  audio_url       TEXT,                  -- Optional per-option audio
  sort_order      INTEGER DEFAULT 1,
  is_active       BOOLEAN DEFAULT TRUE,
  created_at      TIMESTAMP DEFAULT now(),
  updated_at      TIMESTAMP DEFAULT now()
);

-- ============================================================
-- INDEXES
-- ============================================================
CREATE UNIQUE INDEX IF NOT EXISTS idx_facility_ivr_options_unique_digit
  ON facility_ivr_options(facility_id, digit)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_facilities_telnyx_number ON facilities(telnyx_number);
CREATE INDEX IF NOT EXISTS idx_facilities_is_active ON facilities(is_active);
CREATE INDEX IF NOT EXISTS idx_facility_ivr_options_facility_id ON facility_ivr_options(facility_id);

-- ============================================================
-- AUTO-UPDATE TRIGGERS
-- ============================================================
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_facilities_updated_at
  BEFORE UPDATE ON facilities
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER trigger_facility_ivr_options_updated_at
  BEFORE UPDATE ON facility_ivr_options
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- QUERY FUNCTION: get_facility_ivr_menu(telnyx_number)
-- Returns facility row joined with its active menu options
-- ============================================================
CREATE OR REPLACE FUNCTION get_facility_ivr_menu(p_telnyx_number TEXT)
RETURNS TABLE (
  facility_id   UUID,
  facility_name TEXT,
  digit         TEXT,
  label         TEXT,
  action_type   TEXT,
  target_number TEXT,
  target_key    TEXT,
  audio_url     TEXT,
  sort_order    INTEGER
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    f.id,
    f.name,
    o.digit,
    o.label,
    o.action_type,
    o.target_number,
    o.target_key,
    o.audio_url,
    o.sort_order
  FROM facilities f
  LEFT JOIN facility_ivr_options o
    ON o.facility_id = f.id AND o.is_active = TRUE
  WHERE f.telnyx_number = p_telnyx_number
    AND f.is_active = TRUE
  ORDER BY o.sort_order;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- HELPER FUNCTION: create_facility_with_defaults(...)
-- Creates a facility with 3 default options seeded
-- ============================================================
CREATE OR REPLACE FUNCTION create_facility_with_defaults(
  p_name              TEXT,
  p_telnyx_number     TEXT,
  p_placement_number  TEXT,
  p_home_number       TEXT,
  p_admin_number      TEXT
) RETURNS UUID AS $$
DECLARE
  v_facility_id UUID;
BEGIN
  INSERT INTO facilities (name, telnyx_number, placement_number, home_number, admin_number)
  VALUES (p_name, p_telnyx_number, p_placement_number, p_home_number, p_admin_number)
  RETURNING id INTO v_facility_id;

  INSERT INTO facility_ivr_options (facility_id, digit, label, action_type, target_number, sort_order)
  VALUES
    (v_facility_id, '1', 'Placement Department', 'transfer', p_placement_number, 1),
    (v_facility_id, '2', 'Care Home',            'transfer', p_home_number,      2),
    (v_facility_id, '3', 'Admin',                'transfer', p_admin_number,     3);

  RETURN v_facility_id;
END;
$$ LANGUAGE plpgsql;
```

---

## Step 2: Add a Facility

In Supabase SQL Editor:

```sql
SELECT create_facility_with_defaults(
  'My Care Home',         -- Name
  '+19165551234',         -- Your Telnyx inbound number (E.164)
  '+19165551111',         -- Placement dept number
  '+19165551112',         -- Care home number
  '+19165551113'          -- Admin number
);
```

Verify it worked:

```sql
SELECT * FROM get_facility_ivr_menu('+19165551234');
```

---

## Step 3: Set Required Secrets

In **Base44 → Settings → Environment Variables**, set:

| Secret Name | Value |
|-------------|-------|
| `TELNYX_API_KEY` | Your Telnyx API key (from Telnyx portal → API Keys) |
| `SUPABASE_URL` | Your Supabase project URL |
| `SUPABASE_KEY` | Your Supabase service role key (or anon key with RLS off) |

---

## Step 4: Deploy the Webhook Backend Function

Create a file at `functions/telnyxAudioIvrWebhook.js` with the following code:

```javascript
import { createClient } from 'npm:@supabase/supabase-js@2.100.1';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const supabaseKey = Deno.env.get('SUPABASE_KEY');
const telnyxApiKey = Deno.env.get('TELNYX_API_KEY');
const supabase = createClient(supabaseUrl, supabaseKey);

async function callTelnyxAPI(method, path, body = null) {
  const options = {
    method,
    headers: {
      Authorization: `Bearer ${telnyxApiKey}`,
      'Content-Type': 'application/json',
    },
  };
  if (body) options.body = JSON.stringify(body);
  const response = await fetch(`https://api.telnyx.com/v2${path}`, options);
  const data = await response.json();
  if (!response.ok) throw new Error(`Telnyx API error: ${data?.errors?.[0]?.detail || response.statusText}`);
  return data;
}

async function getFacilityAndMenu(telnyxNumber) {
  const { data, error } = await supabase.rpc('get_facility_ivr_menu', {
    p_telnyx_number: telnyxNumber,
  });
  if (error || !data || data.length === 0) throw new Error(`Facility not found for ${telnyxNumber}`);

  const facilityId = data[0].facility_id;
  const { data: facility, error: facilityError } = await supabase
    .from('facilities')
    .select('*')
    .eq('id', facilityId)
    .single();
  if (facilityError) throw new Error(`Failed to fetch facility: ${facilityError.message}`);

  return {
    facilityId,
    facilityName: data[0].facility_name,
    welcomeAudioUrl: facility.welcome_audio_url,
    invalidOptionAudioUrl: facility.invalid_option_audio_url,
    telnyxNumber: facility.telnyx_number,
    options: data.filter(row => row.digit !== null).map(row => ({
      digit: row.digit,
      label: row.label,
      actionType: row.action_type,
      targetNumber: row.target_number,
      audioUrl: row.audio_url,
    })),
  };
}

Deno.serve(async (req) => {
  let event = {};
  try { event = await req.json(); } catch (_) { return Response.json({ status: 'ok' }); }

  console.log('EVENT:', JSON.stringify(event));
  const respond = new Response(JSON.stringify({ status: 'ok' }), { status: 200 });

  try {
    const eventType = event?.data?.event_type;
    const payload   = event?.data?.payload;
    const callId    = payload?.call_control_id;
    const incomingNumber = payload?.from?.phone_number;

    if (!callId) return respond;

    // ─── CALL INITIATED ────────────────────────────────────────
    if (eventType === 'call.initiated') {
      await callTelnyxAPI('POST', `/calls/${callId}/actions/answer`, {});

      let facilityData;
      try {
        facilityData = await getFacilityAndMenu(incomingNumber);
      } catch (err) {
        console.error('Facility lookup failed:', err.message);
        await callTelnyxAPI('POST', `/calls/${callId}/actions/hangup`, {});
        return respond;
      }

      // 1s delay after answer
      await new Promise(r => setTimeout(r, 1000));

      // Play welcome audio
      if (facilityData.welcomeAudioUrl) {
        await callTelnyxAPI('POST', `/calls/${callId}/actions/playback_start`, {
          audio_url: facilityData.welcomeAudioUrl,
        });
        // Wait for welcome to finish (~3-4 seconds + 500ms buffer)
        await new Promise(r => setTimeout(r, 4000));
      }

      // Play per-option audio files sequentially (if configured)
      for (const option of facilityData.options) {
        if (option.audioUrl) {
          await callTelnyxAPI('POST', `/calls/${callId}/actions/playback_start`, {
            audio_url: option.audioUrl,
          });
          await new Promise(r => setTimeout(r, 2000));
        }
      }

      // Start DTMF gather
      await callTelnyxAPI('POST', `/calls/${callId}/actions/gather_start`, {
        minimum_digits: 1,
        maximum_digits: 1,
        timeout_millis: 5000,
        valid_digits: facilityData.options.map(o => o.digit).join(','),
      });
    }

    // ─── DTMF RECEIVED ─────────────────────────────────────────
    if (eventType === 'call.gather.finish') {
      const dtmfDigits = payload?.digits;
      if (!dtmfDigits) return respond;

      let facilityData;
      try {
        facilityData = await getFacilityAndMenu(incomingNumber);
      } catch (err) {
        await callTelnyxAPI('POST', `/calls/${callId}/actions/hangup`, {});
        return respond;
      }

      const matchedOption = facilityData.options.find(o => o.digit === dtmfDigits);

      if (!matchedOption) {
        // Invalid digit — play fallback + restart menu
        if (facilityData.invalidOptionAudioUrl) {
          await callTelnyxAPI('POST', `/calls/${callId}/actions/playback_start`, {
            audio_url: facilityData.invalidOptionAudioUrl,
          });
          await new Promise(r => setTimeout(r, 2000));
        }
        await callTelnyxAPI('POST', `/calls/${callId}/actions/gather_start`, {
          minimum_digits: 1,
          maximum_digits: 1,
          timeout_millis: 5000,
          valid_digits: facilityData.options.map(o => o.digit).join(','),
        });
        return respond;
      }

      // Valid digit — dial target
      if (matchedOption.actionType === 'transfer' || matchedOption.actionType === 'dial') {
        await callTelnyxAPI('POST', `/calls/${callId}/actions/dial`, {
          to:   { phone_number: matchedOption.targetNumber },
          from: { phone_number: facilityData.telnyxNumber },
        });
      } else {
        await callTelnyxAPI('POST', `/calls/${callId}/actions/hangup`, {});
      }
    }
  } catch (err) {
    console.error('WEBHOOK ERROR:', err);
  }

  return respond;
});
```

---

## Step 5: Get the Webhook URL

After deploying the function in Base44:

1. Go to **Dashboard → Code → Functions → telnyxAudioIvrWebhook**
2. Copy the function endpoint URL — it looks like:
   ```
   https://base44.app/api/functions/telnyxAudioIvrWebhook
   ```

---

## Step 6: Configure Telnyx

### 6a. Enable Outbound Calling (CRITICAL — this was the fix that made it work)

1. Go to **Telnyx Portal → Voice → Call Control**
2. Find your **Call Control Application** (or create one)
3. Under **Outbound Settings**, enable **Outbound Voice Calling**
4. Assign your inbound number to this application

> ⚠️ Without outbound calling enabled, the `dial` action will silently fail and calls will drop after DTMF.

### 6b. Set the Webhook URL

1. Go to **Telnyx Portal → Voice → Call Control → Your Application**
2. Set **Webhook URL** to the URL from Step 5
3. Set **Webhook API Version** to `2`
4. Subscribe to these events:
   - `call.initiated`
   - `call.gather.finish`
5. Save

### 6c. Assign Number to Application

1. Go to **Numbers → My Numbers**
2. Click on your inbound number
3. Set **Connection** to your Call Control Application
4. Save

---

## Step 7: Upload Audio Files

All audio must be:
- **Public HTTPS URLs** (no auth required)
- **MP3 or WAV**, mono, 16kHz recommended
- Accessible without CORS issues

### Recommended Audio Files to Create

| File | Content | Duration |
|------|---------|----------|
| `welcome.mp3` | "Thank you for calling [Facility Name]." | 2-4 seconds |
| `invalid.mp3` | "Invalid option. Please try again." | 1-2 seconds |
| `option-1.mp3` | "Press 1 for Placement Department." | 1-2 seconds |
| `option-2.mp3` | "Press 2 for Care Home." | 1-2 seconds |
| `option-3.mp3` | "Press 3 for Admin." | 1-2 seconds |

### Free Audio Hosting Options

- **Supabase Storage** (public bucket) — already in your stack
- **AWS S3** with public bucket policy
- **Bunny CDN** — cheap and fast
- **Cloudflare R2** — S3-compatible

### Store Audio URLs in Supabase

```sql
UPDATE facilities
SET
  welcome_audio_url        = 'https://your-cdn.com/audio/welcome.mp3',
  invalid_option_audio_url = 'https://your-cdn.com/audio/invalid.mp3'
WHERE telnyx_number = '+19165551234';

UPDATE facility_ivr_options
SET audio_url = 'https://your-cdn.com/audio/option-1.mp3'
WHERE facility_id = '<facility-uuid>'
  AND digit = '1';
```

Or use the admin panel in the app: **IVR System → Select Facility → Edit Audio URLs**.

---

## Step 8: Verify the Full Setup

### Quick checklist

- [ ] Supabase tables created (`facilities`, `facility_ivr_options`)
- [ ] At least one facility row exists with correct `telnyx_number`
- [ ] IVR options have `target_number` in E.164 format
- [ ] Secrets set: `TELNYX_API_KEY`, `SUPABASE_URL`, `SUPABASE_KEY`
- [ ] Backend function deployed (`telnyxAudioIvrWebhook`)
- [ ] Webhook URL set in Telnyx Call Control Application
- [ ] **Outbound calling enabled** on the Telnyx application ← most common fix
- [ ] Inbound number assigned to the Call Control Application
- [ ] Audio URLs set and accessible (test by opening in browser)

### Test Call Sequence

1. Call the Telnyx inbound number from any phone
2. Welcome audio should play within 1-2 seconds of answer
3. Press `1` → should transfer to placement number
4. Press `9` (invalid) → invalid audio plays → menu restarts
5. Check function logs in Base44 for debug output

---

## Timing Reference

Adjust these delays in the webhook function if audio feels off:

| Transition | Default Delay | When to Increase |
|------------|--------------|-----------------|
| Answer → Welcome audio | 1000ms | If call drops before audio |
| Welcome → Menu/Gather | 4000ms | If welcome audio is longer than 3s |
| Per-option audio → next | 2000ms | If option audio is longer than 1.5s |
| Invalid audio → gather restart | 2000ms | If invalid audio is longer than 1.5s |

**Rule of thumb:** `delay = (audio_length_seconds × 1000) + 500ms`

---

## Common Errors & Fixes

| Symptom | Cause | Fix |
|---------|-------|-----|
| Call hangs up after DTMF | Outbound calling not enabled | Enable outbound in Telnyx Call Control App |
| No audio plays | Invalid or private audio URL | Check URL is public HTTPS, open it in a browser |
| Menu starts before welcome ends | Delay too short | Increase `setTimeout` after welcome playback |
| DTMF times out | `gather_start` not called / called too early | Ensure gather starts only after all audio plays |
| `Facility not found` error | Telnyx number not in `facilities` table | Verify E.164 format matches exactly |
| `Telnyx API error: 401` | Wrong or missing API key | Check `TELNYX_API_KEY` secret |
| Transfer connects to wrong number | Wrong `target_number` in DB | Verify E.164 format: `+1XXXXXXXXXX` |

---

## Data Format Rules

- **All phone numbers must be E.164:** `+19165551234` (never `916-555-1234`)
- **Digits:** `0-9` only (single characters)
- **Action types:** `transfer` or `hangup`
- **Audio:** HTTPS only, MP3 or WAV, under 25MB

---

**Last Updated:** 2026-04-04  
**Status:** Production-Verified