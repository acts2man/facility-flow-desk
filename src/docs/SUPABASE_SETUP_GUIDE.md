# Supabase Setup Guide for IVR System

## Required Buckets

The IVR system requires three Supabase Storage buckets. Run the initialization function to create them automatically.

### Buckets to Create:

1. **ivr-audio** (public)
   - Stores: Welcome messages, invalid option responses, menu option audio files
   - Structure: `{facility_id}/{field}-{timestamp}.{ext}`
   - Example: `fac_123/welcome-1234567890.mp3`

2. **facility-documents** (public)
   - Stores: Facility-related files and documents
   - Future use for compliance documents, licensing files

3. **resident-documents** (public)
   - Stores: Resident photos, medical documents, assessments
   - Future use for care documentation

## Database Entities

### Facility
Fields that integrate with Supabase:
- `welcome_audio_url` - URL from ivr-audio bucket
- `invalid_option_audio_url` - URL from ivr-audio bucket
- `is_active` - Toggle to activate/deactivate IVR
- `telnyx_number` - Inbound IVR phone number
- `home_number` - Routing destination (E.164)
- `placement_number` - Routing destination (E.164)

### FacilityIvrOption
Menu options stored in Base44 database:
- `facility_id` - Links to Facility
- `digit` - Key pressed (0-9, *, #)
- `label` - Display name
- `action_type` - dial | hangup | submenu
- `target_phone_number` - E.164 format if dial
- `audio_url` - Optional per-option audio from ivr-audio bucket
- `order` - Display order
- `is_active` - Active toggle

## Setup Checklist

- [ ] Run `initializeSupabaseBuckets` function to create storage buckets
- [ ] Run `testFacilityFlow` to verify Facility entity has all fields
- [ ] Verify FacilityIvrOption entity exists in Base44
- [ ] Test audio upload via IvrAudioConfiguration component
- [ ] Test facility creation via AddFacilityWizard
- [ ] Verify updateFacilityFunction saves to both Base44 and Supabase URLs
- [ ] Test IVR menu option creation and audio assignment
- [ ] Verify all facility fields persist after page refresh

## Troubleshooting

### "Bucket not found" error
- Run `initializeSupabaseBuckets` function first
- Verify SUPABASE_URL and SUPABASE_KEY secrets are set

### Audio URL not saving
- Check that updateFacilityFunction is called with correct field names
- Verify Supabase bucket is public
- Check browser console for network errors

### FacilityIvrOption entity missing
- Verify FacilityIvrOption.json exists in entities folder
- Check that entity schema was created in Base44