import React, { useEffect, useState } from 'react';
import { useStorageUrl } from '@/hooks/useStorageUrl';

/**
 * <img> for a stored file value (legacy public URL or bare path + bucket).
 *
 * Drop-in for `<img src={value} />`: while the value's bucket is public it
 * renders exactly that, with no extra request. When the bucket is made private
 * (src/lib/storageUrls.js SIGN_ON_READ_BUCKETS) the same call site starts
 * showing a signed link instead, and renders nothing until the link is ready.
 *
 * FALLBACK to the stored link, in two cases: (1) signing fails or takes longer than SIGN_TIMEOUT_MS (resolveStorageUrl then
 * hands back the stored link itself); (2) the signed link was handed out but the browser cannot load it as an image
 * (expired, refused). In case 2 the stored link is tried ONCE, so a dead link cannot make the image reload forever.
 */
export default function SignedImage({ src, bucket, expiresIn, alt = '', onError, ...rest }) {
  const url = useStorageUrl(src, { bucket, expiresIn });
  const [useStored, setUseStored] = useState(false);

  // A new value or a new signed link gets a fresh chance.
  useEffect(() => {
    setUseStored(false);
  }, [src, url]);

  if (!url) return null;
  const canFallBack = typeof src === 'string' && /^https?:\/\//i.test(src) && url !== src;
  const shown = useStored && canFallBack ? src : url;
  const handleError = (e) => {
    if (canFallBack && !useStored) setUseStored(true);
    if (onError) onError(e);
  };
  return <img src={shown} alt={alt} onError={handleError} {...rest} />;
}
