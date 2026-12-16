// One task attachment chip. Old attachments (public link into care-home-files) are a plain link, exactly as before. New attachments
// (private bucket task-attachments) are signed when clicked: needsSigning() is true only for a bucket listed in SIGN_ON_READ_BUCKETS.
import React from "react";
import { needsSigning, openStorageFile } from "@/lib/storageUrls";

export default function TaskAttachmentLink({ file, className, children }) {
  const url = file?.url;
  if (url && needsSigning(url)) {
    return (
      <button type="button" className={className} onClick={() => openStorageFile(url)}>
        {children}
      </button>
    );
  }
  return (
    <a href={url} target="_blank" rel="noreferrer" className={className}>
      {children}
    </a>
  );
}
