import { collection, doc, getDoc, setDoc, deleteDoc } from 'firebase/firestore/lite';
import { dbLite, getFirestoreQuotaCooldownUntil, markFirestoreQuotaCooldown } from '../lib/firebase';
import { getSchoolId, lopSlug, resolveCanonicalLop } from './storage';

export const PHOTO_REF_PREFIX = 'photo-ref://';

const SESSION_CACHE_PREFIX = 'ph_cache_v1:';
const SESSION_CACHE_INDEX_KEY = 'ph_cache_v1_index';
const MAX_SESSION_CACHED_PHOTOS = 28;
const MAX_MEMORY_CACHED_PHOTOS = 180;

const memoryPhotoCache = new Map<string, string>();
const inFlightPhotoFetches = new Map<string, Promise<string | null>>();
const recentUploadedRefByDigest = new Map<string, string>();

function computeQuickDataDigest(dataUrl: string): string {
  const len = dataUrl.length;
  if (len <= 160) return `${len}:${dataUrl}`;
  const mid = Math.floor(len / 2);
  return `${len}:${dataUrl.slice(0, 60)}:${dataUrl.slice(mid - 30, mid + 30)}:${dataUrl.slice(len - 60)}`;
}

export interface SeparatePhotoDoc {
  dataUrl: string;
  lop: string;
  date: string;
  studentId: string;
  kind: 'excuse' | 'proxy' | 'log';
  sizeBytes: number;
  createdAt: number;
}

export function isPhotoRef(value?: string | null): value is `photo-ref://${string}` {
  return typeof value === 'string' && value.startsWith(PHOTO_REF_PREFIX) && value.length > PHOTO_REF_PREFIX.length;
}

export function isInlinePhotoDataUrl(value?: string | null): value is `data:image/${string}` {
  return typeof value === 'string' && value.startsWith('data:image/');
}

export function extractPhotoId(value?: string | null): string | null {
  if (!isPhotoRef(value)) return null;
  const id = value.slice(PHOTO_REF_PREFIX.length).trim();
  return id || null;
}

export function makePhotoRef(photoId: string): string {
  return `${PHOTO_REF_PREFIX}${photoId}`;
}

function getCacheKey(schoolId: string, photoId: string): string {
  return `${schoolId}:${photoId}`;
}

function isQuotaErr(err: unknown): boolean {
  const code = String((err as { code?: string })?.code || '').toLowerCase();
  const msg = String((err as { message?: string })?.message || '').toLowerCase();
  return (
    code.includes('resource-exhausted') ||
    msg.includes('quota exceeded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('429')
  );
}

function readSessionCache(cacheKey: string): string | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    return sessionStorage.getItem(SESSION_CACHE_PREFIX + cacheKey);
  } catch {
    return null;
  }
}

function writeSessionCache(cacheKey: string, dataUrl: string): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    // Skip storing huge images in sessionStorage so we never blow its ~5MB budget
    if (dataUrl.length > 260_000) return;

    const rawIndex = sessionStorage.getItem(SESSION_CACHE_INDEX_KEY);
    let keys: string[] = [];
    try {
      const parsed = rawIndex ? JSON.parse(rawIndex) : [];
      if (Array.isArray(parsed)) keys = parsed.filter((k) => typeof k === 'string');
    } catch {
      keys = [];
    }

    keys = keys.filter((k) => k !== cacheKey);
    keys.push(cacheKey);

    while (keys.length > MAX_SESSION_CACHED_PHOTOS) {
      const oldest = keys.shift();
      if (oldest) {
        sessionStorage.removeItem(SESSION_CACHE_PREFIX + oldest);
      }
    }

    try {
      sessionStorage.setItem(SESSION_CACHE_PREFIX + cacheKey, dataUrl);
      sessionStorage.setItem(SESSION_CACHE_INDEX_KEY, JSON.stringify(keys));
    } catch {
      // Storage quota full: evict oldest half and retry once
      const evictCount = Math.max(4, Math.ceil(keys.length / 2));
      for (let i = 0; i < evictCount && keys.length > 1; i++) {
        const oldest = keys.shift();
        if (oldest) sessionStorage.removeItem(SESSION_CACHE_PREFIX + oldest);
      }
      try {
        sessionStorage.setItem(SESSION_CACHE_PREFIX + cacheKey, dataUrl);
        sessionStorage.setItem(SESSION_CACHE_INDEX_KEY, JSON.stringify(keys));
      } catch {
        // Ignore if sessionStorage is unavailable/restricted
      }
    }
  } catch {
    // ignore
  }
}

