# Supabase Storage Policy — Hard Guardrail

**Effective Date:** 2026-04-25  
**Status:** ENFORCED

## Core Rule

**ALL file storage MUST use Supabase Storage. Base44 integrations are PROHIBITED for storage operations.**

---

## Decision

- ✅ **DO THIS:** Upload files via Supabase backend functions (uploadFacilityImage, uploadResidentPhoto, uploadDischargepaperwork, etc.)
- ❌ **NEVER DO THIS:** Use Base44 `base44.integrations.Core.UploadFile()` or any Base44 integration for storage

---

## Why This Matters

| Aspect | Base44 Integration | Supabase (✅ MANDATED) |
|--------|-------------------|------------------------|
| **Credit Cost** | Costs integration credits per upload | Zero integration credits |
| **Direct Control** | Abstracted, limited customization | Full control via SDK & API |
| **Bucket Organization** | Monolithic storage | 11 specialized buckets by data type |
| **Performance** | Slower (API → Base44 → Supabase) | Direct uploads to Supabase |
| **Scalability** | Rate-limited by Base44 | Native Supabase scaling |

---

## Implemented Buckets & Functions

All file types are mapped to Supabase buckets with dedicated backend functions:

| File Type | Bucket | Function | Status |
|-----------|--------|----------|--------|
| Resident Photos | `resident-photos` | `uploadResidentPhotoToSupabase` | ✅ Live |
| Resident Documents | `resident-documents` | `uploadResidentDocument` | ✅ Live |
| Facility Images | `facility-images` | `uploadFacilityImage` | ✅ Live |
| Discharge Paperwork | `discharge-paperwork` | `uploadDischargepaperwork` | ✅ Live |
| Care Home Activity | `care-home-activity` | `uploadCareHomeActivity` | ✅ Live |
| IVR Audio | `ivr-audio` | `uploadIvrAudio` | ✅ Live |
| Call Recordings | `call-recordings` | `uploadCallRecording` | ✅ Live |
| Billing Documents | `billing-documents` | (reserved) | Ready |
| Resident Consent | `resident-consent` | (reserved) | Ready |
| Facility Documents | `facility-documents` | (reserved) | Ready |
| Care Home Files | `care-home-files` | (reserved) | Ready |

---

## When Building a New Feature Involving File Uploads

### ❌ NEVER Ask:
- "Should I use Base44 integrations to upload this?"
- "Would Base44's UploadFile be simpler here?"
- "Can I just use the Base44 integration credits?"

### ✅ ALWAYS Do This:
1. **Identify the file type** (photo, document, audio, etc.)
2. **Check the bucket table above** for the matching bucket
3. **Use or create the corresponding backend function**
4. **Return the Supabase public URL** to store on the entity
5. **Never call Base44 upload integrations**

---

## Example: Uploading a New Type of Document

**Wrong:**
```javascript
const res = await base44.integrations.Core.UploadFile({ file });
// ❌ Costs integration credits, centralized storage, no control
```

**Right:**
```javascript
const res = await base44.functions.invoke('uploadResidentDocument', {
  resident_id: residentId,
  filename: file.name,
  base64Data: reader.result.split(',')[1],
});
const publicUrl = res.data.publicUrl;
// ✅ Zero integration credits, organized bucket, full control
```

---

## Enforcement

This is a **hard architectural decision**. Do not:
- Suggest Base44 integrations as an alternative
- Use Base44 for "quick uploads"
- Propose Base44 for edge cases
- Add new dependencies on Base44 storage

**Supabase is the single source of truth for all file storage.**

---

## Questions or Edge Cases?

If a file upload scenario seems unclear:
1. Check the bucket table above
2. Create a new backend function following the existing pattern
3. Add the bucket to this policy
4. **Never fall back to Base44**

---

## Migration Status

✅ 100% of file upload workflows migrated from Base44 to Supabase  
✅ Zero Base44 integration credits consumed for storage  
✅ All 11 buckets operational and tested  
✅ All core upload functions deployed