/**
 * Supabase Recording Service
 * Handles bucket creation, file upload, and signed URL generation for call recordings
 */

export async function ensureRecordingBucket(supabase, facilityId, facilityName) {
  const bucketName = `facility-${facilityId}-recordings`;
  
  try {
    // Check if bucket exists by trying to list files
    const { data: buckets } = await supabase.storage.listBuckets();
    const bucketExists = buckets?.some(b => b.name === bucketName);
    
    if (!bucketExists) {
      console.log(`Creating bucket: ${bucketName}`);
      await supabase.storage.createBucket(bucketName, {
        public: false,
        allowedMimeTypes: ['audio/mpeg', 'audio/mp3'],
      });
      console.log(`✓ Bucket created: ${bucketName}`);
    } else {
      console.log(`✓ Bucket already exists: ${bucketName}`);
    }
    
    return bucketName;
  } catch (err) {
    console.error(`Error ensuring bucket ${bucketName}:`, err.message);
    throw new Error(`Failed to ensure bucket: ${err.message}`);
  }
}

export async function uploadRecordingToSupabase(supabase, bucketName, fileName, fileBuffer) {
  const filePath = `/recordings/${fileName}`;
  
  try {
    console.log(`Uploading to ${bucketName}${filePath}`);
    const { data, error } = await supabase.storage
      .from(bucketName)
      .upload(filePath, fileBuffer, {
        contentType: 'audio/mpeg',
        upsert: false,
      });
    
    if (error) throw error;
    
    console.log(`✓ Recording uploaded to ${bucketName}${filePath}`);
    return filePath;
  } catch (err) {
    console.error(`Error uploading recording:`, err.message);
    throw new Error(`Failed to upload recording: ${err.message}`);
  }
}

export async function generateSignedUrl(supabase, bucketName, filePath, expiresInSeconds = 604800) {
  try {
    console.log(`Generating signed URL for ${bucketName}${filePath}`);
    const { data, error } = await supabase.storage
      .from(bucketName)
      .createSignedUrl(filePath, expiresInSeconds);
    
    if (error) throw error;
    
    console.log(`✓ Signed URL generated (expires in ${expiresInSeconds}s)`);
    return data.signedUrl;
  } catch (err) {
    console.error(`Error generating signed URL:`, err.message);
    throw new Error(`Failed to generate signed URL: ${err.message}`);
  }
}

export async function deleteRecordingFromSupabase(supabase, bucketName, filePath) {
  try {
    console.log(`Deleting ${bucketName}${filePath}`);
    const { error } = await supabase.storage
      .from(bucketName)
      .remove([filePath]);
    
    if (error) throw error;
    
    console.log(`✓ Recording deleted`);
  } catch (err) {
    console.error(`Error deleting recording:`, err.message);
    throw new Error(`Failed to delete recording: ${err.message}`);
  }
}