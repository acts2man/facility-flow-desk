# Telnyx IVR System Setup Guide

## Overview
Multi-facility Telnyx IVR system with data-driven routing powered by Supabase.

---

## Step 1: Deploy the Database Schema

1. Open **Supabase Dashboard** → **SQL Editor**
2. Open `database/supabase-schema.sql` in this project
3. Copy the entire SQL script
4. Paste into Supabase SQL Editor
5. Click **Run**

### What Gets Created

#### Tables
| Table | Purpose |
|-------|---------|
| `facilities` | Master registry of care facilities with Telnyx numbers |
| `facility_ivr_options` | Data-driven IVR menu options per facility |

#### Columns: `facilities`
| Column | Type | Notes |
|--------|------|-------|
| `id` | UUID | Primary key, auto-generated |
| `name` | TEXT | Facility name |
| `telnyx_number` | TEXT | Public-facing Telnyx number (unique, E.164 format) |
| `placement_number` | TEXT | Transfer destination for placement dept |
| `home_number` | TEXT | Transfer destination for care home |
| `admin_number` | TEXT | Transfer destination for admin |
| `is_active` | BOOLEAN | Soft-delete flag |
| `created_at` | TIMESTAMP | Auto-set |
| `updated_at` | TIMESTAMP | Auto-updated on row changes |

