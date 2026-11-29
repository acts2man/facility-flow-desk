/**
 * fetch() for a stored file value (legacy public URL or bare path + bucket), for code that reads the BYTES of a stored
 * file (embed an image in a PDF, copy a file, download through a blob). Anything that only OPENS a file in a tab uses
 * StorageLink / openStorageFile instead.
 *
 * While the value's bucket is public (not in SIGN_ON_READ_BUCKETS) this is exactly `fetch(value, init)`: one request,
 * no signing. Once the bucket is signed on read it fetches a freshly signed link first.
 *
 * FALLBACK (owner decision): if the signed fetch does not come back ok, or throws, the ORIGINAL stored link is fetched
 * once. While the bucket is still public that is the request that always worked. Signing itself never throws here:
 * resolveStorageUrl already returns the stored value when it cannot sign, in which case there is nothing to retry.
 * If the fallback fails too, the caller sees exactly what a plain fetch of the stored link would have shown: the
 * not-ok Response, or the thrown error.
 *
 * @param {string} value                 stored link (or bare path with opts.bucket)
 * @param {RequestInit} [init]           passed to fetch
 * @param {{ bucket?: string, expiresIn?: number }} [opts]  forwarded to resolveStorageUrl
 * @returns {Promise<Response>}
 */
import { resolveStorageUrl } from '@/lib/storageUrls';

export async function fetchStoredFile(value, init, opts = {}) {
  const signed = await resolveStorageUrl(value, opts);
  if (!signed || signed === value) return fetch(value, init);
  try {
    const res = await fetch(signed, init);
    if (res.ok) return res;
  } catch {
    // fall through to the stored link
  }
  return fetch(value, init);
}

export default fetchStoredFile;
