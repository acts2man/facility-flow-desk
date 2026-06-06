/**
 * Supabase Storage Client Utilities
 * Frontend utilities for fetching and managing files from Supabase buckets
 * 
 * Usage:
 * - Fetch files from any bucket
 * - Build URLs for display
 * - Manage file access with error handling
 */

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || window.env?.SUPABASE_URL;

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
  IVR_AUDIO: 'ivr-audio',
  CALL_RECORDINGS: 'call-recordings',
};

/**
 * Generate public Supabase URL for a file
 * @param {string} bucket - Bucket name (use BUCKETS constants)
 * @param {string} filePath - Full file path within bucket
 * @returns {string} Public URL
 */
export function getPublicFileUrl(bucket, filePath) {
  if (!SUPABASE_URL) {
    console.error('[supabaseStorageClient] SUPABASE_URL not configured');
    return '';
  }
  return `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${filePath}`;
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
 * @param {File} file - File to upload
 * @param {string} functionName - Backend function name (uploadResidentDocument, uploadFacilityImage, etc.)
 * @param {object} additionalParams - Additional params for the function
 * @returns {Promise<{success: boolean, publicUrl?: string, error?: string}>}
 */
export async function uploadFileToSupabase(file, functionName, additionalParams = {}) {
  try {
    if (!file) throw new Error('No file provided');

    // Read file as base64
    const base64Data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

    // Import base44 client
    const { base44 } = await import('@/api/base44Client');

    // Call backend function
    const response = await base44.functions.invoke(functionName, {
      filename: file.name,
      base64Data,
      ...additionalParams,
    });

    if (!response.data?.success) {
      throw new Error(response.data?.error || 'Upload failed');
    }

    return {
      success: true,
      publicUrl: response.data.publicUrl,
      bucket: response.data.bucket,
      filename: response.data.filename,
    };
  } catch (error) {
    console.error(`[supabaseStorageClient] Upload error: ${error.message}`);
    return {
      success: false,
      error: error.message,
    };
  }
}

export default {
  BUCKETS,
  getPublicFileUrl,
  getResidentPhoto,
  getResidentDocuments,
  getFacilityImages,
  getCareHomeActivityPhotos,
  getIvrAudioUrl,
  downloadFile,
  validateFileUrl,
  uploadFileToSupabase,
};