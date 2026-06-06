# Supabase Storage Architecture

**Goal:** Zero Base44 integration credits for file storage. All files stored in public Supabase buckets.

---

## Bucket Structure

### **1. Resident & Care Management**

#### `resident-photos`
- **Purpose:** Resident profile images
- **Content:** JPEGs, PNGs of resident photos
- **Path Pattern:** `{resident_id}/profile.{ext}`
- **Access:** Public URLs
- **Used By:**
  - ResidentDetail (Change Photo button)
  - ResidentCard components
  - Care home staff dashboards
- **Current Implementation:** `uploadResidentPhotoToSupabase` function ✓

#### `resident-documents`
- **Purpose:** Medical records, assessments, documentation
- **Content:** PDFs, Word docs, assessments
- **Path Pattern:** `{resident_id}/documents/{document_type}/{filename}`
- **Access:** Public URLs
- **Used By:**
  - ResidentDocumentsTab
  - Compliance tracking
  - Insurance coordination
- **Document Types:** lic_602, form_603, form_604, rate_justification, mc_scorecard, discharge_paperwork, other

#### `resident-consent`
- **Purpose:** Signed agreements, authorizations, consent forms
- **Content:** PDFs of signed consent documents
- **Path Pattern:** `{resident_id}/consent/{consent_type}/{filename}`
- **Access:** Public URLs
- **Used By:**
  - Admission agreements
  - PCP transition authorizations
  - HIPAA acknowledgments
  - Care plan acknowledgments

---

### **2. Facility & Care Home Management**

#### `facility-images`
- **Purpose:** Facility photos, floor plans, building images
- **Content:** JPEGs, PNGs of facility exterior/interior
- **Path Pattern:** `{facility_id}/{type}/{filename}`
- **Access:** Public URLs
- **Used By:**
  - FacilityDetail page
  - Care home directory
  - Marketing/occupancy pages
- **Types:** exterior, floorplan, dining, common_areas, bedrooms

#### `facility-documents`
- **Purpose:** Care home license, compliance certifications, inspections
- **Content:** PDFs of licenses, compliance docs
- **Path Pattern:** `{facility_id}/{document_type}/{filename}`
- **Access:** Public URLs
- **Used By:**
  - FacilityDirectory
  - Compliance audits
  - License tracking
- **Document Types:** license, inspection, compliance, certification

---

### **3. Billing & Financial**

#### `billing-documents`
- **Purpose:** Invoices, statements, receipts, payment proof
- **Content:** PDFs of invoices and financial documents
- **Path Pattern:** `{facility_id}/{resident_id}/{document_type}/{filename}`
- **Access:** Public URLs
- **Used By:**
  - ResidentBillingTab (invoice PDFs)
  - Statement generation
  - Payment proof tracking
- **Document Types:** invoice, statement, receipt, payment_proof

#### `discharge-paperwork`
- **Purpose:** MasterCare move-in notification discharge documents
- **Content:** PDFs of discharge summaries, medical records for transfer
- **Path Pattern:** `{timestamp}-{resident_name}.pdf`
- **Access:** Public URLs (attached to emails)
- **Used By:**
  - ActivationWizard Step 5A (MasterCare Notification)
  - Email attachment for sendMCNotificationEmail
- **Current Implementation:** `uploadDischargepaperwork` function ✓

---

### **4. Care Home Activity & Operations**

#### `care-home-activity`
- **Purpose:** Activity logs, daily photos, care updates
- **Content:** JPEGs, PNGs of facility activities, events
- **Path Pattern:** `{care_home_id}/{activity_type}/{timestamp}-{filename}`
- **Access:** Public URLs
- **Used By:**
  - CareHomeDetail (Photos & Activities tab)
  - Daily operations tracking
  - Staff activity logging
- **Types:** meals, activities, incident, daily_log

