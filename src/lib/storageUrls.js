/**
 * Storage links: one place that turns a stored file pointer into something a
 * browser can open.
 *
 * WHY: most file columns hold a full PUBLIC Supabase URL
 * (.../storage/v1/object/public/<bucket>/<path>), written by getPublicUrl().
 * A public URL stops working the day its bucket is made private. This module
 * lets every read site stay the same across that flip:
 *
 *   - stored value = a legacy public/sign URL, OR a bare path (+ the bucket);
 *   - while a bucket is NOT in SIGN_ON_READ_BUCKETS the value comes back
 *     UNCHANGED, with no network call;
 *   - once a bucket is in SIGN_ON_READ_BUCKETS, the same value is
 *     re-signed on read (createSignedUrl) and cached until shortly before it
 *     expires. Old URLs keep working, so no stored row is rewritten.
 *
 * RULES
 *   - Adding a bucket to SIGN_ON_READ_BUCKETS is the code half of making it
 *     private. It ships BEFORE (or with) the migration that flips the bucket,
 *     never after: signing works on a public bucket too, so code-first is safe,
 *     while migration-first leaves every old link dead until the code is live.
 *     Only on the owner's explicit go.
 *   - Nothing here creates or changes a bucket, a policy or a row.
 *   - The access model is unchanged: signing needs a signed-in user, and the
 *     storage policies decide the rest (owner decision 2026-11-24: "no
 *     anonymous links", no per-role scoping).
 *
 * The same legacy-URL parsing exists for one bucket in facilityDocumentsData.js
 * (legacyStoragePathFromUrl) and for the edge runtime in submit-wrap-packet;
 * this is the general, bucket-agnostic version for the browser.
 */

import { supabase } from '@/lib/supabaseClient';
import { SUPABASE_URL } from '@/lib/supabaseConfig';
import { toast } from '@/components/ui/use-toast';

/**
 * Buckets whose links must be signed when read. A bucket is added here in the
 * SAME change as the migration that makes it private (see RULES above).
 *
 * Storage lockdown, batch 1 (the four smallest public buckets):
 *   ivr-audio            0 files, no stored links, no screen shows it
 *   facility-images      facility.image_url (FacilityDetail, CareHomeDetail)
 *   kb-images            Team Hub article links/images (MarkdownView)
 *   user-profile-photos  user_profile.profile_photo_url, the avatars
 * Signing also works while a bucket is still public, so this code can be live
 * before the migration lands without breaking anything.
 */
export const SIGN_ON_READ_BUCKETS = new Set([
  'billing-documents', // storage lockdown stage 2a
  'ivr-audio',
  'facility-images',
  'kb-images',
  'user-profile-photos',
  'resident-documents', // storage lockdown stage 3a
  'task-attachments', // task Attach: private from day one (migration 20261211150000); older task files stay public in care-home-files
<<<<<<< HEAD
  'discharge-paperwork', // private-buckets PR B1 (migration 20261212181000)
<<<<<<< HEAD
  'communication-attachments', // private-buckets PR B2 (migration 20261212181100)
<<<<<<< HEAD
  'care-home-files', // private-buckets PR B3 (migration 20261212181200): staff documents + the OLDER task files
  'resident-photos', // private-buckets PR B4 (migration 20261212195100)
=======
  'care-home-files', // private-buckets PR B3 (migration 20261212195000): staff documents + the OLDER task files
=======
  'communication-attachments', // private-buckets PR B2 (migration 20261212194900)
=======
  'discharge-paperwork', // private-buckets PR B1 (migration 20261212194800)
>>>>>>> claude/private-bucket-1-discharge-paperwork
>>>>>>> claude/private-bucket-2-communication-attachments
>>>>>>> claude/private-bucket-3-care-home-files
]);

/** Default lifetime of a link signed for display or a click. */
export const DEFAULT_SIGNED_URL_SECONDS = 60 * 60;

/** A cached link is dropped this long before it really expires. */
const REFRESH_MARGIN_MS = 60 * 1000;

/**
 * How long a request for a signed link may take before we give up on it and use the stored link instead. A hung Storage
 * request must never leave a person staring at a blank tab or a missing picture: 8 seconds is longer than a normal signing
 * round trip (well under 1 second) and short enough to be bearable.
 */
