import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { BUCKETS } from "@/lib/supabaseStorageClient";
import { attachmentList, photoPath } from "@/lib/careHomeTasks";

export function loadHomeTasks(facilityId) {
  return base44.entities.Task.filter({ facility_id: facilityId }, "-due_date", 500);
}

// Uploads the photo and adds it to the task's attachments. Does not change the status.
export async function addTaskPhoto(task, file) {
  const path = photoPath(task.id, file);
  if (!path) throw new Error("Choose a photo (JPG, PNG, HEIC or similar).");
  const bucket = supabase.storage.from(BUCKETS.CARE_HOME_FILES);
  const { error } = await bucket.upload(path, file, { upsert: false });
  if (error) throw new Error(error.message || "The photo could not be uploaded.");
  const url = bucket.getPublicUrl(path).data.publicUrl;
  const saved = await base44.entities.Task.update(task.id, {
    attachments: [...attachmentList(task), url],
  });
  if (saved == null) throw new Error("The photo was uploaded but could not be added to this task.");
  return url;
}
