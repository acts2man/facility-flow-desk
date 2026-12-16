// Rules for files attached to a task: photos, video and ordinary documents.
// One place, used by the create-task dialog and the card "Attach" button.

export const TASK_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024; // 25 MB, same as the picker

export const TASK_ATTACHMENT_ACCEPT =
  "image/*,video/*,.mp4,.mov,.m4v,.webm,.pdf,.doc,.docx,.xls,.xlsx,.txt";

const VIDEO_EXT = /\.(mp4|mov|m4v|webm)$/i;
const DOC_EXT = /\.(pdf|docx?|xlsx?|txt|heic|heif)$/i;

export function isVideoFile(file) {
  return !!file && (String(file.type || "").startsWith("video/") || VIDEO_EXT.test(file.name || ""));
}

/** Returns null when the file is fine, otherwise a plain-words reason. */
export function taskAttachmentProblem(file) {
  if (!file) return "No file selected.";
  const type = String(file.type || "");
  const okType = type.startsWith("image/") || isVideoFile(file) || DOC_EXT.test(file.name || "")
    || type === "application/pdf" || type === "text/plain";
  if (!okType) {
    return `"${file.name}" is not a supported file. Use a photo, a video (mp4, mov), a PDF, a Word or Excel file, or a text file.`;
  }
  if (file.size > TASK_ATTACHMENT_MAX_BYTES) {
    return `"${file.name}" is ${(file.size / 1024 / 1024).toFixed(1)} MB - the limit is 25 MB. Trim the video or send a smaller file.`;
  }
  return null;
}