#### Columns: `facility_ivr_options`
| Column | Type | Notes |
|--------|------|-------|
| `id` | UUID | Primary key, auto-generated |
| `facility_id` | UUID | Foreign key to `facilities(id)` |
| `digit` | TEXT | Menu digit (1-9, 0, *, #) |
| `label` | TEXT | Display label (e.g., "Placement Department") |
| `action_type` | TEXT | Action type: "transfer", "voicemail", "hangup", etc. |
| `target_number` | TEXT | Phone number to transfer to (E.164 format) |
| `target_key` | TEXT | Alternative routing key for future use |
| `sort_order` | INTEGER | Display order in menu (1-based) |
| `is_active` | BOOLEAN | Soft-delete flag |
| `created_at` | TIMESTAMP | Auto-set |
| `updated_at` | TIMESTAMP | Auto-updated on row changes |

#### Indexes
| Index | Purpose |
|-------|---------|
| `idx_facilities_telnyx_number` | Fast lookup by incoming Telnyx number |
| `idx_facilities_is_active` | Filter active facilities |
| `idx_facility_ivr_options_facility_id` | Join options to facilities |
| `idx_facility_ivr_options_is_active` | Filter active options |
| `idx_facility_ivr_options_unique_digit` | Unique constraint: no duplicate active digits per facility |

#### Triggers & Functions
| Name | Purpose |
|------|---------|
| `trigger_facilities_updated_at` | Auto-update `updated_at` on facility changes |
| `trigger_facility_ivr_options_updated_at` | Auto-update `updated_at` on IVR option changes |
| `get_facility_ivr_menu(p_telnyx_number)` | SQL function to fetch facility + active IVR menu |
| `create_facility_with_defaults(...)` | SQL function to create facility + seed default options |

---

## Step 2: Create a Test Facility

In Supabase SQL Editor, run:

```sql
SELECT create_facility_with_defaults(
  'Test Care Home',
  '+19165551234',           -- Telnyx number
  '+19165551111',           -- Placement dept
  '+19165551112',           -- Care home
  '+19165551113'            -- Admin
);
```

This creates:
- 1 facility record
- 3 default IVR options (digits 1, 2, 3)

---

## Step 3: Query the IVR Menu

To test lookups by incoming number:

```sql
SELECT * FROM get_facility_ivr_menu('+19165551234');
```

Returns:
```
facility_id      | facility_name    | digit | label               | action_type | target_number  | sort_order
─────────────────┼──────────────────┼───────┼─────────────────────┼─────────────┼────────────────┼───────────
abc-123...       | Test Care Home   | 1     | Placement Dept      | transfer    | +19165551111   | 1
abc-123...       | Test Care Home   | 2     | Care Home           | transfer    | +19165551112   | 2
abc-123...       | Test Care Home   | 3     | Admin               | transfer    | +19165551113   | 3
```

---

## Step 4: Backend Functions (Already Deployed)

All backend functions are auto-deployed to handle CRUD + queries.

### CRUD Endpoints

| Function | Method | Purpose |
|----------|--------|---------|
| `getFacilityIvrMenuFunction` | POST | Fetch facility + active IVR menu by Telnyx number |
| `createFacilityWithDefaultsFunction` | POST | Create facility with default IVR options |
| `getFacilitiesFunction` | POST | List all facilities (optionally filtered by active) |
| `getFacilityFunction` | POST | Get a single facility by ID |
| `updateFacilityFunction` | POST | Update facility fields |
| `deleteFacilityFunction` | POST | Delete a facility (cascades to IVR options) |
| `getFacilityIvrOptionsFunction` | POST | Get all IVR options for a facility |
| `createIvrOptionFunction` | POST | Create a new IVR option |
| `updateIvrOptionFunction` | POST | Update an IVR option |
| `deleteIvrOptionFunction` | POST | Delete an IVR option |

### Frontend Helper Library

Use `lib/telnyxIvrService.js` to call these functions:

```javascript
import { getFacilityIvrMenu, createFacilityWithDefaults, getFacilities } from '@/lib/telnyxIvrService';

// Look up facility by Telnyx number
const { facilityId, facilityName, options } = await getFacilityIvrMenu('+19165551234');

// Create facility with defaults
const { facilityId } = await createFacilityWithDefaults({
  name: 'New Home',
  telnyxNumber: '+19165555555',
  placementNumber: '+19165555111',
  homeNumber: '+19165555112',
  adminNumber: '+19165555113'
});

// Get all facilities
const { facilities } = await getFacilities(true);  // isActive = true
```

---

## Step 5: Update Telnyx Webhook Handler

Your webhook (`functions/telnyxVoiceWebhook.js`) can now fetch facility data:

```javascript
// Example: Use facility IVR data to handle incoming call
import { getFacilityIvrMenu } from '@/lib/telnyxIvrService';

const { facilityId, options } = await getFacilityIvrMenu(incomingNumber);

// options = [
//   { digit: '1', label: 'Placement Dept', target: '+19165551111', ... },
//   { digit: '2', label: 'Care Home', target: '+19165551112', ... },
//   ...
// ]

// Play menu and route based on DTMF response
```

---

## Step 6: Use the Admin UI (Next Phase)

You can build a React admin page to:
- View all facilities
- Create new facilities (with auto-seeded IVR options)
- Edit facility details
- Add/edit/delete custom IVR options
- Test IVR menus

Example component structure:
```
pages/TelnyxIvrAdmin
├── components/FacilityList
├── components/FacilityForm
├── components/IvrMenuEditor
└── components/IvrOptionForm
```

---

## Data Format & Validation

### Phone Numbers
All phone numbers must be in **E.164 format**:
- ✅ `+19165551234` (correct)
- ❌ `916-555-1234` (invalid)
- ❌ `(916) 555-1234` (invalid)
- ❌ `9165551234` (missing country code)

### IVR Digits
Valid digits: `0-9`, `*`, `#`

### Action Types (Extensible)
- `transfer` - Forward to phone number
- `voicemail` - Send to voicemail box
- `hangup` - End call
- `repeat` - Replay menu
- `custom` - Custom handler (for future use)

---

## Example SQL Queries

### View all facilities
```sql
SELECT id, name, telnyx_number, is_active, created_at FROM facilities;
```

### View all IVR options for a facility
```sql
SELECT * FROM facility_ivr_options 
WHERE facility_id = 'abc-123...' 
ORDER BY sort_order;
```

### Find facility by Telnyx number
```sql
SELECT * FROM facilities WHERE telnyx_number = '+19165551234';
```

### Deactivate a facility
```sql
UPDATE facilities SET is_active = FALSE WHERE id = 'abc-123...';
```

### Add a custom IVR option
```sql
INSERT INTO facility_ivr_options 
(facility_id, digit, label, action_type, target_number, sort_order)
VALUES ('abc-123...', '4', 'Billing', 'transfer', '+19165551114', 4);
```

---

## Future Enhancements

### 1. Multi-LLC Support
Add `llc_id` column to `facilities` for parent company routing.

### 2. Complex Menu Hierarchies
Add `menu_level` column to enable nested menus:
- Level 0: Main menu (digits 1-3)
- Level 1: Sub-menus (per department)

### 3. After-Hours Routing
Add `after_hours_routing` column to `facilities`:
```sql
ALTER TABLE facilities ADD COLUMN after_hours_routing JSONB;
-- { "start_hour": 18, "end_hour": 8, "fallback_number": "..." }
```

### 4. Voicemail Destinations
Expand `facility_ivr_options.action_type`:
```sql
-- Add voicemail_box_id for routing to department voicemail
ALTER TABLE facility_ivr_options ADD COLUMN voicemail_box_id TEXT;
```

### 5. Call Recording & Logs
Create a `call_logs` table to track all inbound calls:
```sql
CREATE TABLE call_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id UUID REFERENCES facilities(id),
  telnyx_call_id TEXT,
  incoming_number TEXT,
  digits_pressed TEXT,
  routed_to TEXT,
  duration_seconds INTEGER,
  created_at TIMESTAMP DEFAULT now()
);
```

### 6. Multi-Phone Numbers Per Facility
Normalize to one-to-many relationship:
```sql
CREATE TABLE facility_phone_numbers (
  id UUID PRIMARY KEY,
  facility_id UUID REFERENCES facilities(id),
  phone_number TEXT UNIQUE,
  type ENUM('primary', 'backup', 'secondary'),
  is_active BOOLEAN DEFAULT TRUE
);
```

---

## Troubleshooting

### Facility not found
- Check Telnyx number format (must be E.164: `+1...`)
- Ensure `is_active = TRUE` on the facility record
- Verify the number in your Telnyx webhook matches exactly

### IVR options not returning
- Check `is_active = TRUE` on option records
- Verify `sort_order` is properly set (not NULL)
- Ensure no duplicate active digits per facility (unique constraint)

### Phone number transfer fails
- Verify all target numbers are in E.164 format
- Check that the Telnyx account has outbound calling permissions
- Ensure numbers are valid and not blocked

---

## Quick Reference

| Task | Command |
|------|---------|
| Create facility | `SELECT create_facility_with_defaults(...)` |
| List facilities | `SELECT * FROM facilities WHERE is_active = TRUE` |
| Get IVR menu | `SELECT * FROM get_facility_ivr_menu('+19165551234')` |
| Add IVR option | `INSERT INTO facility_ivr_options (...)` |
| Update facility | `UPDATE facilities SET ... WHERE id = '...'` |
| Delete facility | `DELETE FROM facilities WHERE id = '...'` |
| Deactivate facility | `UPDATE facilities SET is_active = FALSE WHERE id = '...'` |

---

**Schema Version:** 1.0  
**Created:** 2026-04-03  
**Last Updated:** 2026-04-03