# IVR System Complete Schematic & Call Flow

**Purpose:** Comprehensive technical reference for understanding the entire Telnyx IVR system architecture, call flow, data structures, and integration points.

---

## Table of Contents
1. [System Architecture Overview](#system-architecture-overview)
2. [Call Flow Sequence](#call-flow-sequence)
3. [Data Structures](#data-structures)
4. [Webhook Events & Handling](#webhook-events--handling)
5. [Telnyx API Integration](#telnyx-api-integration)
6. [Audio Playback Logic](#audio-playback-logic)
7. [Transfer Audio Gap Issue](#transfer-audio-gap-issue)
8. [Code Entry Points](#code-entry-points)

---

## System Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────┐
│                         EXTERNAL: TELNYX                             │
│  - Manages actual phone calls                                        │
│  - Sends webhook events to our system                                │
│  - Executes call actions (answer, playback, gather, transfer, etc)  │
└──────────────────┬──────────────────────────────────────────────────┘
                   │
         Webhooks ↓ (HTTP POST)
                   │
┌──────────────────┴──────────────────────────────────────────────────┐
│                    BASE44 BACKEND: telnyxVoiceWebhook                │
│  - Webhook receiver (functions/telnyxVoiceWebhook)                   │
│  - Parses incoming Telnyx events                                     │
│  - Routes to appropriate handler                                     │
│  - Maintains call state via client_state (Base64 encoded)            │
│  - Calls Telnyx API to control call                                  │
└──────────────────┬──────────────────────────────────────────────────┘
                   │
        Read/Write ↓
                   │
┌──────────────────┴──────────────────────────────────────────────────┐
│                    BASE44 DATABASE                                    │
│  ┌────────────────┐  ┌─────────────────┐  ┌──────────────────────┐  │
│  │   Facility     │  │ FacilityIvrOpt  │  │ CallActivityLog      │  │
│  │                │  │ (custom options)│  │                      │  │
│  │ - telnyx_#     │  │                 │  │ (for monitoring)     │  │
│  │ - welcome_url  │  │ - digit         │  │                      │  │
│  │ - home_#       │  │ - target_#      │  │                      │  │
│  │ - home_digit   │  │ - audio_url     │  │                      │  │
│  │ - placement_#  │  │                 │  │                      │  │
│  │ - placement_di │  │                 │  │                      │  │
│  │ - admin_#      │  │                 │  │                      │  │
│  │ - admin_digit  │  │                 │  │                      │  │
│  │ - pre_action_u │  │                 │  │                      │  │
│  │ - pre_action_f │  │                 │  │                      │  │
│  │ - invalid_op_u │  │                 │  │                      │  │
│  └────────────────┘  └─────────────────┘  └──────────────────────┘  │
└──────────────────────────────────────────────────────────────────────┘
```

---

## Call Flow Sequence

### **Phase 1: Inbound Call Initiated**

**When:** Caller dials a Telnyx number associated with a facility

```
CALLER → TELNYX → WEBHOOK: call.initiated
         ↓
         Sends POST to: telnyxVoiceWebhook
         ├─ event_type: "call.initiated"
         ├─ call_control_id: "abc123" (unique call ID)
         ├─ to: "+1-XXX-XXX-XXXX" (dialed number = Telnyx facility #)
         ├─ from: "+1-YYY-YYY-YYYY" (caller's number)
         └─ payload.direction: "incoming" (not "outgoing")
```

**Action in Webhook:**
```javascript
// functions/telnyxVoiceWebhook - Line 39-68
if (eventType === "call.initiated") {
  if (payload?.direction === "outgoing") {
    // IGNORE - this is a transfer leg, not a real inbound call
    return;
  }

  // 1. Find Facility by Telnyx number
  const facility = allFacilities.find(f =>
    f.telnyx_number && normalize(f.telnyx_number) === normalizedTo
  );

  if (!facility) {
    // 2. Hangup if no facility configured for this number
    await telnyxAPI(`/calls/${callId}/actions/hangup`);
    return;
  }

  // 3. Answer the call
  await telnyxAPI(`/calls/${callId}/actions/answer`, {
    client_state: btoa(JSON.stringify({ facility_id: facility.id })),
  });
}
```

**Key Detail:** `client_state` is Base64-encoded JSON that persists the facility_id through the entire call chain.

---

### **Phase 2: Call Answered & Welcome Playback**

**When:** Telnyx confirms the call was answered

```
TELNYX → WEBHOOK: call.answered
         ↓
         Sends POST to: telnyxVoiceWebhook
         ├─ event_type: "call.answered"
         ├─ call_control_id: "abc123" (same call)
         ├─ client_state: "eyJmYWNpbGl0eV9pZCI6IjEyMyJ9" (Base64)
         └─ payload: {...}
```

**Action in Webhook:**
```javascript
// functions/telnyxVoiceWebhook - Line 70-94
if (eventType === "call.answered") {
  // 1. Decode facility_id from client_state
  const state = JSON.parse(atob(payload?.client_state || ""));
  const facilityId = state.facility_id;

  // 2. Fetch full facility record
  const facility = await base44.entities.Facility.get(facilityId);

  // 3. Play welcome audio AND gather digit in one action
  await telnyxAPI(`/calls/${callId}/actions/gather_using_audio`, {
    audio_url: facility.welcome_audio_url,
    timeout_secs: 30,
    max_digits: 1,
    valid_digits: "12",
    client_state: btoa(JSON.stringify({ facility_id: facilityId })),
  });
}
```

**Key Detail:** `gather_using_audio` combines audio playback with DTMF digit collection. This is atomic.

---

### **Phase 3: Digit Pressed & Route Determined**

**When:** Caller presses a digit during the welcome audio (or after)

```
CALLER → [presses "1"] → TELNYX → WEBHOOK: call.gather.ended
         ↓
         Sends POST to: telnyxVoiceWebhook
         ├─ event_type: "call.gather.ended"
         ├─ call_control_id: "abc123" (same call)
         ├─ payload.digits: "1" (the digit pressed)
         ├─ client_state: "eyJmYWNpbGl0eV9pZCI6IjEyMyJ9" (Base64)
         └─ payload: {...}
```

**Action in Webhook:**
```javascript
// functions/telnyxVoiceWebhook - Line 96-152
if (eventType === "call.gather.ended") {
  const digit = payload?.digits;

  // 1. Decode facility_id from client_state
  const state = JSON.parse(atob(payload?.client_state || ""));
  const facilityId = state.facility_id;
  const facility = await base44.entities.Facility.get(facilityId);

  // 2. Determine target route based on digit
  let targetNumber = null;
  if (digit === "1") {
    targetNumber = facility.home_number;
  } else if (digit === "2") {
    targetNumber = facility.placement_number;
  }

  // 3. If no route, replay menu
  if (!targetNumber) {
    await telnyxAPI(`/calls/${callId}/actions/gather_using_audio`, {
      audio_url: facility.invalid_option_audio_url || facility.welcome_audio_url,
      timeout_secs: 30,
      max_digits: 1,
      valid_digits: "12",
      client_state: btoa(JSON.stringify({ facility_id: facilityId })),
    });
    return;
  }

  // 4. Play pre-action audio (if configured)
  if (facility.pre_action_audio_url) {
    await telnyxAPI(`/calls/${callId}/actions/playback_start`, {
      audio_url: facility.pre_action_audio_url,
    });
  }

  // 5. Transfer to target number
  await telnyxAPI(`/calls/${callId}/actions/transfer`, {
    to: targetNumber,
    from: payload.to,
    timeout_secs: 30,
  });
}
```

---

## Data Structures

### **Facility Entity**

```json
{
  "id": "fac-123",
  "name": "Golden Care Home",
  "address": "123 Main St",
  "administrator_name": "John Smith",
  "administrator_contact": "john@example.com",
  "llc_id": "llc-1",
  "is_active": true,

  // Primary Telnyx number (inbound)
  "telnyx_number": "+1-555-123-4567",

  // Menu digits (1, 2, 3 typically)
  "home_digit": "1",
  "placement_digit": "2",
  "admin_digit": "3",

  // Target phone numbers (outbound)
  "home_number": "+1-555-999-0001",
  "placement_number": "+1-555-999-0002",
  "admin_number": "+1-555-999-0003",

  // Audio files (Supabase URLs)
  "welcome_audio_url": "https://storage.supabase.co/...welcome.mp3",
  "invalid_option_audio_url": "https://storage.supabase.co/...invalid.mp3",
  "pre_action_audio_url": "https://storage.supabase.co/...transfer.mp3",

  // When to play pre_action audio
  "pre_action_for": "all" | "home" | "placement" | "admin" | "none",

  "is_active": true
}
```

### **FacilityIvrOption Entity** (Custom Menu Items)

```json
{
  "id": "opt-456",
  "facility_id": "fac-123",
  "digit": "4",
  "label": "Billing Department",
  "target_phone_number": "+1-555-999-0004",
  "audio_url": "https://storage.supabase.co/...billing.mp3",
  "is_active": true
}
```

### **Call Control Flow (State Management)**

```
Call ID: abc123
├─ Direction: incoming
├─ To: +1-555-123-4567 (Telnyx facility number)
├─ From: +1-555-987-6543 (caller)
├─ Event Sequence:
│  ├─ call.initiated
│  │  └─ → Answer call, store facility_id in client_state
│  ├─ call.answered
│  │  └─ → Play welcome audio, gather digit
│  ├─ call.gather.ended
│  │  ├─ → Determine target (home/placement/admin/custom)
│  │  ├─ → Play pre-action audio (optional)
│  │  └─ → Transfer to target number
│  └─ [TRANSFER HAPPENS - NEW OUTGOING LEG]
│     └─ (Ignored - direction="outgoing")
└─ End
```

---

## Webhook Events & Handling

### **Event: call.initiated**

| Field | Value | Purpose |
|-------|-------|---------|
| `event_type` | `"call.initiated"` | New inbound call received |
| `call_control_id` | `"abc123..."` | Unique identifier for this call |
| `to` | `"+1-555-123-4567"` | The Telnyx number being called |
| `from` | `"+1-555-987-6543"` | Caller's phone number |
| `payload.direction` | `"incoming"` or `"outgoing"` | Direction of call (ignore outgoing) |

**Handler Logic:**
1. Check direction (skip if outgoing)
2. Normalize phone number (strip non-digits)
3. Find facility by `telnyx_number`
4. If not found → hangup
5. If found → answer + store facility_id in client_state

---

### **Event: call.answered**

| Field | Value | Purpose |
|-------|-------|---------|
| `event_type` | `"call.answered"` | Call was successfully answered |
| `call_control_id` | `"abc123..."` | Same call ID |
| `client_state` | `"eyJmYWNpbGl0eV9p..."` | Base64 encoded state with facility_id |

**Handler Logic:**
1. Decode facility_id from client_state
2. Fetch facility record from database
3. Call `gather_using_audio` with welcome audio
4. Wait for digit

---

### **Event: call.gather.ended**

| Field | Value | Purpose |
|-------|-------|---------|
| `event_type` | `"call.gather.ended"` | Digit gathering timeout or completed |
| `call_control_id` | `"abc123..."` | Same call ID |
| `payload.digits` | `"1"` or `"2"` etc | The digit(s) caller pressed |
| `client_state` | `"eyJmYWNpbGl0eV9p..."` | Base64 encoded state |

**Handler Logic:**
1. Decode facility_id from client_state
2. Extract digit from payload
3. Match digit to route (home, placement, admin, or custom)
4. If no match → replay menu
5. **If match found:**
   - Play pre_action_audio (optional)
   - Transfer to target number

---

## Telnyx API Integration

All Telnyx API calls are made from the webhook handler using the Telnyx REST API.

### **Base URL**
```
https://api.telnyx.com/v2
```

### **Authentication**
```
Authorization: Bearer ${TELNYX_API_KEY}
Content-Type: application/json
```

### **API Endpoints Used**

#### **1. Answer Call**
```
POST /calls/{call_control_id}/actions/answer
Body: {
  "client_state": "eyJmYWNpbGl0eV9pZCI6IjEyMyJ9"  // Optional
}
```

#### **2. Playback Audio**
```
POST /calls/{call_control_id}/actions/playback_start
Body: {
  "audio_url": "https://storage.supabase.co/.../audio.mp3"
}
```

#### **3. Gather Using Audio (Playback + DTMF Collection)**
```
POST /calls/{call_control_id}/actions/gather_using_audio
Body: {
  "audio_url": "https://storage.supabase.co/.../welcome.mp3",
  "timeout_secs": 30,
  "max_digits": 1,
  "valid_digits": "12",
  "client_state": "eyJmYWNpbGl0eV9pZCI6IjEyMyJ9"
}
```

#### **4. Transfer Call**
```
POST /calls/{call_control_id}/actions/transfer
Body: {
  "to": "+1-555-999-0001",
  "from": "+1-555-123-4567",
  "timeout_secs": 30
}
```

#### **5. Hangup Call**
```
POST /calls/{call_control_id}/actions/hangup
Body: {}
```

---

## Audio Playback Logic

### **Where Audio Gets Played**

1. **Welcome Audio** (Phase 2)
   - Played in `call.answered` event
   - Uses `gather_using_audio` to combine audio + digit collection
   - URL: `facility.welcome_audio_url`
   - From: Facility record

2. **Invalid Option Audio** (Phase 3 - No Match)
   - Played when caller presses invalid digit
   - Uses `gather_using_audio` to replay menu
   - URL: `facility.invalid_option_audio_url || facility.welcome_audio_url`
   - From: Facility record

3. **Pre-Action Audio** (Phase 3 - Before Transfer) ⚠️ **PROBLEM AREA**
   - Intended: Play before transferring to target number
   - Currently: Uses `playback_start` separately from transfer
   - URL: `facility.pre_action_audio_url`
   - Played if: `pre_action_for` matches current route
   - **ISSUE:** Transfer may execute before audio finishes playing

### **Audio Playback Timeline Issue**

```
Current Implementation:
┌─ Telnyx receives command 1: playback_start (pre_action_audio)
│  └─ Queues audio playback (ASYNC, may not complete)
└─ Telnyx receives command 2: transfer (immediately)
   └─ Executes transfer (may interrupt audio)

Result: Caller may hear audio cut off or may not hear it at all
        because transfer starts before playback finishes.
```

---

## Transfer Audio Gap Issue

### **Problem Statement**

When the webhook issues the following commands in sequence:

```javascript
// Command 1: Play audio
await telnyxAPI(`/calls/${callId}/actions/playback_start`, {
  audio_url: facility.pre_action_audio_url,
});

// Command 2: Transfer (issued immediately after)
await telnyxAPI(`/calls/${callId}/actions/transfer`, {
  to: targetNumber,
  from: payload.to,
  timeout_secs: 30,
});
```

**The Issue:**
- Both commands are sent to Telnyx as separate HTTP requests
- `playback_start` is asynchronous—Telnyx queues the audio but doesn't wait for it to finish
- `transfer` is issued immediately, potentially before the audio completes
- The caller may experience:
  - Audio cutting off prematurely
  - Audio not playing at all
  - Transfer happening during the audio message

### **Why It Happens**

Telnyx's `playback_start` does **not** have a completion callback or built-in blocking mechanism. The API accepts the command and returns immediately, without waiting for the audio duration.

### **Potential Solutions to Investigate**

1. **Use a delay between commands**
   - Add `await new Promise(resolve => setTimeout(resolve, audioLengthMs))`
   - Problem: Requires knowing audio duration upfront
   - Problem: Unreliable for network latency

2. **Use `transfer` with `audio_url` parameter** (if Telnyx API supports it)
   - Check if Telnyx transfer action accepts `audio_url` directly
   - Would play audio atomically as part of transfer

3. **Use Gather with Audio, then Transfer**
   - Queue audio playback, wait for gather event, then transfer
   - Problem: Adds complexity, requires another DTMF event

4. **Combine audio + transfer in a single bridge/conference action**
   - Use Telnyx's call bridge or conference features
   - Ensure audio and transfer are atomic operations

5. **Query Telnyx for current call state before transfer**
   - Check if audio is still playing before issuing transfer
   - More complex, adds latency

6. **Use `playback_start` with explicit timeout handling**
   - Issue transfer with delay based on estimated audio length
   - Requires metadata about audio files (duration)

---

## Code Entry Points

### **Primary Webhook Handler**
**File:** `functions/telnyxVoiceWebhook`

- **Entry Point:** `Deno.serve(async (req) => { ... })`
- **Receives:** POST requests from Telnyx
- **Parses:** JSON payload with event data
- **Routes:** Based on `event_type` field
- **Database Access:** Uses `base44.asServiceRole` to read Facility & FacilityIvrOption records
- **Telnyx API:** Uses `telnyxAPI()` helper function to make REST calls

### **Call Flow**
```
/functions/telnyxVoiceWebhook
├─ Receives POST webhook from Telnyx
├─ Parses JSON body
├─ Checks event_type
│
├─ IF event_type === "call.initiated"
│  ├─ Check direction (skip if "outgoing")
│  ├─ Normalize and find facility by telnyx_number
│  ├─ If not found → hangup
│  └─ If found → answer + store facility_id in client_state
│
├─ IF event_type === "call.answered"
│  ├─ Decode facility_id from client_state
│  ├─ Fetch facility record
│  └─ Call gather_using_audio with welcome_audio_url
│
├─ IF event_type === "call.gather.ended"
│  ├─ Decode facility_id from client_state
│  ├─ Extract digit
│  ├─ Match digit to route (home/placement/admin/custom)
│  ├─ If no match → replay menu
│  └─ If match:
│     ├─ Play pre_action_audio (if configured)
│     └─ Transfer to target_number
│
└─ Return 200 OK to Telnyx
```

### **Frontend Service Library**
**File:** `lib/telnyxIvrService.js`

- **Purpose:** Frontend-only utility functions
- **Not used in webhook:** This is for frontend pages to invoke backend functions
- **Functions:**
  - `getFacilityIvrMenu(telnyxNumber)`
  - `createFacilityWithDefaults(facilityData)`
  - `getFacilities(isActive)`
  - `getFacility(facilityId)`
  - `updateFacility(facilityId, updates)`
  - `deleteFacility(facilityId)`
  - `getFacilityIvrOptions(facilityId, isActive)`
  - `createIvrOption(ivrData)`
  - `updateIvrOption(optionId, updates)`
  - `deleteIvrOption(optionId)`

---

## Summary

### **Current Working Flow**
1. ✅ Inbound call arrives at Telnyx number
2. ✅ Webhook handler answers and plays welcome audio
3. ✅ Caller presses digit
4. ✅ Digit is gathered and matched to route
5. ⚠️ Pre-action audio starts playing
6. ⚠️ Transfer is issued (may interrupt audio)

### **Known Issues**
- **Transfer Audio Timing:** Pre-action audio may be cut off or not heard due to `playback_start` not blocking before transfer

### **Key Data Flow**
- **Call ID** persists through entire call chain
- **Facility ID** stored in Base64-encoded `client_state` and passed through each event
- **Digit routing** determined by matching against `home_digit`, `placement_digit`, `admin_digit`, and custom FacilityIvrOption records

### **To Fix Transfer Audio**
The solution likely involves ensuring the audio playback completes before the transfer is initiated. This may require:
- Checking if Telnyx's transfer API accepts audio as a parameter
- Adding explicit timing/delay logic with audio duration tracking
- Using alternative Telnyx call control methods that atomically combine audio playback and transfer

---

## Appendix: Raw Event Examples

### Example: call.initiated Webhook
```json
{
  "data": {
    "event_type": "call.initiated",
    "call_control_id": "v2:dGVsbmR4LWNhbGwtaWQtMTIz",
    "to": "+1-555-123-4567",
    "from": "+1-555-987-6543",
    "payload": {
      "call_control_id": "v2:dGVsbmR4LWNhbGwtaWQtMTIz",
      "direction": "incoming",
      "to": "+1-555-123-4567",
      "from": "+1-555-987-6543",
      "state": "parked"
    }
  }
}
```

### Example: call.answered Webhook
```json
{
  "data": {
    "event_type": "call.answered",
    "call_control_id": "v2:dGVsbmR4LWNhbGwtaWQtMTIz",
    "payload": {
      "call_control_id": "v2:dGVsbmR4LWNhbGwtaWQtMTIz",
      "client_state": "eyJmYWNpbGl0eV9pZCI6ImZhYy0xMjMifQ==",
      "state": "answered"
    }
  }
}
```

### Example: call.gather.ended Webhook
```json
{
  "data": {
    "event_type": "call.gather.ended",
    "call_control_id": "v2:dGVsbmR4LWNhbGwtaWQtMTIz",
    "payload": {
      "call_control_id": "v2:dGVsbmR4LWNhbGwtaWQtMTIz",
      "digits": "1",
      "client_state": "eyJmYWNpbGl0eV9pZCI6ImZhYy0xMjMifQ==",
      "reason": "digit_received"
    }
  }
}
``