export function cachePhotoLocally(photoId: string, dataUrl: string, customSchoolId?: string): void {
  if (!photoId || !dataUrl) return;
  const schoolId = customSchoolId || getSchoolId();
  const cacheKey = getCacheKey(schoolId, photoId);

  if (memoryPhotoCache.has(cacheKey)) {
    memoryPhotoCache.delete(cacheKey);
  }
  memoryPhotoCache.set(cacheKey, dataUrl);
  while (memoryPhotoCache.size > MAX_MEMORY_CACHED_PHOTOS) {
    const firstKey = memoryPhotoCache.keys().next().value;
    if (firstKey) memoryPhotoCache.delete(firstKey);
    else break;
  }

  writeSessionCache(cacheKey, dataUrl);
}

export function evictCachedPhoto(photoId: string, customSchoolId?: string): void {
  if (!photoId) return;
  const schoolId = customSchoolId || getSchoolId();
  const cacheKey = getCacheKey(schoolId, photoId);
  memoryPhotoCache.delete(cacheKey);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(SESSION_CACHE_PREFIX + cacheKey);
    }
  } catch {
    // ignore
  }
}

/**
 * Synchronous lookup:
 * - Returns legacy data:image/... or http URLs immediately as-is.
 * - Returns cached dataUrl immediately if this photo-ref:// is already in memory or sessionStorage.
 * - Returns null if an async Firestore fetch is needed.
 */
export function getCachedPhotoSync(src?: string | null, customSchoolId?: string): string | null {
  if (!src) return null;
  if (!isPhotoRef(src)) return src;
  const photoId = extractPhotoId(src);
  if (!photoId) return null;

  const schoolId = customSchoolId || getSchoolId();
  const cacheKey = getCacheKey(schoolId, photoId);

  const mem = memoryPhotoCache.get(cacheKey);
  if (mem) return mem;

  const sess = readSessionCache(cacheKey);
  if (sess) {
    memoryPhotoCache.set(cacheKey, sess);
    return sess;
  }

  return null;
}

function getPhotosCollection(customSchoolId?: string) {
  const schoolId = customSchoolId || getSchoolId();
  return collection(dbLite, `school_${schoolId}_photos`);
}

function sanitizeIdPart(raw: string, maxLen: number): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, maxLen) || 'x';
}

