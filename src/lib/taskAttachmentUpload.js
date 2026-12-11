// Uploading a file to a TASK. One place for the four task Attach entry points in src/pages/Tasks.jsx (card / detail Attach,
// post-update composer incl. paste-a-screenshot, create-task dialog, copy-attachments-for-correction).
//
// Task files live in the PRIVATE bucket `task-attachments` (migration 20261211134800). They used to be uploaded as if they were staff
// documents, into the PUBLIC bucket `care-home-files`, which an Administrator Overseer is locked out of on purpose, so every Attach she
// tried failed with "new row violates row-level security policy". Staff documents (StaffDocumentsTab) still use care-home-files.
//
// Folder rule (the database enforces it, see the migration):
//   {taskId}/...            a task that already exists: the caller must be able to SEE that task
//   {userId}/{uuid}/...     a personal STAGING folder, for files uploaded BEFORE their task exists (create-task dialog) or copied for a
//                           correction task. {userId} is the REAL signed-in login, never the "view as" user.
//
// DEPLOY ORDER. Apply the migration first. If this code is live and the bucket does not exist yet, the upload comes back "Bucket not found"
// and the file goes to the old bucket exactly as before this change (nobody loses the ability to attach; an overseer simply still gets the
// old refusal until the migration is applied). Only that one error triggers the fallback: a refusal by row security never does.

import { supabase } from '@/lib/supabaseClient';
import { uploadFileToSupabase } from '@/lib/supabaseStorageClient';

export const TASK_ATTACHMENT_BUCKET = 'task-attachments';

/** True when Storage says the bucket itself does not exist (the migration is not applied yet). */
export function isBucketMissingError(message) {
  return /bucket not found/i.test(String(message || ''));
}

/** A fresh staging folder under the REAL signed-in login: "{userId}/{uuid}". */
export async function newStagingFolder() {
  const { data } = await supabase.auth.getSession();
  const uid = data?.session?.user?.id;
  if (!uid) throw new Error('You are signed out. Sign in again, then attach the file.');
  return `${uid}/${crypto.randomUUID()}`;
}

/**
 * Upload one file for a task.
 * @param {File} file
 * @param {{ folder: string }} where  `folder` is a task id, or a value from newStagingFolder()
 * @returns {Promise<object>} the same result shape as uploadFileToSupabase (success, file_url, filename, error ...)
 */
export async function uploadTaskAttachment(file, { folder }) {
  const params = { primary_entity_id: folder };
  const res = await uploadFileToSupabase(file, 'uploadTaskAttachment', params);
  if (!res.success && isBucketMissingError(res.error)) {
    console.warn('[taskAttachmentUpload] bucket task-attachments does not exist yet (migration not applied); using the old bucket.');
    return uploadFileToSupabase(file, 'uploadStaffDocument', params);
  }
  return res;
}