export const SIGN_TIMEOUT_MS = 8000;

/** Shown when the browser refuses to open the new tab for a signed file. */
export const POPUP_BLOCKED_MESSAGE = 'Your browser blocked the new tab. Allow pop-ups for this site, then click the link again.';

/** Race a promise against a timer. A late result of the loser is ignored (and never an unhandled rejection). */
function withTimeout(promise, ms, what) {
  if (!(ms > 0) || !Number.isFinite(ms)) return promise;
  let timer;
  const timedOut = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timedOut]).finally(() => clearTimeout(timer));
}

const OBJECT_MARKER = '/storage/v1/object/';

/**
 * Split a Supabase Storage object URL into { bucket, path }. Understands the
 * public/, sign/ and authenticated/ shapes, decodes percent-escapes and drops
 * the query string (a signed URL's token). Returns null for anything that is
 * not a Storage object URL: external links, blob:, data:, a bare path, blanks.
 *
 * @param {unknown} url
 * @returns {{ bucket: string, path: string } | null}
 */
export function parseStorageUrl(url) {
  if (typeof url !== 'string') return null;
  const at = url.indexOf(OBJECT_MARKER);
  if (at === -1) return null;
  let rest = url.slice(at + OBJECT_MARKER.length).split('?')[0].split('#')[0];
  for (const prefix of ['public/', 'sign/', 'authenticated/']) {
    if (rest.startsWith(prefix)) {
      rest = rest.slice(prefix.length);
      break;
    }
  }
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return null;
  try {
    const bucket = decodeURIComponent(rest.slice(0, slash));
    const path = rest.slice(slash + 1).split('/').map(decodeURIComponent).join('/');
    return { bucket, path };
  } catch {
    return null;
  }
}

/** True when an absolute URL is on this app's own Supabase project. */
export function isOwnProjectUrl(url, base = SUPABASE_URL) {
  try {
    return new URL(url).host === new URL(base).host;
  } catch {
    return false;
  }
}

/**
 * Work out which object a stored value points at.
 *  - a Storage URL on THIS project -> its own bucket and path
 *  - a Storage URL on another project -> null (not ours; left unchanged)
 *  - a bare path + `bucket`   -> that bucket and that path
 *  - anything else            -> null (leave it alone)
 */
export function resolveStorageRef(value, bucket) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = parseStorageUrl(value);
  if (parsed) {
    // A Storage URL from ANOTHER project (313 resident_document and 28 resident
    // rows still point at the retired project qepeuszaemuuurlpnjfl) is not ours
    // to sign: signing it here would look for the file in the wrong project.
    return isOwnProjectUrl(value) ? parsed : null;
  }
  // Not a URL: only a bare path with a known bucket counts.
  if (bucket && !/^[a-z][a-z0-9+.-]*:/i.test(value) && !value.startsWith('//')) {
    return { bucket, path: value.replace(/^\/+/, '') };
  }
  return null;
}

/**
 * Does this stored value have to be signed before a browser can open it?
 * False for external URLs, blob:/data: previews, blanks, and every bucket that
 * is still public.
 */
export function needsSigning(value, { bucket, signBuckets = SIGN_ON_READ_BUCKETS } = {}) {
  const ref = resolveStorageRef(value, bucket);
  return !!ref && signBuckets.has(ref.bucket);
}

// bucket/path -> { url, expiresAt } and in-flight requests, so a list of 100
// rows asking for the same file signs it once.
const cache = new Map();
const inflight = new Map();

/** Test hook and sign-out hook: forget every cached link. */
export function clearSignedUrlCache() {
  cache.clear();
  inflight.clear();
}

async function defaultSigner(bucket, path, expiresIn) {
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, expiresIn);
  if (error) throw error;
  return data?.signedUrl || '';
}

/**
 * The URL a browser should use for a stored file value.
 *
 * Returns the value itself when nothing needs doing (public bucket, external
 * URL, blank). Otherwise returns a signed URL. If signing fails it logs and
 * returns the original value, so a still-public bucket never loses a link.
 *
 * @param {string|null|undefined} value  legacy URL or bare path
 * @param {object} [opts]
 * @param {string} [opts.bucket]         required only for a bare path
 * @param {number} [opts.expiresIn]      seconds
 * @param {Set<string>} [opts.signBuckets]  test override of SIGN_ON_READ_BUCKETS
 * @param {Function} [opts.signer]       test override: (bucket, path, seconds) => url
 * @param {() => number} [opts.now]      test override of Date.now
 * @returns {Promise<string>}
 */