export function buildPhotoDocId(params: {
  kind: 'excuse' | 'proxy' | 'log';
  lop: string;
  date: string;
  studentId: string;
}): string {
  const slug = sanitizeIdPart(lopSlug(params.lop || 'cls'), 24);
  const datePart = sanitizeIdPart(params.date || 'nodate', 20);
  const studentPart = sanitizeIdPart(params.studentId || 's', 28);
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${params.kind}_${slug}_${datePart}_${studentPart}_${ts}_${rand}`.slice(0, 120);
}

/**
 * Upload an inline base64 photo to the dedicated `school_{schoolId}_photos` collection
 * and return its lightweight `photo-ref://<photoId>` pointer.
 * Already-referenced photos or empty values are returned untouched.
 */
export async function uploadSeparatePhoto(params: {
  dataUrl: string | null | undefined;
  lop: string;
  date: string;
  studentId: string;
  kind: 'excuse' | 'proxy' | 'log';
  customSchoolId?: string;
}): Promise<string | null> {
  const { dataUrl, kind, customSchoolId } = params;
  if (!dataUrl) return null;
  if (isPhotoRef(dataUrl)) return dataUrl;
  if (!isInlinePhotoDataUrl(dataUrl)) return dataUrl;

  const schoolId = customSchoolId || getSchoolId();
  const cleanLop = resolveCanonicalLop(params.lop || '');
  const cleanDate = (params.date || '').trim();
  const cleanStudentId = (params.studentId || 'log').trim();

  // Deduplicate identical photo uploaded twice in the same flow (e.g. checkin record + class operation log)
  const dedupKey = `${schoolId}|${cleanLop}|${cleanDate}|${computeQuickDataDigest(dataUrl)}`;
  const existingRef = recentUploadedRefByDigest.get(dedupKey);
  if (existingRef) {
    return existingRef;
  }

  const photoId = buildPhotoDocId({
    kind,
    lop: cleanLop,
    date: cleanDate,
    studentId: cleanStudentId,
  });

  // Cache immediately on the uploader's device so thumbnails render with 0ms latency
  cachePhotoLocally(photoId, dataUrl, schoolId);

  const payload: SeparatePhotoDoc = {
    dataUrl,
    lop: cleanLop,
    date: cleanDate,
    studentId: cleanStudentId,
    kind,
    sizeBytes: dataUrl.length,
    createdAt: Date.now(),
  };

  const photoDocRef = doc(getPhotosCollection(schoolId), photoId);

  const tryWrite = async () => {
    await setDoc(photoDocRef, payload);
  };

  const rememberUploaded = (ref: string): string => {
    recentUploadedRefByDigest.set(dedupKey, ref);
    if (recentUploadedRefByDigest.size > 100) {
      const firstKey = recentUploadedRefByDigest.keys().next().value;
      if (firstKey) recentUploadedRefByDigest.delete(firstKey);
    }
    return ref;
  };

  try {
    await tryWrite();
    return rememberUploaded(makePhotoRef(photoId));
  } catch (firstErr) {
    if (isQuotaErr(firstErr)) {
      markFirestoreQuotaCooldown(120_000);
      throw firstErr;
    }
    // Single transient retry
    await new Promise((r) => setTimeout(r, 500));
    try {
      await tryWrite();
      return rememberUploaded(makePhotoRef(photoId));
    } catch (retryErr) {
      if (isQuotaErr(retryErr)) {
        markFirestoreQuotaCooldown(120_000);
      }
      throw retryErr;
    }
  }
}

/**
 * Best-effort delete of a separated photo document when GVCN/Admin removes a photo or record.
 */
export async function deleteSeparatePhotoByRef(
  refOrUrl: string | null | undefined,
  customSchoolId?: string
): Promise<void> {
  const photoId = extractPhotoId(refOrUrl);
  if (!photoId) return;
  const schoolId = customSchoolId || getSchoolId();
  evictCachedPhoto(photoId, schoolId);

  if (Date.now() < getFirestoreQuotaCooldownUntil()) return;

  try {
    await deleteDoc(doc(getPhotosCollection(schoolId), photoId));
  } catch (err) {
    if (isQuotaErr(err)) {
      markFirestoreQuotaCooldown(120_000);
    }
  }
}

/**
 * Resolve a single `photo-ref://<photoId>` (or legacy inline base64 URL) into an image src string.
 * Uses memory + sessionStorage caching and deduplicates concurrent requests.
 */
export async function resolvePhotoSrc(
  src: string | null | undefined,
  customSchoolId?: string
): Promise<string | null> {
  if (!src) return null;
  if (!isPhotoRef(src)) return src;

  const cached = getCachedPhotoSync(src, customSchoolId);
  if (cached) return cached;

  const photoId = extractPhotoId(src);
  if (!photoId) return null;

  if (Date.now() < getFirestoreQuotaCooldownUntil()) {
    return null;
  }

  const schoolId = customSchoolId || getSchoolId();
  const cacheKey = getCacheKey(schoolId, photoId);

  const existing = inFlightPhotoFetches.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    try {
      const snap = await getDoc(doc(getPhotosCollection(schoolId), photoId));
      if (!snap.exists()) return null;
      const data = snap.data() as Partial<SeparatePhotoDoc> | undefined;
      const dataUrl = typeof data?.dataUrl === 'string' && data.dataUrl ? data.dataUrl : null;
      if (dataUrl) {
        cachePhotoLocally(photoId, dataUrl, schoolId);
      }
      return dataUrl;
    } catch (err) {
      if (isQuotaErr(err)) {
        markFirestoreQuotaCooldown(120_000);
      }
      return null;
    } finally {
      inFlightPhotoFetches.delete(cacheKey);
    }
  })();

  inFlightPhotoFetches.set(cacheKey, task);
  return task;
}

/**
 * Resolve many `photo-ref://` strings in bounded parallel batches (used before printing/exporting reports).
 * Returns a Map from original ref string -> resolved data:image/... URL.
 */
export async function resolvePhotosBatch(
  refs: Array<string | null | undefined>,
  options?: { concurrency?: number; customSchoolId?: string }
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const uniqueRefsToFetch: string[] = [];
  const seen = new Set<string>();
  const schoolId = options?.customSchoolId;

  for (const raw of refs) {
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    if (!isPhotoRef(raw)) {
      result.set(raw, raw);
      continue;
    }
    const cached = getCachedPhotoSync(raw, schoolId);
    if (cached) {
      result.set(raw, cached);
    } else {
      uniqueRefsToFetch.push(raw);
    }
  }

  if (uniqueRefsToFetch.length === 0) return result;

  const concurrency = Math.max(1, Math.min(10, options?.concurrency ?? 6));
  let cursor = 0;

  const worker = async () => {
    while (cursor < uniqueRefsToFetch.length) {
      const idx = cursor++;
      const refStr = uniqueRefsToFetch[idx];
      if (!refStr) break;
      if (Date.now() < getFirestoreQuotaCooldownUntil()) break;
      const resolved = await resolvePhotoSrc(refStr, schoolId);
      if (resolved) {
        result.set(refStr, resolved);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, uniqueRefsToFetch.length) }, () => worker()));
  return result;
}
