/**
 * Supabase Storage Client Utilities
 * Frontend utilities for fetching and managing files from Supabase buckets
 * 
 * Usage:
 * - Fetch files from any bucket
 * - Build URLs for display
 * - Manage file access with error handling
 */

import { supabase } from '@/lib/supabaseClient';

// Backend-function name -> Supabase bucket. Lets existing call sites keep
// passing the old function name while the upload goes straight to Storage.
const FN_BUCKET_MAP = {
  uploadResidentDocument: 'resident-documents',
  // Lead (pre-resident) documents reuse the resident-documents bucket.
  uploadLeadDocument: 'resident-documents',
  uploadDischargepaperwork: 'discharge-paperwork',
  uploadCareHomeActivity: 'care-home-activity',
  uploadFacilityImage: 'facility-images',
  uploadResidentPhotoToSupabase: 'resident-photos',
  // Staff docs are CareHomeFile rows; their bytes live in the care-home-files bucket.
  uploadStaffDocument: 'care-home-files',
  // Task attachments have their OWN private bucket (migration 20261211134800). They used to share the public staff-documents bucket,
  // which an Administrator Overseer is locked out of on purpose. Use uploadTaskAttachment() from taskAttachmentUpload.js.
  uploadTaskAttachment: 'task-attachments',
};

// Bucket definitions matching backend configuration
export const BUCKETS = {
  RESIDENT_PHOTOS: 'resident-photos',
  RESIDENT_DOCUMENTS: 'resident-documents',
  RESIDENT_CONSENT: 'resident-consent',
  FACILITY_IMAGES: 'facility-images',
  FACILITY_DOCUMENTS: 'facility-documents',
  BILLING_DOCUMENTS: 'billing-documents',
  DISCHARGE_PAPERWORK: 'discharge-paperwork',
  CARE_HOME_ACTIVITY: 'care-home-activity',
  CARE_HOME_FILES: 'care-home-files',
  TASK_ATTACHMENTS: 'task-attachments',
  IVR_AUDIO: 'ivr-audio',
  CALL_RECORDINGS: 'call-recordings',
  COMMUNICATION_ATTACHMENTS: 'communication-attachments',
};

/**
 * Generate public Supabase URL for a file.
 * Derives the URL from the live client (the same project the app actually
 * connects to) rather than a VITE_SUPABASE_URL env var that isn't set in this
 * app — the old env-var path returned '' and silently dropped file links.
 * @param {string} bucket - Bucket name (use BUCKETS constants)
 * @param {string} filePath - Full file path within bucket
 * @returns {string} Public URL
 */
export function getPublicFileUrl(bucket, filePath) {
  return supabase.storage.from(bucket).getPublicUrl(filePath).data.publicUrl;
}

/**
 * Fetch resident profile photo
 * @param {string} residentId - Resident ID
 * @returns {Promise<string|null>} Photo URL or null
 */
export async function getResidentPhoto(residentId) {
  try {
    const path = `${residentId}/profile.jpg`;
    const url = getPublicFileUrl(BUCKETS.RESIDENT_PHOTOS, path);
    
    // Validate URL exists by checking response
    const res = await fetch(url, { method: 'HEAD' });
    return res.ok ? url : null;
  } catch (err) {
    console.warn(`[supabaseStorageClient] Failed to fetch resident photo: ${err.message}`);
    return null;
  }
}

/**
 * Fetch resident documents for a specific type
 * @param {string} residentId - Resident ID
 * @param {string} documentType - Document type filter (optional)
 * @returns {Promise<Array>} Array of document URLs
 */
export async function getResidentDocuments(residentId, documentType = null) {
  try {
    // This would require Supabase list API or database query
    // For now, return docs from ResidentDocument entity via Base44
    return [];
  } catch (err) {
    console.warn(`[supabaseStorageClient] Failed to fetch resident documents: ${err.message}`);
    return [];
  }
}

/**
 * Fetch facility images
 * @param {string} facilityId - Facility ID
 * @param {string} imageType - Image type filter (optional)
 * @returns {Promise<Array>} Array of image URLs
 */
export async function getFacilityImages(facilityId, imageType = null) {
  try {
    // Would need Supabase list API or database mapping
    return [];
  } catch (err) {
    console.warn(`[supabaseStorageClient] Failed to fetch facility images: ${err.message}`);
    return [];
  }
}

/**
 * Fetch care home activity photos
 * @param {string} careHomeId - Care home ID
 * @param {string} activityType - Activity type filter (optional)
 * @returns {Promise<Array>} Array of activity photo URLs
 */
export async function getCareHomeActivityPhotos(careHomeId, activityType = null) {
  try {
    // Would need Supabase list API or database mapping
    return [];
  } catch (err) {
    console.warn(`[supabaseStorageClient] Failed to fetch care home activities: ${err.message}`);
    return [];
  }
}

/**
 * Get IVR audio file URL for a facility
 * @param {string} facilityId - Facility ID
 * @param {string} audioType - Audio type (welcome, invalid_option, pre_action, etc.)
 * @returns {string} Audio file URL
 */
