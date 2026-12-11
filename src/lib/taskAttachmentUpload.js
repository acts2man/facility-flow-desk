// Uploading a file to a TASK. One place for the task Attach entry points in src/pages/Tasks.jsx (card / detail Attach, post-update composer
// incl. paste-a-screenshot, create-task dialog).
//
// Task files live in the PRIVATE bucket `task-attachments` (migration 20261211150000). They used to be uploaded as if they were staff
// documents, into the PUBLIC bucket `care-home-files`, which an Administrator Overseer is locked out of on purpose, so every Attach she
// tried failed with "new row violates row-level security policy". Staff documents (StaffDocumentsTab) still use care-home-files.
//
// ONE PATH RULE (the database enforces it, see the migration): "{taskId}/{timestamp}-{file}", where the task EXISTS and the signed-in login
// can see it. There is no staging folder and no way to point a task or comment at somebody else's file: nothing in an attachment list ever
// grants access. A file that has to be attached to a task that does not exist yet (the create-task dialog) is uploaded AFTER the task is
// created, see attachFilesToCreatedTask().
//
// DEPLOY ORDER. Apply the migration first. If this code is live and the bucket does not exist yet, the upload comes back "Bucket not found"
// and the file goes to the old bucket exactly as before this change (nobody loses the ability to attach; an overseer simply still gets the
// old refusal until the migration is applied). Only that one error triggers the fallback: a refusal by row security never does (it would
// push a person who may not see the task into the public bucket). ROLLBACK: roll this code back before the migration's rollback.

import { uploadFileToSupabase } from '@/lib/supabaseStorageClient';
import { taskAttachmentEntry } from '@/lib/taskErrorReview';

export const TASK_ATTACHMENT_BUCKET = 'task-attachments';

/** True when Storage says the bucket itself does not exist (the migration is not applied yet). */
export function isBucketMissingError(message) {
  return /bucket not found/i.test(String(message || ''));
}

/**
 * Upload one file for a task.
 * @param {File} file
 * @param {{ folder: string }} where  `folder` is the id of a task that already exists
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

/**
 * Attach picked files to a task that has JUST been created: upload each into {task.id}/..., then write the entries to task.attachments in
 * ONE update. Never throws: the task already exists, so a failure must not look like "the task was not created" (a retry would make a
 * duplicate). The caller shows `failed` to the person.
 *
 * @param {{ task: { id: string }, files: File[], uploadedBy?: string, nowIso: string,
 *           update: (id: string, patch: object) => Promise<any>, upload?: typeof uploadTaskAttachment }} args
 * @returns {Promise<{ attachments: object[], failed: { name: string, error: string }[] }>}
 *          attachments = entries that are now saved on the task; failed = files that are NOT on the task
 */
export async function attachFilesToCreatedTask({ task, files, uploadedBy, nowIso, update, upload = uploadTaskAttachment }) {
  const attachments = [];
  const failed = [];
  for (const file of files || []) {
    try {
      const res = await upload(file, { folder: task.id });
      if (!res?.success) throw new Error(res?.error || 'unknown error');
      attachments.push(taskAttachmentEntry(res, { uploadedBy, nowIso }));
    } catch (e) {
      failed.push({ name: file?.name || 'file', error: e?.message || 'unknown error' });
    }
  }
  if (attachments.length > 0) {
    try {
      await update(task.id, { attachments });
    } catch (e) {
      // The bytes are uploaded but the task does not list them: say so for every file rather than pretend they are attached.
      const err = e?.message || 'the task could not be updated';
      return { attachments: [], failed: [...failed, ...attachments.map((a) => ({ name: a.name, error: err }))] };
    }
  }
  return { attachments, failed };
}