#### `care-home-files`
- **Purpose:** General care home document storage (training materials, policies, procedures)
- **Content:** PDFs, Word docs, spreadsheets
- **Path Pattern:** `{care_home_id}/{category}/{filename}`
- **Access:** Public URLs
- **Used By:**
  - CareHomeDetail (Blank Forms tab)
  - Staff training materials
  - Policy references
- **Categories:** forms, training, policies, procedures

---

### **5. Audio & Media**

#### `ivr-audio`
- **Purpose:** Telnyx IVR system audio files (welcome message, menu options, pre-transfer audio)
- **Content:** MP3, WAV audio files
- **Path Pattern:** `{facility_id}/{audio_type}/{filename}`
- **Access:** Public URLs
- **Used By:**
  - TelnyxAudioIvrAdmin (IVR configuration)
  - IvrSystemAdmin (setup)
  - Telnyx webhook processing
- **Types:** welcome, invalid_option, pre_action, menu_option

#### `call-recordings`
- **Purpose:** Call recordings from Telnyx IVR system
- **Content:** MP3, WAV recordings
- **Path Pattern:** `{facility_id}/{call_date}/{call_id}.{ext}`
- **Access:** Public URLs (with potential signed URL fallback)
- **Used By:**
  - CallRecordingsDashboard
  - Call playback/review
  - Compliance recording
- **Storage Duration:** Configurable retention (recommend 90 days)

---

## Upload Functions (Backend)

### Currently Implemented ✓
- `uploadResidentPhotoToSupabase` — Profile images to `resident-photos`
- `uploadDischargepaperwork` — Discharge docs to `discharge-paperwork`

### To Be Created (As Needed)
- `uploadResidentDocument` → `resident-documents`
- `uploadFacilityImage` → `facility-images`
- `uploadBillingDocument` → `billing-documents`
- `uploadActivityPhoto` → `care-home-activity`
- `uploadCareHomeFile` → `care-home-files`
- `uploadIvrAudio` → `ivr-audio`
- `uploadCallRecording` → `call-recordings`

---

## Configuration

### Security & Access
- **All buckets:** Public read access (RLS disabled)
- **Reason:** Files are organizational/operational docs, not user-sensitive
- **Future:** Can add RLS per-bucket if needed for specific document types

### Permissions
- **Upload:** Service role key (backend only) — no frontend direct uploads
- **Download:** Public URLs (anon access)
- **Delete:** Admin/staff only via backend functions

### Backup & Retention
- **Backup:** Supabase auto-backups (included)
- **Retention:** Configure per bucket as needed
  - Resident/Facility docs: Permanent
  - Call recordings: 90 days (configurable)
  - Activity photos: Permanent

---

## Integration with Base44

### Bucket Initialization
Run once via admin panel:
```
POST /functions/initializeSupabaseBuckets
```

This creates all 11 buckets with public access.

### No Integration Credits Used
- ❌ `base44.integrations.Core.UploadFile` — NO LONGER USED
- ✅ Direct Supabase REST API via backend functions
- ✅ Zero cost (Supabase included in plan)

---

## File URL Examples

### Public URLs
```
resident-photos:
  https://YOUR_SUPABASE_URL/storage/v1/object/public/resident-photos/{resident_id}/profile.jpg

discharge-paperwork:
  https://YOUR_SUPABASE_URL/storage/v1/object/public/discharge-paperwork/{timestamp}-{name}.pdf

facility-images:
  https://YOUR_SUPABASE_URL/storage/v1/object/public/facility-images/{facility_id}/exterior/photo.jpg

ivr-audio:
  https://YOUR_SUPABASE_URL/storage/v1/object/public/ivr-audio/{facility_id}/welcome.mp3
```

---

## Migration Status

### Phase 1: Complete ✓
- Resident photos → Supabase
- Discharge paperwork → Supabase

### Phase 2: Ready for Implementation
- All other document uploads
- Activity photo logging
- IVR audio management
- Call recording storage

### Phase 3: Optimization (Future)
- Signed URLs for sensitive docs
- Automatic retention policies
- Analytics integration