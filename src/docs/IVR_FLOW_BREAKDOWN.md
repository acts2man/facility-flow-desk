# IVR Call Flow Breakdown

## Overview

When someone calls a facility's Telnyx number, the system automatically routes the call based on configuration stored in Base44 entities. No Supabase is involved in call logic — it is only used to host audio `.mp3` files.

---

## Step-by-Step Call Flow

### 1. Incoming Call → Telnyx Webhook
When someone calls a facility's Telnyx number, Telnyx sends a `call.initiated` event to the `telnyxIvrHandler` backend function. The webhook URL is configured in the Telnyx dashboard under Call Control.

### 2. Facility Lookup
The handler queries the **`Facility`** entity by matching `telnyx_number` to the dialed number. If no match is found, the call is rejected.

### 3. Answer + Welcome Message
The function answers the call via the Telnyx API, then plays the facility's `welcome_audio_url` (a Supabase-hosted MP3). After the audio plays, it begins collecting a DTMF digit from the caller.

### 4. Digit Pressed → `FacilityIvrOption` Lookup
When Telnyx sends a `dtmf.received` event, the handler queries **`FacilityIvrOption`** records for that facility filtered by the pressed digit. Each option defines:

| Field | Description |
|---|---|
| `digit` | Which key was pressed (0–9, *, #) |
| `action_type` | `dial`, `hangup`, or `submenu` |
| `target_phone_number` | Where to route the call if action is `dial` |
| `audio_url` | Optional audio to play before the action |

### 5. Routing Actions

| Action | Behavior |
|---|---|
| `dial` | Transfers the call to `target_phone_number` |
| `hangup` | Ends the call |
| `submenu` | Plays the option's audio and re-collects a digit |

If an unrecognized digit is pressed, the facility's `invalid_option_audio_url` is played and digit collection restarts.

---

## Architecture Map

| Concern | Location |
|---|---|
| Webhook handler | `functions/telnyxIvrHandler` |
| Facility config (number, audio URLs) | `Facility` entity |
| Menu options (digits, routing) | `FacilityIvrOption` entity |
| Admin UI to set audio URLs | `/telnyx-audio-ivr` page |
| Admin UI to manage full IVR | `/ivr-system` page |
| Audio file hosting | Supabase Storage (external) |
| Default menu option seeder | `functions/createIvrMenuOptions` |

---

## Data Flow Diagram

```
Caller dials Telnyx number
        │
        ▼
Telnyx → POST /telnyxIvrHandler (call.initiated)
        │
        ▼
Lookup Facility by telnyx_number
        │
        ▼
Answer call → Play welcome_audio_url
        │
        ▼
Collect DTMF digit
        │
        ▼
Telnyx → POST /telnyxIvrHandler (dtmf.received)
        │
        ▼
Lookup FacilityIvrOption by facility_id + digit
        │
   ┌────┴────┬──────────┐
   ▼         ▼          ▼
 dial      hangup    submenu
   │                    │
   ▼                    ▼
Transfer            Play audio +
call to             re-collect digit
target_phone
```

---

## Key Design Decisions

- **Base44-only for logic**: All routing config lives in Base44 entities (`Facility`, `FacilityIvrOption`). No Supabase tables are used for call routing.
- **Supabase = audio CDN only**: Supabase Storage is used exclusively to host `.mp3` audio files at public URLs. These URLs are stored on the Base44 entities.
- **No integration credits consumed**: Using Base44 entities for IVR routing does not consume integration credits.
- **Admin-managed**: Audio URLs and menu options are managed via the `/telnyx-audio-ivr` and `/ivr-system` pages in the app.

---

*Last updated: April 2026*