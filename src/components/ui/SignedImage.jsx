import React from 'react';
import { useStorageUrl } from '@/hooks/useStorageUrl';

/**
 * <img> for a stored file value (legacy public URL or bare path + bucket).
 *
 * Drop-in for `<img src={value} />`: while the value's bucket is public it
 * renders exactly that, with no extra request. When the bucket is made private
 * (src/lib/storageUrls.js SIGN_ON_READ_BUCKETS) the same call site starts
 * showing a signed link instead, and renders nothing until the link is ready.
 */
export default function SignedImage({ src, bucket, expiresIn, alt = '', ...rest }) {
  const url = useStorageUrl(src, { bucket, expiresIn });
  if (!url) return null;
  return <img src={url} alt={alt} {...rest} />;
}