export async function resolveStorageUrl(value, opts = {}) {
  const {
    bucket,
    expiresIn = DEFAULT_SIGNED_URL_SECONDS,
    signBuckets = SIGN_ON_READ_BUCKETS,
    signer = defaultSigner,
    now = Date.now,
    signTimeoutMs = SIGN_TIMEOUT_MS,
  } = opts;

  if (!needsSigning(value, { bucket, signBuckets })) return value ?? '';
  const ref = resolveStorageRef(value, bucket);
  const key = `${ref.bucket}/${ref.path}`;

  const hit = cache.get(key);
  if (hit && hit.expiresAt - REFRESH_MARGIN_MS > now()) return hit.url;
  if (inflight.has(key)) return inflight.get(key);

  const job = (async () => {
    try {
      // Promise.resolve().then(...) so a signer that throws synchronously is handled like one that rejects. A timeout, an
      // error, or an empty answer all land in the catch below and give back the STORED value (the fallback); none is cached.
      const url = await withTimeout(Promise.resolve().then(() => signer(ref.bucket, ref.path, expiresIn)), signTimeoutMs, 'signing');
      if (!url) throw new Error('empty signed url');
      cache.set(key, { url, expiresAt: now() + expiresIn * 1000 });
      return url;
    } catch (err) {
      console.warn(`[storageUrls] could not sign ${key}: ${err?.message || err}`);
      return value;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, job);
  return job;
}

/**
 * Sign a LIST of stored links for a server that fetches them itself (crm-send-messages hands each one to Resend, which downloads it
 * at send time with no login). While a bucket is public each link comes back unchanged; once it is private each becomes a signed
 * link valid for `expiresIn` seconds (default 1 hour, far longer than the seconds Resend needs). Order and length are kept; a link
 * that cannot be signed comes back as stored, so the send fails loudly at Resend instead of silently dropping an attachment.
 *
 * @param {Array<string|null|undefined>} values
 * @param {object} [opts] same options as resolveStorageUrl
 * @returns {Promise<string[]>}
 */
export async function signLinksForServerFetch(values, opts = {}) {
  const list = Array.isArray(values) ? values : [];
  return Promise.all(list.map((v) => resolveStorageUrl(v, opts)));
}

/**
 * Open a stored file in a new tab. For a public bucket this is exactly
 * window.open(url). For a signed bucket a blank tab is opened first (inside the
 * click, so popup blockers allow it) and pointed at the link once it is signed.
 */
export async function openStorageFile(value, opts = {}) {
  if (!value) return 'none';
  if (!needsSigning(value, opts)) {
    window.open(value, '_blank', 'noopener,noreferrer');
    return 'opened';
  }
  // The blank tab is opened INSIDE the click so popup blockers allow it; it is pointed at the signed link once we have it.
  // (A tab opened with the 'noopener' feature cannot be navigated afterwards, so the opener link is cut by hand instead.)
  const tab = window.open('', '_blank');
  if (!tab) {
    notifyPopupBlocked();
    return 'blocked';
  }
  try {
    tab.opener = null; // the file's tab must not be able to reach back into this one
  } catch {
    // some browsers refuse; the navigation below still works
  }
  try {
    tab.document.title = 'Opening file…';
    tab.document.body.textContent = 'Opening file…';
  } catch {
    // cross-origin or already navigated: a blank tab is acceptable
  }
  const url = await resolveStorageUrl(value, opts); // gives the STORED link if signing fails or times out
  if (url) {
    tab.location.href = url;
    return 'opened';
  }
  tab.close();
  return 'closed';
}

function notifyPopupBlocked() {
  try {
    toast({ title: 'Pop-up blocked', description: POPUP_BLOCKED_MESSAGE, variant: 'destructive' });
  } catch {
    console.warn(`[storageUrls] ${POPUP_BLOCKED_MESSAGE}`);
  }
}
