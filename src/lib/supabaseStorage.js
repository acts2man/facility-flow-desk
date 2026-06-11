/**
 * Supabase Storage Configuration & Utilities
 * Centralized file upload/download for all buckets
 * 
 * Frontend utility — environment variables only available in backend functions
 */

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || window.env?.SUPABASE_URL || '';

/**
 * Bucket definitions — matches what was created in Supabase
 */
export const BUCKETS = {
  // Resident & Care
  RESIDENT_PHOTOS: 'resident-photos',        // Profile images
  RESIDENT_DOCUMENTS: 'resident-documents',  // Medical records, assessments, etc.
  RESIDENT_CONSENT: 'resident-consent',      // Signed agreements, authorizations
  
  // Facility & Care Home
  FACILITY_IMAGES: 'facility-images',        // Facility photos, floor plans
  FACILITY_DOCUMENTS: 'facility-documents',  // License, compliance, certifications
  
  // Billing & Invoices
  BILLING_DOCUMENTS: 'billing-documents',    // Invoices, statements, receipts
  DISCHARGE_PAPERWORK: 'discharge-paperwork', // Discharge documents for MasterCare
  
  // Care & Activity
  CARE_HOME_ACTIVITY: 'care-home-activity',  // Activity logs, photos, updates
  CARE_HOME_FILES: 'care-home-files',        // General care home file storage
  
  // Audio & Media
  IVR_AUDIO: 'ivr-audio',                    // Telnyx IVR welcome/menu audio
  CALL_RECORDINGS: 'call-recordings',        // Call recordings from Telnyx

  // Communications
  COMMUNICATION_ATTACHMENTS: 'communication-attachments', // Email/SMS attachments
};

/**
 * Get public URL for a file in Supabase
 * @param {string} bucket - Bucket name
 * @param {string} path - File path within bucket
 * @returns {string} Public URL
 */
export function getPublicUrl(bucket, path) {
  if (!SUPABASE_URL) return null;
  return `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${path}`;
}

/**
 * Backend: Download file as binary from URL for email attachment
 * Used in backend functions
 * @param {string} fileUrl - Full URL to file
 * @returns {Promise<{base64: string, type: string}>}
 */
export async function downloadFileAsBase64(fileUrl) {
  if (!fileUrl) throw new Error('No file URL provided');
  
  try {
    const response = await fetch(fileUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch file: ${response.status}`);
    }
    
    const arrayBuffer = await response.arrayBuffer();
    const base64 = btoa(String.fromCharCode(...new Uint8Array(arrayBuffer)));
    const contentType = response.headers.get('content-type') || 'application/octet-stream';
    
    return { base64, type: contentType };
  } catch (error) {
    console.error('Error downloading file:', error);
    throw error;
  }
}