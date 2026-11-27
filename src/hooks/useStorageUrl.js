import { useEffect, useState } from 'react';
import { needsSigning, resolveStorageUrl } from '@/lib/storageUrls';

/**
 * The URL to use for a stored file value (see src/lib/storageUrls.js).
 *
 * While the value's bucket is public this returns the value on the very first
 * render with no effect and no request, i.e. today's behaviour. For a signed
 * bucket it returns '' until the link is ready, then the signed URL.
 *
 * @param {string|null|undefined} value  legacy URL or bare path
 * @param {{ bucket?: string, expiresIn?: number }} [opts]
 * @returns {string}
 */
export function useStorageUrl(value, opts = {}) {
  const { bucket, expiresIn } = opts;
  const signed = needsSigning(value, { bucket });
  const [url, setUrl] = useState(signed ? '' : value ?? '');

  useEffect(() => {
    if (!signed) return undefined;
    let live = true;
    setUrl('');
    resolveStorageUrl(value, { bucket, expiresIn }).then((u) => {
      if (live) setUrl(u);
    });
    return () => {
      live = false;
    };
  }, [value, bucket, expiresIn, signed]);

  return signed ? url : value ?? '';
}

export default useStorageUrl;