export function getIvrAudioUrl(facilityId, audioType) {
  const filename = getAudioFilename(audioType);
  const filePath = `${facilityId}/${audioType}/${filename}`;
  return getPublicFileUrl(BUCKETS.IVR_AUDIO, filePath);
}

/**
 * Helper: Get expected audio filename by type
 * @param {string} audioType - Audio type
 * @returns {string} Expected filename
 */
function getAudioFilename(audioType) {
  const mapping = {
    welcome: 'welcome.mp3',
    invalid_option: 'invalid_option.mp3',
    pre_action: 'pre_action.mp3',
  };
  return mapping[audioType] || `${audioType}.mp3`;
}

/**
 * Download and save file locally
 * @param {string} url - File URL
 * @param {string} filename - Desired filename
 */
export async function downloadFile(url, filename) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    
    const blob = await response.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  } catch (err) {
    console.error(`[supabaseStorageClient] Download failed: ${err.message}`);
  }
}

/**
 * Validate file URL exists (HEAD request)
 * @param {string} url - File URL
 * @returns {Promise<boolean>} True if file exists and is accessible
 */
export async function validateFileUrl(url) {
  try {
    const res = await fetch(url, { method: 'HEAD' });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Upload wrapper for use in frontend components
 * Calls backend function to upload to Supabase
 * 
 * Uploads the raw File directly to Supabase Storage (the old base64 ->
 * base44.functions.invoke path is dead off-platform). `functionName` now only
 * selects the bucket via FN_BUCKET_MAP. Returns a SUPERSET shape so every
 * existing caller works regardless of which field it reads.
 *
 * @param {File} file - File to upload
 * @param {string} functionName - legacy backend-function name; maps to a bucket
 * @param {object} additionalParams - { resident_id? , care_home_id? , staffId? , primary_entity_id? } scope the path
 * @returns {Promise<{success: boolean, publicUrl?: string, file_url?: string, url?: string, bucket?: string, filename?: string, storage_path?: string, error?: string}>}
 */
export async function uploadFileToSupabase(file, functionName, additionalParams = {}) {
  try {
    if (!file) throw new Error('No file provided');

    const bucket = FN_BUCKET_MAP[functionName] || 'resident-documents';
    const scope = additionalParams.resident_id
      || additionalParams.lead_id
      || additionalParams.care_home_id
      || additionalParams.staffId
      || additionalParams.primary_entity_id
      || 'misc';
    const safeFileName = (file.name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
    const path = `${scope}/${Date.now()}-${safeFileName}`;

    // No upsert — paths are unique. storage-js can throw a response-parse error
    // AFTER the object is created, so treat an upload error as inconclusive and
    // verify existence before failing (same resilient pattern as the photo fix).
    const { error } = await supabase.storage
      .from(bucket)
      .upload(path, file, { contentType: file.type || 'application/octet-stream' });

    if (error) {
      const folder = path.split('/')[0];
      const fname = path.split('/').slice(1).join('/');
      const { data: listed } = await supabase.storage.from(bucket).list(folder, { search: fname });
      const created = Array.isArray(listed) && listed.some((o) => o.name === fname);
      if (!created) throw error; // genuine failure — object was not created
      console.warn('[supabaseStorageClient] upload reported an error but the object exists; continuing.', error);
    }

    const publicUrl = supabase.storage.from(bucket).getPublicUrl(path).data.publicUrl;

    return {
      success: true,
      publicUrl,
      file_url: publicUrl,
      url: publicUrl,
      bucket,
      filename: safeFileName,
      storage_path: path,
    };
  } catch (error) {
    console.error(`[supabaseStorageClient] Upload error: ${error.message}`);
    return {
      success: false,
      error: error.message,
    };
  }
}

/**
 * Upload a single communications attachment (email/SMS) to Supabase Storage.
 *
 * Drop-in replacement for the dead `base44.integrations.Core.UploadFile({ file })`
 * call sites: returns the SAME `{ file_url }` shape they already destructure,
 * where `file_url` is the public URL. Throws on a genuine upload failure so the
 * existing try/catch + toast paths at the call sites keep working.
 *
 * @param {File} file
 * @returns {Promise<{ file_url: string }>}
 */
export async function uploadCommunicationAttachment(file) {
  if (!file) throw new Error('No file provided');

  const MAX_BYTES = 20 * 1024 * 1024; // 20 MB — keeps emails under recipient mail-server caps
  if (file && file.size > MAX_BYTES) {
    throw new Error(`That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Max is 20 MB — larger attachments get rejected by email providers.`);
  }

  const bucket = BUCKETS.COMMUNICATION_ATTACHMENTS;
  const safeFileName = (file.name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `attachments/${Date.now()}-${safeFileName}`;

  // No upsert — paths are unique. storage-js can throw a response-parse error
  // AFTER the object is created, so treat an upload error as inconclusive and
  // verify existence before failing (same resilient pattern as uploadFileToSupabase).
  const { error } = await supabase.storage
    .from(bucket)
    .upload(path, file, { contentType: file.type || 'application/octet-stream' });

  if (error) {
    const folder = path.split('/')[0];
    const fname = path.split('/').slice(1).join('/');
    const { data: listed } = await supabase.storage.from(bucket).list(folder, { search: fname });
    const created = Array.isArray(listed) && listed.some((o) => o.name === fname);
    if (!created) throw error; // genuine failure — object was not created
    console.warn('[supabaseStorageClient] attachment upload reported an error but the object exists; continuing.', error);
  }

  const file_url = getPublicFileUrl(bucket, path);
  // A blank URL would let the attachment be silently dropped downstream
  // (filter(a => a.url) -> omitted attachment_urls). Fail loud instead.
  if (!file_url) {
    throw new Error('[supabaseStorageClient] Uploaded attachment but resolved an empty public URL');
  }
  return { file_url };
}

/**
 * Upload one or more payment-proof / check-image files to the public
 * `billing-documents` bucket and return their public URLs.
 *
 * This is the ONE shared implementation of the payment-proof upload convention
 * used by the Post Payment flow (PostPaymentSplitDialog) and the Edit Payment
 * flow (EditPaymentDialog). Path convention (do NOT change — matches every
 * previously posted proof):
 *
 *   payment-proofs/{scopeId}/{timestamp}-{index}.{ext}
 *
 * where `scopeId` is the payment id (edit flow) or resident id (post flow),
 * `timestamp` is Date.now() at upload, and `index` disambiguates files uploaded
 * in the same millisecond. Uploads with `upsert: false` and throws on a genuine
 * upload error so the caller's try/catch + toast fires.
 *
 * @param {File[]|FileList} files - files to upload
 * @param {string} scopeId - path scope (payment id or resident id)
 * @param {number} [startIndex=0] - starting index for path uniqueness
 * @returns {Promise<string[]>} public URLs in the same order as `files`
 */
export async function uploadPaymentProofs(files, scopeId, startIndex = 0) {
  const list = Array.from(files || []);
  const urls = [];
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    const ext = (file?.name || 'file').split('.').pop();
    const path = `payment-proofs/${scopeId}/${Date.now()}-${startIndex + i}.${ext}`;
    const { error } = await supabase.storage
      .from(BUCKETS.BILLING_DOCUMENTS)
      .upload(path, file, { upsert: false });
    if (error) throw new Error(error.message);
    urls.push(getPublicFileUrl(BUCKETS.BILLING_DOCUMENTS, path));
  }
  return urls;
}

/**
 * Upload a Team Hub article attachment (image OR document — PDF, Word, Markdown,
 * plain text) to the public `kb-images` bucket and return its public URL. Images
 * drop into a markdown `![](url)` tag; documents into a `[label](url)` link.
 *
 * The `kb-images` bucket has no MIME restriction, so the same path/upload works
 * for any file type. Mirrors the resilient pattern of uploadFileToSupabase
 * (storage-js can throw a response-parse error AFTER the object is created, so an
 * upload error is treated as inconclusive and existence is verified before
 * failing). Throws on a genuine failure so the editor's try/catch + toast fires.
 *
 * @param {File} file
 * @returns {Promise<{ url: string, storage_path: string }>}
 */
export async function uploadKbFile(file) {
  if (!file) throw new Error('No file provided');

  const MAX_BYTES = 10 * 1024 * 1024; // 10 MB — plenty for reference docs & screenshots
  if (file.size > MAX_BYTES) {
    throw new Error(`That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Max is 10 MB.`);
  }

  const bucket = 'kb-images';
  const safeFileName = (file.name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `articles/${Date.now()}-${safeFileName}`;

  const { error } = await supabase.storage
    .from(bucket)
    .upload(path, file, { contentType: file.type || 'application/octet-stream' });

  if (error) {
    const { data: listed } = await supabase.storage.from(bucket).list('articles', { search: path.split('/').slice(1).join('/') });
    const created = Array.isArray(listed) && listed.some((o) => `articles/${o.name}` === path);
    if (!created) throw error; // genuine failure — object was not created
    console.warn('[supabaseStorageClient] kb-file upload reported an error but the object exists; continuing.', error);
  }

  const url = getPublicFileUrl(bucket, path);
  if (!url) throw new Error('[supabaseStorageClient] Uploaded file but resolved an empty public URL');
  return { url, storage_path: path };
}

// Backward-compatible alias — historical name from when the editor only took images.
export const uploadKbImage = uploadKbFile;

export default {
  BUCKETS,
  getPublicFileUrl,
  uploadKbFile,
  uploadKbImage,
  uploadCommunicationAttachment,
  getResidentPhoto,
  getResidentDocuments,
  getFacilityImages,
  getCareHomeActivityPhotos,
  getIvrAudioUrl,
  downloadFile,
  validateFileUrl,
  uploadFileToSupabase,
  uploadPaymentProofs,
};