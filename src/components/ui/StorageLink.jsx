import React from 'react';
import { needsSigning, openStorageFile } from '@/lib/storageUrls';
import { useCanOpenStoredFile } from '@/hooks/useCanOpenStoredFile';

/**
 * <a> for a stored file value (legacy public URL, or a bare path + bucket). Drop-in for
 * `<a href={row.file_url} target="_blank" rel="noopener noreferrer">`.
 *
 * - While the value's bucket is NOT in SIGN_ON_READ_BUCKETS this is exactly the old anchor: same href, no click handler,
 *   no network request.
 * - Once the bucket is signed on read, a plain left click is intercepted: a blank tab is opened inside the click (so
 *   popup blockers allow it) and pointed at a freshly signed link. Signing happens at CLICK time, never at render, so a
 *   list of 600 payments makes no requests until someone opens one, and a link left open all afternoon still works.
 * - FALLBACK: if signing fails or takes longer than SIGN_TIMEOUT_MS (8 s), openStorageFile navigates the tab to the ORIGINAL
 *   stored link (resolveStorageUrl returns the stored value on failure and logs a console warning). If the browser blocks
 *   the new tab, a short message says so (nothing is navigated away from the app). While the bucket is still public that link works.
 * - The href stays the stored link, so a modified click (ctrl/cmd/shift/middle) opens the old link in the browser's own
 *   way. After a bucket is made private that old link is dead; a plain click is the supported path.
 * - If the bucket's read rule hides it from this login (src/lib/storageReadAccess.js), nothing is rendered at all.
 *
 * Extra props go to the <a>. `bucket` is only needed when `value` is a bare path.
 */
export default function StorageLink({ value, bucket, expiresIn, children, onClick, ...rest }) {
  const allowed = useCanOpenStoredFile(value, { bucket });
  if (!allowed || !value) return null;

  const signed = needsSigning(value, { bucket });
  const handleClick = (e) => {
    if (onClick) onClick(e);
    if (!signed || e.defaultPrevented) return;
    // Leave modified and non-primary clicks to the browser (it opens the stored href).
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    // openStorageFile reports a blocked pop-up itself (a short message) and falls back to the stored link if signing fails or
    // times out; the catch only keeps an unexpected error from becoming an unhandled rejection.
    Promise.resolve(openStorageFile(value, { bucket, expiresIn })).catch((err) => console.warn('[StorageLink] could not open the file:', err?.message || err));
  };

  return (
    <a target="_blank" rel="noopener noreferrer" {...rest} href={value} onClick={handleClick}>
      {children}
    </a>
  );
}
