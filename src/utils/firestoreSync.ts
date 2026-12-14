import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  runTransaction,
  query,
  where,
  limit,
  writeBatch,
} from 'firebase/firestore/lite';
import {
  collection as rtCollection,
  doc as rtDoc,
  onSnapshot,
  query as rtQuery,
  where as rtWhere,
  enableNetwork,
} from 'firebase/firestore';
import {
  db,
  dbLite,
  probeWatchStreamSupport,
  resetWatchProbeCache,
  markFirestoreQuotaCooldown,
  getFirestoreQuotaCooldownUntil,
} from '../lib/firebase';
import {
  Student,
  ClassConfig,
  DayData,
  AttendanceRecord,
  ClassOperationLog,
  SpecialCheckinRule,
  PendingDeviceRequest,
  ReportMode,
  MonthlyReportSignoff,
  AttendanceShift,
  SchoolShiftSchedules,
  SchoolAttendanceStart,
  SchoolDefaultGps,
  StudentDeviceBinding,
} from '../types';
import {
  ROSTER_LIST_KEY,
  MASTER_PIN_KEY,
  DEFAULT_MASTER_PIN,
  UNION_PIN_KEY,
  MAX_LATE_DAYS_KEY,
  DEFAULT_MAX_LATE_DAYS,
  SCHOOL_DISPLAY_NAME_KEY,
  SCHOOL_LOGO_KEY,
  getSchoolLogo,
  setSchoolLogo,
  BGH_REPORT_PRESET_KEY,
  BghReportPreset,
  setBghReportPreset,
  sSet,
  sGet,
  sRemove,
  lopSlug,
  compareViNumeric,
  resolveCanonicalLop,
  reconcileSchoolClassesInLocalStorage,
  reconcileClassDaysInLocalStorage,
  reconcileSchoolDaysInLocalStorage,
  getSchoolId,
  getClassLogs,
  setClassLogs,
  getClassConfig,
  setClassConfig,
  setSchoolShiftSchedules,
  getSchoolShiftSchedules,
  getEffectiveLateMinutes,
  getSchoolAttendanceStart,
  setSchoolAttendanceStart,
  normalizeSchoolAttendanceStart,
  isBeforeSchoolAttendanceStart,
  buildClassConfigForShift,
  setSchoolDefaultGps,
  normalizeSchoolDefaultGps,
  buildClassConfigWithGps,
  fmtDateVN,
  localDateKey,
  localTimeKey,
  addMinutesToTime,
  checkAndApplyDebtExpiration,
  setPeriodReportConfirmation,
  isExtraSessionDateKey,
  getEffectiveSessionConfig,
  getClassDeviceBindings,
  setClassDeviceBindings,
} from './storage';
import {
  uploadSeparatePhoto,
  deleteSeparatePhotoByRef,
  isInlinePhotoDataUrl,
  isPhotoRef,
} from './photoStore';
import { getPhotoFingerprint } from './exifHelper';

const READ_SYNC_TTL_MS = 60_000;
const SECURITY_PERSIST_TTL_MS = 6 * 60 * 60_000; // 6 hours persistent cache across page reloads (1 read/shift)
const CLASS_INDEX_PERSIST_TTL_MS = 24 * 60 * 60_000; // 24 hours persistent cache
const STUDENT_ROSTER_PERSIST_TTL_MS = 24 * 60 * 60_000; // 24 hours for class roster (~6KB = 2 RU)
const STUDENT_STATIC_PERSIST_TTL_MS = 6 * 60 * 60_000; // 6 hours for valid class GPS config (<1KB = 1 RU)
const STUDENT_DAY_PERSIST_TTL_MS = 5 * 60_000; // 5 minutes for today's class day status
const STUDENT_SELF_TODAY_PERSIST_TTL_MS = 5 * 60_000; // 5 minutes for student's own today check-in doc
const STUDENT_HISTORY_PERSIST_TTL_MS = 10 * 60_000; // 10 minutes when student explicitly loads excuse history
const REPORT_HISTORY_TTL_MS = 5 * 60_000; // 5 minutes for multi-day report history
const ATOMIC_META_FRESH_TTL_MS = 6 * 60 * 60_000; // Reuse fresh security/config during check-in (0 extra reads)
const DEVICE_MATCH_CACHE_TTL_MS = 60 * 60_000; // 60 minutes cache ONLY for verified matched 1-1 device bindings
const STAFF_STATIC_CACHE_TTL_MS = 60 * 60_000; // 60 minutes cache for Admin/Teacher static rosters/configs/pins
const QUOTA_COOLDOWN_MS = 120_000;
const OFFLINE_COOLDOWN_MS = 15_000;
const SYNC_TS_PREFIX = 'fs_sync_ts:';
const SCHOOL_LOGO_VERSION_KEY = 'security:schoolLogoVersion';
const inFlightSyncMap = new Map<string, Promise<unknown>>();
const lastSuccessSyncAtMap = new Map<string, number>();
const markedShardedDaysSet = new Set<string>();
let quotaCooldownUntil = 0;
let offlineCooldownUntil = 0;
let syncIssueSeq = 0;
let lastWarnLogAt = 0;

function getPersistedSyncAt(cacheKey: string): number {
  const mem = lastSuccessSyncAtMap.get(cacheKey) || 0;
  try {
    if (typeof localStorage === 'undefined') return mem;
    const raw = localStorage.getItem(SYNC_TS_PREFIX + cacheKey);
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) ? Math.max(mem, parsed) : mem;
  } catch {
    return mem;
  }
}

function setPersistedSyncAt(cacheKey: string, ts: number, persist: boolean): void {
  lastSuccessSyncAtMap.set(cacheKey, ts);
  if (!persist) return;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SYNC_TS_PREFIX + cacheKey, String(ts));
    }
  } catch {
    // ignore storage quota errors
  }
}

function clearPersistedSyncAt(prefix?: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(SYNC_TS_PREFIX)) continue;
      if (!prefix || k.slice(SYNC_TS_PREFIX.length).startsWith(prefix)) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // ignore
  }
}

function isInQuotaCooldown(): boolean {
  const now = Date.now();
  return now < quotaCooldownUntil || now < getFirestoreQuotaCooldownUntil();
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    offlineCooldownUntil = 0;
    lastSuccessSyncAtMap.clear();
    resetWatchProbeCache();
    enableNetwork(db).catch(() => {});
  });
}

function isQuotaExceededError(err: unknown): boolean {
  const code = (err as { code?: string })?.code || '';
  const msg = String((err as { message?: string })?.message || err || '');
  return (
    code === 'resource-exhausted' ||
    /quota limit exceeded|quota exceeded|resource-exhausted|429/i.test(msg)
  );
}

function isOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  const code = (err as { code?: string })?.code || '';
  const msg = String((err as { message?: string })?.message || err || '');
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'unknown' ||
    /client is offline|could not reach cloud firestore backend|failed to get document because the client is offline|request failed with error:\s*undefined|failed to fetch|networkerror|load failed|aborted|http error has no status|rpc_error/i.test(
      msg
    )
  );
}

function logFirestoreIssue(context: string, err: unknown): void {
  syncIssueSeq += 1;
  if (isQuotaExceededError(err)) {
    quotaCooldownUntil = Math.max(quotaCooldownUntil, Date.now() + QUOTA_COOLDOWN_MS);
    markFirestoreQuotaCooldown(QUOTA_COOLDOWN_MS);
    const now = Date.now();
    if (now - lastWarnLogAt > 30_000) {
      lastWarnLogAt = now;
      console.warn(
        `[Firestore] ${context}: Daily free quota reached — operating from local cache during cooldown.`
      );
    }
    return;
  }
  if (isOfflineError(err)) {
    offlineCooldownUntil = Math.max(offlineCooldownUntil, Date.now() + OFFLINE_COOLDOWN_MS);
    const now = Date.now();
    if (now - lastWarnLogAt > 30_000) {
      lastWarnLogAt = now;
      console.warn(`[Firestore] ${context}: Backend temporarily unreachable — operating from local cache.`);
    }
    return;
  }
  console.warn(`[Firestore] ${context}:`, err);
}

function invalidateSyncCache(prefix?: string): void {
  if (!prefix) {
    lastSuccessSyncAtMap.clear();
    clearPersistedSyncAt();
    return;
  }
  for (const key of Array.from(lastSuccessSyncAtMap.keys())) {
    if (key.startsWith(prefix)) {
      lastSuccessSyncAtMap.delete(key);
    }
  }
  clearPersistedSyncAt(prefix);
}

async function runDeduplicatedSync<T>(
  cacheKey: string,
  fn: () => Promise<T>,
  fallbackValue: () => T,
  options?: { force?: boolean; ttlMs?: number; persistTtlMs?: number; canUseCache?: () => boolean }
): Promise<T> {
  const force = Boolean(options?.force);
  const persistTtlMs = options?.persistTtlMs;
  const ttlMs = persistTtlMs ?? options?.ttlMs ?? READ_SYNC_TTL_MS;
  const now = Date.now();

  if (isInQuotaCooldown()) {
    return fallbackValue();
  }
  if (!force && now < offlineCooldownUntil) {
    return fallbackValue();
  }

  if (!force) {
    const lastOk = persistTtlMs ? getPersistedSyncAt(cacheKey) : lastSuccessSyncAtMap.get(cacheKey) || 0;
    const cacheAllowed = options?.canUseCache ? options.canUseCache() : true;
    if (cacheAllowed && lastOk > 0 && now - lastOk < ttlMs) {
      return fallbackValue();
    }
  }

  const existing = inFlightSyncMap.get(cacheKey) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }

  const issueSnapshot = syncIssueSeq;
  const task = (async () => {
    try {
      const res = await fn();
      if (syncIssueSeq === issueSnapshot) {
        setPersistedSyncAt(cacheKey, Date.now(), Boolean(persistTtlMs));
      }
      return res;
    } finally {
      inFlightSyncMap.delete(cacheKey);
    }
  })();

  inFlightSyncMap.set(cacheKey, task);
  return task;
}

// Dynamic school-isolated collection and document references (REST-backed Firestore Lite)
function getSchoolCollections(customSchoolId?: string) {
  const schoolId = customSchoolId || getSchoolId();
  return {
    classesCol: collection(dbLite, `school_${schoolId}_classes`),
    rostersCol: collection(dbLite, `school_${schoolId}_rosters`),
    configsCol: collection(dbLite, `school_${schoolId}_configs`),
    daysCol: collection(dbLite, `school_${schoolId}_days`),
    checkinsCol: collection(dbLite, `school_${schoolId}_checkins`),
    securityRef: doc(dbLite, `school_${schoolId}_security`, 'settings'),
    brandingRef: doc(dbLite, `school_${schoolId}_security`, 'branding'),
    classIndexRef: doc(dbLite, `school_${schoolId}_security`, 'classIndex'),
    pinsCol: collection(dbLite, `school_${schoolId}_pins`),
    specialRulesCol: collection(dbLite, `school_${schoolId}_special_rules`),
    pendingDevicesCol: collection(dbLite, `school_${schoolId}_pending_devices`),
    studentDevicesCol: collection(dbLite, `school_${schoolId}_student_devices`),
    deviceOwnersCol: collection(dbLite, `school_${schoolId}_device_owners`),
    photosCol: collection(dbLite, `school_${schoolId}_photos`),
  };
}

/**
 * Fetch school custom logo from dedicated `branding` doc ONLY when version changed or logo isn't cached locally.
 * Keeps `security/settings` under 1 KB so every student check-in costs 1 read unit instead of 10-20 read units.
 */
async function syncSchoolLogoIfNeeded(
  schoolId: string,
  remoteVersion: string | undefined,
  legacyInlineLogo: unknown
): Promise<void> {
  const cleanVer = typeof remoteVersion === 'string' ? remoteVersion.trim() : '';
  const localVer = sGet<string>(SCHOOL_LOGO_VERSION_KEY, '');
  const localLogo = getSchoolLogo();

  if (cleanVer === 'empty') {
    if (localLogo) setSchoolLogo('');
    if (localVer !== 'empty') sSet(SCHOOL_LOGO_VERSION_KEY, 'empty');
    return;
  }

  if (cleanVer) {
    // Already have this exact logo version cached on this device -> 0 Firestore reads!
    if (localVer === cleanVer && localLogo) {
      return;
    }
    try {
      const cols = getSchoolCollections(schoolId);
      const brandSnap = await getDoc(cols.brandingRef);
      if (brandSnap.exists()) {
        const remoteLogo = String(brandSnap.data()?.schoolLogo || '').trim();
        setSchoolLogo(remoteLogo);
        sSet(SCHOOL_LOGO_VERSION_KEY, cleanVer);
        return;
      }
    } catch (err) {
      logFirestoreIssue('Error fetching school branding logo', err);
    }
  }

  // Backward compatibility: schools that still have legacy inline schoolLogo on security/settings
  if (typeof legacyInlineLogo === 'string' && legacyInlineLogo.trim()) {
    setSchoolLogo(legacyInlineLogo.trim());
  } else if (legacyInlineLogo === '' && !cleanVer && localLogo) {
    setSchoolLogo('');
  }
}

/**
 * Offload any inline base64 images on an AttendanceRecord into the dedicated `photos` collection
 * and store only lightweight `photo-ref://<id>` pointers + short fingerprints on the attendance record.
 * Prevents class day documents and sharded check-ins from bloating with repeated base64 blobs.
 */
async function offloadRecordPhotos(
  lop: string,
  date: string,
  studentId: string,
  record: AttendanceRecord,
  customSchoolId?: string
): Promise<AttendanceRecord> {
  const hasInlineExcuse = isInlinePhotoDataUrl(record.excusePhoto);
  const hasInlineProxy = isInlinePhotoDataUrl(record.proxyPhoto);
  if (!hasInlineExcuse && !hasInlineProxy) {
    return record;
  }

  const next: AttendanceRecord = { ...record };

  if (hasInlineExcuse && record.excusePhoto) {
    const fp = record.excusePhotoFingerprint || getPhotoFingerprint(record.excusePhoto);
    if (fp) next.excusePhotoFingerprint = fp;
    const ref = await uploadSeparatePhoto({
      dataUrl: record.excusePhoto,
      lop,
      date,
      studentId,
      kind: 'excuse',
      customSchoolId,
    });
    if (ref) next.excusePhoto = ref;
  }

  if (hasInlineProxy && record.proxyPhoto) {
    const fp = record.proxyPhotoFingerprint || getPhotoFingerprint(record.proxyPhoto);
    if (fp) next.proxyPhotoFingerprint = fp;
    const ref = await uploadSeparatePhoto({
      dataUrl: record.proxyPhoto,
      lop,
      date,
      studentId,
      kind: 'proxy',
      customSchoolId,
    });
    if (ref) next.proxyPhoto = ref;
  }

  return next;
}

// Realtime Firestore references (Full SDK, used ONLY after probeWatchStreamSupport succeeds)
function getSchoolRealtimeCollections(customSchoolId?: string) {
  const schoolId = customSchoolId || getSchoolId();
  return {
    classesCol: rtCollection(db, `school_${schoolId}_classes`),
    rostersCol: rtCollection(db, `school_${schoolId}_rosters`),
    configsCol: rtCollection(db, `school_${schoolId}_configs`),
    daysCol: rtCollection(db, `school_${schoolId}_days`),
    checkinsCol: rtCollection(db, `school_${schoolId}_checkins`),
    securityRef: rtDoc(db, `school_${schoolId}_security`, 'settings'),
    pinsCol: rtCollection(db, `school_${schoolId}_pins`),
  };
}

interface ShardedCheckinDoc {
  lop: string;
  date: string;
  studentId: string;
  record: AttendanceRecord;
  updatedAt: number;
}

function safeCheckinDocId(slug: string, date: string, studentId: string): string {
  const safeId = encodeURIComponent(studentId.trim()).replace(/\./g, '%2E');
  return `${slug}_${date}__${safeId}`;
}

function mergeDayWithCheckins(baseDay: DayData, checkins: ShardedCheckinDoc[]): DayData {
  if (!checkins || checkins.length === 0) return baseDay;
  const mergedRecords: Record<string, AttendanceRecord> = { ...(baseDay.records || {}) };
  const deletedAtMap = baseDay.deletedAt || {};

  for (const item of checkins) {
    if (!item || !item.studentId || !item.record) continue;
    const sId = item.studentId;
    const deletedTs = deletedAtMap[sId] || 0;
    if (deletedTs >= (item.updatedAt || 0)) {
      continue;
    }

    const existing = mergedRecords[sId];
    if (!existing) {
      mergedRecords[sId] = item.record;
      continue;
    }

    // Student self GPS takes precedence over concurrent BCS proxy_pending
    if (item.record.checkinSource === 'gps' && existing.status === 'proxy_pending') {
      mergedRecords[sId] = item.record;
      continue;
    }

    const existingTs = Math.max(
      existing.lastUpdatedByTeacherAt || 0,
      existing.checkinTime || 0,
      existing.excuseSubmittedAt || 0
    );
    if ((item.updatedAt || 0) >= existingTs) {
      mergedRecords[sId] = item.record;
    }
  }

  return {
    ...baseDay,
    records: mergedRecords,
  };
}

/**
 * When hydrating a student's local day cache from `daysCol`, preserve any locally known
 * sharded records that haven't been deleted by GVCN (since student check-ins now write
 * solely to `checkinsCol` without bloating `daysCol.records`).
 */
function mergeRemoteDayKeepingLocalShards(
  remoteDay: DayData,
  localDay: DayData | null
): DayData {
  const mergedRecords: Record<string, AttendanceRecord> = { ...(remoteDay.records || {}) };
  const deletedAtMap = remoteDay.deletedAt || {};
  if (localDay?.records) {
    Object.entries(localDay.records).forEach(([sId, localRec]) => {
      if (!localRec) return;
      const localTs = Math.max(
        localRec.lastUpdatedByTeacherAt || 0,
        localRec.checkinTime || 0,
        localRec.excuseSubmittedAt || 0
      );
      if ((deletedAtMap[sId] || 0) >= localTs && localTs > 0) {
        return;
      }
      const remoteRec = mergedRecords[sId];
      if (!remoteRec) {
        mergedRecords[sId] = localRec;
      } else {
        const remoteTs = Math.max(
          remoteRec.lastUpdatedByTeacherAt || 0,
          remoteRec.checkinTime || 0,
          remoteRec.excuseSubmittedAt || 0
        );
        if (localTs > remoteTs) {
          mergedRecords[sId] = localRec;
        }
      }
    });
  }
  return {
    ...remoteDay,
    records: mergedRecords,
  };
}

/**
 * For unconsolidated class-days (`hasShardedCheckins === true`), fetch ONLY their
 * specific `checkinsCol` docs, merge them into localStorage, and for strictly past
 * dates auto-consolidate ONCE into `daysCol` (`hasShardedCheckins: false`) so future
 * report/audit loads cost 0 `checkinsCol` reads.
 */
async function consolidateUnmergedDays(
  schoolId: string,
  entries: Array<{ lop: string; slug: string; date: string; baseDay: DayData }>
): Promise<void> {
  if (!entries || entries.length === 0) return;
  const cols = getSchoolCollections(schoolId);
  const todayStr = localDateKey();

  const batchSize = 6;
  for (let i = 0; i < entries.length; i += batchSize) {
    const chunk = entries.slice(i, i + batchSize);
    await Promise.all(
      chunk.map(async (entry) => {
        try {
          const snap = await getDocs(
            query(
              cols.checkinsCol,
              where('lop', '==', entry.lop),
              where('date', '==', entry.date)
            )
          );
          const items: ShardedCheckinDoc[] = [];
          snap.forEach((d) => {
            const item = d.data() as ShardedCheckinDoc;
            if (item && item.studentId && item.record) items.push(item);
          });
          const merged = items.length > 0 ? mergeDayWithCheckins(entry.baseDay, items) : entry.baseDay;
          const expiredChanged = checkAndApplyDebtExpiration(entry.lop, entry.date, merged);
          sSet(`day:${entry.slug}:${entry.date}`, merged);

          // Auto-consolidate strictly past dates into daysCol once so future reports never re-scan checkinsCol
          const baseDate = entry.date.replace(/_extra$/, '');
          if (baseDate < todayStr || expiredChanged) {
            await setDoc(doc(cols.daysCol, `${entry.slug}_${entry.date}`), {
              lop: entry.lop,
              date: entry.date,
              status: merged.status || 'open',
              closedAt: merged.closedAt || null,
              records: merged.records || {},
              deletedAt: merged.deletedAt || {},
              dailyReportSignoff: merged.dailyReportSignoff || null,
              hasShardedCheckins: false,
            }).catch(() => {});
            markedShardedDaysSet.delete(`${schoolId}:${entry.slug}:${entry.date}`);
          }
        } catch (err) {
          logFirestoreIssue(`Error consolidating sharded day ${entry.lop}/${entry.date}`, err);
        }
      })
    );
  }
}

async function updateClassIndexDoc(classNames: string[]): Promise<void> {
  try {
    const cols = getSchoolCollections();
    const sorted = Array.from(new Set(classNames.filter(Boolean))).sort(compareViNumeric);
    await setDoc(cols.classIndexRef, { classNames: sorted }, { merge: true });
    invalidateSyncCache(`classIndex:${getSchoolId()}`);
  } catch (e) {
    logFirestoreIssue('Error updating classIndexRef', e);
  }
}

/**
 * Lightweight fetch of security & school settings (1 read, deduplicated & cached)
 */
export async function syncSchoolSecuritySettings(force = false): Promise<void> {
  const schoolId = getSchoolId();
  return runDeduplicatedSync<void>(
    `security:${schoolId}`,
    async () => {
      try {
        const cols = getSchoolCollections(schoolId);
        const secDoc = await getDoc(cols.securityRef);
        if (secDoc.exists()) {
          const secData = secDoc.data();
          if (secData?.masterPin) {
            sSet(MASTER_PIN_KEY, String(secData.masterPin).trim());
          }
          if (secData?.unionPin) {
            sSet(UNION_PIN_KEY, String(secData.unionPin).trim());
          }
          if (secData?.schoolDisplayName) {
            sSet(SCHOOL_DISPLAY_NAME_KEY, secData.schoolDisplayName);
          }
          await syncSchoolLogoIfNeeded(
            schoolId,
            secData?.schoolLogoVersion as string | undefined,
            secData?.schoolLogo
          );
          if (secData?.maxLateDays !== undefined) {
            sSet(MAX_LATE_DAYS_KEY, Number(secData.maxLateDays));
          } else {
            await setDoc(cols.securityRef, { maxLateDays: DEFAULT_MAX_LATE_DAYS }, { merge: true });
            sSet(MAX_LATE_DAYS_KEY, DEFAULT_MAX_LATE_DAYS);
          }
          if (secData?.shiftSchedules) {
            setSchoolShiftSchedules(secData.shiftSchedules as SchoolShiftSchedules);
          }
          if (secData?.attendanceStart) {
            setSchoolAttendanceStart(secData.attendanceStart as SchoolAttendanceStart);
          }
          if (secData?.defaultGps !== undefined) {
            setSchoolDefaultGps(normalizeSchoolDefaultGps(secData.defaultGps as SchoolDefaultGps));
          }
          if (secData?.bghReportPreset) {
            setBghReportPreset(secData.bghReportPreset as BghReportPreset);
          }
        } else {
          await setDoc(
            cols.securityRef,
            {
              masterPin: DEFAULT_MASTER_PIN,
              maxLateDays: DEFAULT_MAX_LATE_DAYS,
            },
            { merge: true }
          );
          sSet(MASTER_PIN_KEY, DEFAULT_MASTER_PIN);
          sSet(MAX_LATE_DAYS_KEY, DEFAULT_MAX_LATE_DAYS);
        }
      } catch (e) {
        logFirestoreIssue('Error syncing security settings', e);
      }
    },
    () => undefined,
    {
      force,
      persistTtlMs: SECURITY_PERSIST_TTL_MS,
      canUseCache: () =>
        schoolId === 'default' ||
        Boolean(getSchoolLogo()) ||
        sGet<string>(SCHOOL_LOGO_VERSION_KEY, '') === 'empty',
    }
  );
}

/**
 * Fetch the list of classes in 1 read via classIndexRef (auto-migrating from classesCol if missing)
 */
export async function syncClassIndexList(force = false): Promise<string[]> {
  const schoolId = getSchoolId();
  return runDeduplicatedSync<string[]>(
    `classIndex:${schoolId}`,
    async () => {
      try {
        const cols = getSchoolCollections(schoolId);
        const idxSnap = await getDoc(cols.classIndexRef);
        if (idxSnap.exists() && Array.isArray(idxSnap.data()?.classNames)) {
          const list = (idxSnap.data().classNames as string[]).filter(Boolean);
          list.sort(compareViNumeric);
          sSet(ROSTER_LIST_KEY, list);
          reconcileSchoolClassesInLocalStorage(list);
          return list;
        }

        // One-time migration fallback for existing schools
        const classesSnap = await getDocs(cols.classesCol);
        const lopList: string[] = [];
        classesSnap.forEach((d) => {
          const data = d.data();
          if (data && data.lop) {
            lopList.push(data.lop);
          }
        });
        lopList.sort(compareViNumeric);
        sSet(ROSTER_LIST_KEY, lopList);
        reconcileSchoolClassesInLocalStorage(lopList);
        if (lopList.length > 0) {
          await setDoc(cols.classIndexRef, { classNames: lopList }, { merge: true });
        }
        return lopList;
      } catch (e) {
        logFirestoreIssue('Error syncing class index list', e);
        return sGet<string[]>(ROSTER_LIST_KEY, []);
      }
    },
    () => sGet<string[]>(ROSTER_LIST_KEY, []),
    {
      force,
      persistTtlMs: CLASS_INDEX_PERSIST_TTL_MS,
      canUseCache: () => sGet<string[]>(ROSTER_LIST_KEY, []).length > 0,
    }
  );
}

export interface SchoolProbeResult {
  found: boolean;
  resolvedSlug: string;
  displayName: string;
  classCount: number;
}

/**
 * Read-only probe to verify whether a school exists in Firestore (and auto-resolve "truong_" prefix variants)
 * without creating any empty documents for typos.
 */
export async function probeSchoolInFirestore(
  candidateSlug: string
): Promise<SchoolProbeResult> {
  const clean = (candidateSlug || '').trim();
  if (!clean) {
    return { found: false, resolvedSlug: '', displayName: '', classCount: 0 };
  }

  const candidates = Array.from(
    new Set([
      clean,
      clean.startsWith('truong_') ? clean.replace(/^truong_/, '') : `truong_${clean}`,
    ])
  ).filter(Boolean);

  for (const slug of candidates) {
    try {
      const cols = getSchoolCollections(slug);
      const [secSnap, idxSnap] = await Promise.all([
        getDoc(cols.securityRef),
        getDoc(cols.classIndexRef),
      ]);

      let classCount = 0;
      if (idxSnap.exists() && Array.isArray(idxSnap.data()?.classNames)) {
        classCount = (idxSnap.data().classNames as string[]).filter(Boolean).length;
      }

      if (classCount === 0) {
        const classesSnap = await getDocs(cols.classesCol);
        classCount = classesSnap.size;
      }

      const secData = secSnap.exists() ? secSnap.data() : null;
      const displayName = (secData?.schoolDisplayName || '').trim();

      if (classCount > 0 || Boolean(displayName) || secSnap.exists()) {
        return {
          found: true,
          resolvedSlug: slug,
          displayName: displayName || slug.replace(/_/g, ' ').toUpperCase(),
          classCount,
        };
      }
    } catch (e) {
      logFirestoreIssue(`Error probing school in Firestore (${slug})`, e);
    }
  }

  return { found: false, resolvedSlug: clean, displayName: '', classCount: 0 };
}

export type ClassPinSyncResult = 'found' | 'not_found' | 'quota' | 'error';

/**
 * Fetch a single class's PIN (1 read) for TeacherLockScreen
 */
export async function syncFetchClassPin(lop: string, force = false): Promise<ClassPinSyncResult> {
  const clean = (lop || '').trim();
  if (!clean) return 'not_found';
  const schoolId = getSchoolId();
  const slug = lopSlug(clean);

  return runDeduplicatedSync<ClassPinSyncResult>(
    `pin:${schoolId}:${slug}`,
    async () => {
      try {
        const cols = getSchoolCollections(schoolId);
        let pinDoc = await getDoc(doc(cols.pinsCol, slug));
        let resolvedSlug = slug;

        if (!pinDoc.exists()) {
          const upperSlug = lopSlug(clean.toUpperCase());
          if (upperSlug !== slug) {
            const upperDoc = await getDoc(doc(cols.pinsCol, upperSlug));
            if (upperDoc.exists()) {
              pinDoc = upperDoc;
              resolvedSlug = upperSlug;
            }
          }
        }

        if (!pinDoc.exists()) {
          const knownClasses = sGet<string[]>(ROSTER_LIST_KEY, []);
          const matchedClass = Array.isArray(knownClasses)
            ? knownClasses.find((c) => c.trim().toLowerCase() === clean.toLowerCase())
            : undefined;
          if (matchedClass) {
            const matchedSlug = lopSlug(matchedClass);
            if (matchedSlug && matchedSlug !== slug && matchedSlug !== resolvedSlug) {
              const matchedDoc = await getDoc(doc(cols.pinsCol, matchedSlug));
              if (matchedDoc.exists()) {
                pinDoc = matchedDoc;
                resolvedSlug = matchedSlug;
              }
            }
          }
        }

        const rawPin = pinDoc.exists() ? pinDoc.data()?.pin : undefined;
        if (rawPin !== undefined && rawPin !== null && String(rawPin).trim() !== '') {
          const normalizedPin = String(rawPin).trim();
          sSet('classPin:' + resolvedSlug, normalizedPin);
          if (resolvedSlug !== slug) {
            sSet('classPin:' + slug, normalizedPin);
          }
          return 'found';
        }
        return 'not_found';
      } catch (e) {
        logFirestoreIssue('Error fetching class pin', e);
        return isQuotaExceededError(e) ? 'quota' : 'error';
      }
    },
    () => (sGet<string | number | null>('classPin:' + slug, null) ? 'found' : 'not_found'),
    { force }
  );
}

/**
 * Fetch only 1 class's roster, config, and today's lightweight day status for StudentView (~1-3 reads).
 * - Roster (~6KB) is cached in localStorage for 24 hours across reloads.
 * - Valid GPS config (<1KB) is cached in localStorage for 6 hours across reloads.
 * - Extra session doc is fetched ONLY when the class actually has `enableExtraShift === true`.
 * - Never caches an unconfigured/missing class config so phones immediately pick up GVCN/BGH saves.
 */
export async function syncStudentClassData(lop: string, force = false): Promise<void> {
  const clean = resolveCanonicalLop(lop);
  if (!clean) return;
  const schoolId = getSchoolId();
  const slug = lopSlug(clean);
  const rawSlug = lopSlug((lop || '').trim());
  const today = localDateKey();
  const rosterCacheKey = `studentClassRoster:${schoolId}:${slug}`;
  const staticCacheKey = `studentClassMeta:${schoolId}:${slug}`;
  const dayCacheKey = `studentClass:${schoolId}:${slug}:${today}`;

  const localRoster = sGet<Student[]>('roster:' + slug, []);
  const localCfg = getClassConfig(clean);
  const hasLocalRoster = Array.isArray(localRoster) && localRoster.length > 0;
  const hasLocalConfig = Boolean(localCfg && (localCfg.lat !== 0 || localCfg.enableExtraShift));
  const hasLocalValidStatic = hasLocalRoster && hasLocalConfig;

  const now = Date.now();
  const rosterFresh =
    !force &&
    hasLocalRoster &&
    now - getPersistedSyncAt(rosterCacheKey) < STUDENT_ROSTER_PERSIST_TTL_MS;
  const configFresh =
    !force &&
    hasLocalConfig &&
    now - getPersistedSyncAt(staticCacheKey) < STUDENT_STATIC_PERSIST_TTL_MS;

  return runDeduplicatedSync<void>(
    dayCacheKey,
    async () => {
      let hasValidConfig = hasLocalValidStatic;
      try {
        const cols = getSchoolCollections(schoolId);
        let resolvedSlug = slug;
        let effectiveCfg: ClassConfig | null = localCfg;

        const applyRemoteDayDoc = (
          targetSlug: string,
          dateKey: string,
          snap: Awaited<ReturnType<typeof getDoc>>
        ) => {
          const storageKey = `day:${targetSlug}:${dateKey}`;
          const prevLocal = sGet<DayData | null>(storageKey, null);
          if (snap.exists()) {
            const data = snap.data() as Record<string, any>;
            if (data.hasShardedCheckins === true) {
              markedShardedDaysSet.add(`${schoolId}:${targetSlug}:${dateKey}`);
            }
            const remoteDay: DayData = {
              status: data.status || 'open',
              closedAt: data.closedAt || undefined,
              records: data.records || {},
              deletedAt: data.deletedAt || undefined,
              dailyReportSignoff: data.dailyReportSignoff || undefined,
            };
            const merged = mergeRemoteDayKeepingLocalShards(remoteDay, prevLocal);
            sSet(storageKey, merged);
            if (targetSlug !== slug) sSet(`day:${slug}:${dateKey}`, merged);
          } else if (!prevLocal || Object.keys(prevLocal.records || {}).length === 0) {
            sRemove(storageKey);
            if (targetSlug !== slug) sRemove(`day:${slug}:${dateKey}`);
          }
        };

        if (!rosterFresh || !configFresh) {
          // Build candidate class slugs (canonical, raw, uppercase, and known classIndex case-insensitive match)
          const candidateSlugs: string[] = [slug];
          if (rawSlug && !candidateSlugs.includes(rawSlug)) {
            candidateSlugs.push(rawSlug);
          }
          const upperSlug = lopSlug(clean.toUpperCase());
          if (upperSlug && !candidateSlugs.includes(upperSlug)) {
            candidateSlugs.push(upperSlug);
          }
          const knownClasses = sGet<string[]>(ROSTER_LIST_KEY, []);
          const matchedClass = Array.isArray(knownClasses)
            ? knownClasses.find((c) => c.trim().toLowerCase() === clean.toLowerCase())
            : undefined;
          if (matchedClass) {
            const matchedSlug = lopSlug(matchedClass);
            if (matchedSlug && !candidateSlugs.includes(matchedSlug)) {
              candidateSlugs.push(matchedSlug);
            }
          }

          let [rosterDoc, configDoc, dayDoc] = await Promise.all([
            rosterFresh ? Promise.resolve(null) : getDoc(doc(cols.rostersCol, slug)),
            configFresh ? Promise.resolve(null) : getDoc(doc(cols.configsCol, slug)),
            getDoc(doc(cols.daysCol, `${slug}_${today}`)),
          ]);

          // Fallback to alternate casing slugs if primary config or roster doc was not found
          const missingRoster = !rosterFresh && (!rosterDoc || !rosterDoc.exists());
          const missingConfig = !configFresh && (!configDoc || !configDoc.exists());
          if (missingRoster || missingConfig) {
            for (const altSlug of candidateSlugs.slice(1)) {
              const [altRoster, altConfig] = await Promise.all([
                missingRoster ? getDoc(doc(cols.rostersCol, altSlug)) : Promise.resolve(rosterDoc),
                missingConfig ? getDoc(doc(cols.configsCol, altSlug)) : Promise.resolve(configDoc),
              ]);
              if (altConfig?.exists() || altRoster?.exists()) {
                resolvedSlug = altSlug;
                if (missingRoster && altRoster?.exists()) rosterDoc = altRoster;
                if (missingConfig && altConfig?.exists()) configDoc = altConfig;
                if (!dayDoc.exists()) {
                  dayDoc = await getDoc(doc(cols.daysCol, `${altSlug}_${today}`));
                }
                break;
              }
            }
          }

          let rosterReady = rosterFresh && hasLocalRoster;
          if (rosterDoc && rosterDoc.exists() && rosterDoc.data().students) {
            const students = rosterDoc.data().students;
            rosterReady = Array.isArray(students) && students.length > 0;
            sSet('roster:' + resolvedSlug, students);
            if (resolvedSlug !== slug) sSet('roster:' + slug, students);
            if (rawSlug && rawSlug !== resolvedSlug && rawSlug !== slug) sSet('roster:' + rawSlug, students);
            if (rosterReady) {
              setPersistedSyncAt(rosterCacheKey, Date.now(), true);
            }
          }
          let configReady = configFresh && hasLocalConfig;
          if (configDoc && configDoc.exists() && configDoc.data().config) {
            const cfg = configDoc.data().config as ClassConfig;
            effectiveCfg = cfg;
            sSet('classConfig:' + resolvedSlug, cfg);
            if (resolvedSlug !== slug) sSet('classConfig:' + slug, cfg);
            if (rawSlug && rawSlug !== resolvedSlug && rawSlug !== slug) sSet('classConfig:' + rawSlug, cfg);
            if (cfg && (cfg.lat !== 0 || cfg.enableExtraShift)) {
              configReady = true;
              setPersistedSyncAt(staticCacheKey, Date.now(), true);
            }
          }

          hasValidConfig = rosterReady && configReady;
          applyRemoteDayDoc(resolvedSlug, today, dayDoc);
        } else {
          // Static metadata is fresh in localStorage: read ONLY today's tiny day stub (1 read unit!)
          const dayDoc = await getDoc(doc(cols.daysCol, `${slug}_${today}`));
          applyRemoteDayDoc(slug, today, dayDoc);
        }

        // Only fetch extra session doc if this class actually enables extra shift (saves 1,700 reads/day!)
        if (effectiveCfg?.enableExtraShift) {
          const extraDayDoc = await getDoc(doc(cols.daysCol, `${resolvedSlug}_${today}_extra`));
          applyRemoteDayDoc(resolvedSlug, `${today}_extra`, extraDayDoc);
        }
      } catch (e) {
        logFirestoreIssue('Error syncing student class data', e);
      } finally {
        // Never lock out retries if config wasn't found yet (e.g. GVCN just saved it moments later)
        if (!hasValidConfig) {
          queueMicrotask(() => {
            lastSuccessSyncAtMap.delete(dayCacheKey);
            clearPersistedSyncAt(dayCacheKey);
          });
        }
      }
    },
    () => undefined,
    { force, persistTtlMs: STUDENT_DAY_PERSIST_TTL_MS, canUseCache: () => hasLocalValidStatic }
  );
}

/**
 * Ultra-lightweight bootstrap for Student Role (avoids downloading all 40 classes / 1,700 students!).
 * - When `preferredLop` is present (100% of class QR codes), skips `syncClassIndexList()` completely!
 * - With long-term persistent TTL caching, repeat opens cost 0-1 read units.
 */
export async function syncStudentBootstrap(preferredLop?: string): Promise<void> {
  await syncSchoolSecuritySettings();
  const cleanPreferred = (preferredLop || '').trim();
  let target = cleanPreferred;

  if (cleanPreferred) {
    const existingList = sGet<string[]>(ROSTER_LIST_KEY, []);
    const matchedLocal = existingList.find((l) => l.toLowerCase() === cleanPreferred.toLowerCase());
    if (matchedLocal) {
      target = matchedLocal;
    } else if (existingList.length === 0) {
      sSet(ROSTER_LIST_KEY, [cleanPreferred]);
    }
  } else {
    const list = await syncClassIndexList();
    target = list[0] || '';
  }

  if (target) {
    await syncStudentClassData(target);
  }
}

/**
 * Fetch ONLY this specific student's TODAY sharded check-in doc (1 single getDoc = 1 read unit!).
 * Replaces scanning 30 historical check-in docs on every page open (saves ~35,000-45,000 reads/day for 1,700 HS).
 */
export async function syncStudentTodayCheckin(
  lop: string,
  studentId: string,
  force = false
): Promise<void> {
  const cleanLop = resolveCanonicalLop(lop);
  const cleanId = (studentId || '').trim();
  if (!cleanLop || !cleanId) return;
  const schoolId = getSchoolId();
  const slug = lopSlug(cleanLop);
  const today = localDateKey();

  return runDeduplicatedSync<void>(
    `studentToday:${schoolId}:${slug}:${cleanId.toLowerCase()}:${today}`,
    async () => {
      try {
        const cols = getSchoolCollections(schoolId);
        const cfg = getClassConfig(cleanLop);
        const mainRef = doc(cols.checkinsCol, safeCheckinDocId(slug, today, cleanId));
        const extraRef = cfg?.enableExtraShift
          ? doc(cols.checkinsCol, safeCheckinDocId(slug, `${today}_extra`, cleanId))
          : null;

        const [mainSnap, extraSnap] = await Promise.all([
          getDoc(mainRef),
          extraRef ? getDoc(extraRef) : Promise.resolve(null),
        ]);

        const applyShard = (
          dateKey: string,
          snap: Awaited<ReturnType<typeof getDoc>> | null
        ) => {
          if (!snap || !snap.exists()) return;
          const item = snap.data() as ShardedCheckinDoc;
          if (!item || !item.record) return;
          const storageKey = `day:${slug}:${dateKey}`;
          const baseDay = sGet<DayData>(storageKey, { status: 'open', records: {} });
          const merged = mergeDayWithCheckins(baseDay, [item]);
          sSet(storageKey, merged);
        };

        applyShard(today, mainSnap);
        applyShard(`${today}_extra`, extraSnap);
      } catch (e) {
        logFirestoreIssue('Error syncing student today checkin', e);
      }
    },
    () => undefined,
    { force, persistTtlMs: STUDENT_SELF_TODAY_PERSIST_TTL_MS }
  );
}

/**
 * On-demand fetch of a student's historical sharded check-in/excuse docs (for excuse history & debt papers).
 * Called ONLY when the student submits an excuse or explicitly clicks "Tải lịch sử duyệt đơn",
 * never automatically on page open.
 */
export async function syncStudentSelfCheckins(lop: string, studentId: string, force = false): Promise<void> {
  const cleanLop = resolveCanonicalLop(lop);
  const cleanId = (studentId || '').trim();
  if (!cleanLop || !cleanId) return;
  const schoolId = getSchoolId();
  const slug = lopSlug(cleanLop);

  return runDeduplicatedSync<void>(
    `studentSelf:${schoolId}:${slug}:${cleanId.toLowerCase()}`,
    async () => {
      try {
        const cols = getSchoolCollections(schoolId);
        const q = query(
          cols.checkinsCol,
          where('lop', '==', cleanLop),
          where('studentId', '==', cleanId),
          limit(20)
        );
        const snap = await getDocs(q);
        snap.forEach((d) => {
          const item = d.data() as ShardedCheckinDoc;
          if (!item || !item.date || !item.record) return;
          const key = `day:${slug}:${item.date}`;
          const baseDay = sGet<DayData>(key, { status: 'open', records: {} });
          const merged = mergeDayWithCheckins(baseDay, [item]);
          if (checkAndApplyDebtExpiration(cleanLop, item.date, merged)) {
            void syncSaveSingleStudentRecord(cleanLop, item.date, cleanId, merged.records[cleanId]);
          } else {
            sSet(key, merged);
          }
        });
      } catch (e) {
        logFirestoreIssue('Error syncing student self checkins', e);
      }
    },
    () => undefined,
    { force, persistTtlMs: STUDENT_HISTORY_PERSIST_TTL_MS }
  );
}

/**
 * Sync data scoped strictly to 1 class for TeacherView.
 * - Default (`includeHistory = false`): loads ONLY today's day doc(s) + today's check-ins (~6-10 reads)
 *   instead of scanning the entire school year's check-ins on every teacher login!
 * - `includeHistory = true` (used when opening ReportsModal): loads all `daysCol` docs for the class
 *   (already consolidated) + today's `checkinsCol`, cached for 3 minutes.
 */
export async function syncTeacherClassContext(
  lop: string,
  force = false,
  options?: { includeHistory?: boolean; skipTodayAttendance?: boolean }
): Promise<void> {
  const rawClean = (lop || '').trim();
  if (!rawClean) return;
  const schoolId = getSchoolId();
  const includeHistory = Boolean(options?.includeHistory);
  const skipTodayAttendance = Boolean(options?.skipTodayAttendance) && !includeHistory;

  // Sync class index first so canonical casing is always resolved before querying
  await syncSchoolSecuritySettings(force);
  await syncClassIndexList(force);
  const clean = resolveCanonicalLop(rawClean);
  const slug = lopSlug(clean);
  const today = localDateKey();
  const todaySessionDates = [today, `${today}_extra`];

  const cacheKey = includeHistory
    ? `teacherClassHistory:${schoolId}:${slug}`
    : skipTodayAttendance
    ? `teacherClassMeta:${schoolId}:${slug}`
    : `teacherClass:${schoolId}:${slug}:${today}`;

  return runDeduplicatedSync<void>(
    cacheKey,
    async () => {
      try {
        const cols = getSchoolCollections(schoolId);

        const [classDoc, rosterDoc, configDoc, pinDoc, todayCheckinsSnap] = await Promise.all([
          getDoc(doc(cols.classesCol, slug)),
          getDoc(doc(cols.rostersCol, slug)),
          getDoc(doc(cols.configsCol, slug)),
          getDoc(doc(cols.pinsCol, slug)),
          skipTodayAttendance
            ? Promise.resolve(null)
            : getDocs(
                query(
                  cols.checkinsCol,
                  where('lop', '==', clean),
                  where('date', 'in', todaySessionDates)
                )
              ),
        ]);

        if (classDoc.exists() && Array.isArray(classDoc.data()?.logs)) {
          setClassLogs(clean, classDoc.data().logs);
        } else {
          setClassLogs(clean, []);
        }
        if (rosterDoc.exists() && rosterDoc.data().students) {
          sSet('roster:' + slug, rosterDoc.data().students);
        }
        let classCfg: ClassConfig | null = null;
        if (configDoc.exists() && configDoc.data().config) {
          classCfg = configDoc.data().config as ClassConfig;
          sSet('classConfig:' + slug, classCfg);
        }
        if (configDoc.exists() && configDoc.data().reportConfirmations) {
          sSet('reportConfirmations:' + slug, configDoc.data().reportConfirmations);
        }
        if (pinDoc.exists() && pinDoc.data().pin !== undefined && pinDoc.data().pin !== null) {
          const normPin = String(pinDoc.data().pin).trim();
          if (normPin) sSet('classPin:' + slug, normPin);
        }

        const checkinsByDate: Record<string, ShardedCheckinDoc[]> = {};
        if (todayCheckinsSnap) {
          todayCheckinsSnap.forEach((d) => {
            const item = d.data() as ShardedCheckinDoc;
            if (item && item.date) {
              if (!checkinsByDate[item.date]) checkinsByDate[item.date] = [];
              checkinsByDate[item.date].push(item);
            }
          });
        }

        if (includeHistory) {
          const daysSnap = await getDocs(query(cols.daysCol, where('lop', '==', clean)));
          const validDates = new Set<string>();
          const seenDates = new Set<string>();
          const unconsolidatedToMerge: Array<{
            lop: string;
            slug: string;
            date: string;
            baseDay: DayData;
          }> = [];

          daysSnap.forEach((d) => {
            const data = d.data();
            if (data && data.date) {
              seenDates.add(data.date);
              validDates.add(data.date);
              const baseDay: DayData = {
                status: data.status || 'open',
                closedAt: data.closedAt || undefined,
                records: data.records || {},
                deletedAt: data.deletedAt || undefined,
                dailyReportSignoff: data.dailyReportSignoff || undefined,
              };
              const isTodaySession = todaySessionDates.includes(data.date);
              if (data.hasShardedCheckins === true && !isTodaySession) {
                unconsolidatedToMerge.push({ lop: clean, slug, date: data.date, baseDay });
              }
              const merged = mergeDayWithCheckins(baseDay, checkinsByDate[data.date] || []);
              if (checkAndApplyDebtExpiration(clean, data.date, merged)) {
                void syncSaveDayData(clean, data.date, merged);
              } else {
                sSet(`day:${slug}:${data.date}`, merged);
              }
            }
          });

          Object.entries(checkinsByDate).forEach(([dateStr, items]) => {
            if (!seenDates.has(dateStr)) {
              validDates.add(dateStr);
              const merged = mergeDayWithCheckins({ status: 'open', records: {} }, items);
              if (checkAndApplyDebtExpiration(clean, dateStr, merged)) {
                void syncSaveDayData(clean, dateStr, merged);
              } else {
                sSet(`day:${slug}:${dateStr}`, merged);
              }
            }
          });

          if (unconsolidatedToMerge.length > 0) {
            await consolidateUnmergedDays(schoolId, unconsolidatedToMerge);
          }

          reconcileClassDaysInLocalStorage(clean, validDates);
        } else if (!skipTodayAttendance) {
          // Today-only lightweight sync: fetch just today (and today_extra if enabled)
          const mainDaySnap = await getDoc(doc(cols.daysCol, `${slug}_${today}`));
          const extraDaySnap = classCfg?.enableExtraShift
            ? await getDoc(doc(cols.daysCol, `${slug}_${today}_extra`))
            : null;

          const hydrateSingleDate = (
            dateKey: string,
            snap: Awaited<ReturnType<typeof getDoc>> | null
          ) => {
            const items = checkinsByDate[dateKey] || [];
            if (snap && snap.exists()) {
              const data = snap.data() as Record<string, any>;
              const baseDay: DayData = {
                status: data.status || 'open',
                closedAt: data.closedAt || undefined,
                records: data.records || {},
                deletedAt: data.deletedAt || undefined,
                dailyReportSignoff: data.dailyReportSignoff || undefined,
              };
              const merged = mergeDayWithCheckins(baseDay, items);
              if (checkAndApplyDebtExpiration(clean, dateKey, merged)) {
                void syncSaveDayData(clean, dateKey, merged);
              } else {
                sSet(`day:${slug}:${dateKey}`, merged);
              }
            } else if (items.length > 0) {
              const merged = mergeDayWithCheckins({ status: 'open', records: {} }, items);
              sSet(`day:${slug}:${dateKey}`, merged);
            } else {
              sRemove(`day:${slug}:${dateKey}`);
            }
          };

          hydrateSingleDate(today, mainDaySnap);
          if (extraDaySnap) {
            hydrateSingleDate(`${today}_extra`, extraDaySnap);
          }
        }

        await Promise.all([
          syncGetSpecialRules(),
          syncGetPendingDevices(),
          syncGetClassDeviceBindings(clean),
        ]);
      } catch (e) {
        logFirestoreIssue('Error syncing teacher class context', e);
      }
    },
    () => undefined,
    {
      force,
      ttlMs: includeHistory
        ? REPORT_HISTORY_TTL_MS
        : skipTodayAttendance
        ? STAFF_STATIC_CACHE_TTL_MS
        : READ_SYNC_TTL_MS,
    }
  );
}

/**
 * Fetch all pending device requests
 */
export async function syncGetPendingDevices(): Promise<PendingDeviceRequest[]> {
  if (isInQuotaCooldown()) {
    return sGet<PendingDeviceRequest[]>('pendingDevices', []);
  }
  try {
    const cols = getSchoolCollections();
    const snap = await getDocs(cols.pendingDevicesCol);
    const requests: PendingDeviceRequest[] = [];
    snap.forEach((d) => {
      requests.push(d.data() as PendingDeviceRequest);
    });
    sSet('pendingDevices', requests);
    return requests;
  } catch (e) {
    logFirestoreIssue('Error fetching pending devices', e);
    return sGet<PendingDeviceRequest[]>('pendingDevices', []);
  }
}

/**
 * Save a pending device request
 */
export async function syncSavePendingDevice(req: PendingDeviceRequest): Promise<void> {
  try {
    const cols = getSchoolCollections();
    await setDoc(doc(cols.pendingDevicesCol, req.id), req);
    const list = sGet<PendingDeviceRequest[]>('pendingDevices', []);
    if (!list.some((r) => r.id === req.id)) {
      list.push(req);
      sSet('pendingDevices', list);
    }
  } catch (e) {
    logFirestoreIssue('Error saving pending device request', e);
  }
}

/**
 * Delete a pending device request (approve or reject)
 */
function dispatchStorageUpdated(key?: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('app_storage_updated', { detail: { key } }));
  }
}

export async function syncDeletePendingDevice(id: string): Promise<void> {
  try {
    const cols = getSchoolCollections();
    await deleteDoc(doc(cols.pendingDevicesCol, id));
    const list = sGet<PendingDeviceRequest[]>('pendingDevices', []);
    const filtered = list.filter((r) => r.id !== id);
    sSet('pendingDevices', filtered);
    dispatchStorageUpdated('pendingDevices');
  } catch (e) {
    logFirestoreIssue('Error deleting pending device request', e);
  }
}

function safeStudentDeviceDocId(lop: string, studentId: string): string {
  const safeId = encodeURIComponent(studentId.trim().toLowerCase()).replace(/\./g, '%2E');
  return `${lopSlug(lop)}__${safeId}`;
}

function safeDeviceOwnerDocId(fingerprint: string): string {
  const cleanFp = encodeURIComponent(fingerprint.trim()).replace(/\./g, '%2E');
  return `fp_${cleanFp}`;
}

interface DeviceOwnerRecord {
  fingerprint: string;
  lop: string;
  studentId: string;
  studentName: string;
  boundAt: number;
  lastSeenAt: number;
}

export type DeviceVerifyResult =
  | { ok: true; status: 'matched'; binding: StudentDeviceBinding }
  | { ok: true; status: 'first_bind' }
  | {
      ok: false;
      status: 'device_owned_by_other';
      ownerLop: string;
      ownerStudentId: string;
      ownerStudentName: string;
    }
  | {
      ok: false;
      status: 'student_bound_other_device';
      existingBinding: StudentDeviceBinding;
    };

/**
 * Kiểm tra khóa 2 chiều 1 máy ↔ 1 học sinh trên Firestore (chỉ tốn 2 lần đọc doc đơn):
 * - Chiều 1: Học sinh đã khóa với máy gốc khác → chặn (chống mượn máy / tab ẩn danh / đổi trình duyệt)
 * - Chiều 2: Thiết bị hiện tại đang khóa cho học sinh khác → chặn (chống hôm nay của A, hôm sau bấm cho B)
 */
export async function syncVerifyStudentDevice(params: {
  lop: string;
  studentId: string;
  fingerprint: string;
  force?: boolean;
}): Promise<DeviceVerifyResult> {
  const schoolId = getSchoolId();
  const lop = resolveCanonicalLop(params.lop);
  const { studentId, fingerprint, force } = params;
  const cleanId = studentId.trim();
  const cleanIdLower = cleanId.toLowerCase();
  const lopLower = lop.trim().toLowerCase();
  const studentDocId = safeStudentDeviceDocId(lop, cleanId);
  const deviceDocId = safeDeviceOwnerDocId(fingerprint);
  const localBindingKey = `studentDeviceBinding:${studentDocId}`;
  const localOwnerKey = `deviceOwner:${deviceDocId}`;
  const matchCacheKey = `deviceMatch:${schoolId}:${studentDocId}:${deviceDocId}`;

  const evaluatePair = (
    studentBinding: StudentDeviceBinding | null,
    deviceOwner: DeviceOwnerRecord | null
  ): DeviceVerifyResult => {
    // Chiều 2: Máy này đang thuộc về học sinh KHÁC
    if (
      deviceOwner &&
      (deviceOwner.lop.trim().toLowerCase() !== lopLower ||
        deviceOwner.studentId.trim().toLowerCase() !== cleanIdLower)
    ) {
      return {
        ok: false,
        status: 'device_owned_by_other',
        ownerLop: deviceOwner.lop,
        ownerStudentId: deviceOwner.studentId,
        ownerStudentName: deviceOwner.studentName || deviceOwner.studentId,
      };
    }

    // Chiều 1: Học sinh này đã khóa cố định với máy gốc khác
    if (studentBinding && studentBinding.fingerprint && studentBinding.fingerprint !== fingerprint) {
      return {
        ok: false,
        status: 'student_bound_other_device',
        existingBinding: studentBinding,
      };
    }

    if (studentBinding && studentBinding.fingerprint === fingerprint) {
      return { ok: true, status: 'matched', binding: studentBinding };
    }

    return { ok: true, status: 'first_bind' };
  };

  // Fast-path: reuse a recently verified 1-1 MATCHED binding (60 min) so opening + pressing Check-in
  // doesn't double-read Firestore (saves ~3,400-6,800 reads/day). Failures are NEVER cached.
  if (!force) {
    const lastMatchedAt = getPersistedSyncAt(matchCacheKey);
    if (lastMatchedAt > 0 && Date.now() - lastMatchedAt < DEVICE_MATCH_CACHE_TTL_MS) {
      const cachedBinding = sGet<StudentDeviceBinding | null>(localBindingKey, null);
      const cachedOwner = sGet<DeviceOwnerRecord | null>(localOwnerKey, null);
      const fastRes = evaluatePair(cachedBinding, cachedOwner);
      if (fastRes.status === 'matched') {
        return fastRes;
      }
    }
  }

  if (isInQuotaCooldown()) {
    const cachedBinding = sGet<StudentDeviceBinding | null>(localBindingKey, null);
    const cachedOwner = sGet<DeviceOwnerRecord | null>(localOwnerKey, null);
    return evaluatePair(cachedBinding, cachedOwner);
  }

  try {
    const cols = getSchoolCollections(schoolId);
    const [studentSnap, ownerSnap] = await Promise.all([
      getDoc(doc(cols.studentDevicesCol, studentDocId)),
      getDoc(doc(cols.deviceOwnersCol, deviceDocId)),
    ]);

    const studentBinding = studentSnap.exists()
      ? (studentSnap.data() as StudentDeviceBinding)
      : null;
    let deviceOwner = ownerSnap.exists() ? (ownerSnap.data() as DeviceOwnerRecord) : null;

    // Xác minh pointer deviceOwner không bị cũ nếu chủ cũ đã được GVCN gỡ/đổi máy
    if (
      deviceOwner &&
      (deviceOwner.lop.trim().toLowerCase() !== lopLower ||
        deviceOwner.studentId.trim().toLowerCase() !== cleanIdLower)
    ) {
      try {
        const ownerStudentDocId = safeStudentDeviceDocId(deviceOwner.lop, deviceOwner.studentId);
        const ownerStudentSnap = await getDoc(doc(cols.studentDevicesCol, ownerStudentDocId));
        const ownerStudentBinding = ownerStudentSnap.exists()
          ? (ownerStudentSnap.data() as StudentDeviceBinding)
          : null;
        if (!ownerStudentBinding || ownerStudentBinding.fingerprint !== fingerprint) {
          // Pointer cũ còn sót — tự dọn để tránh khóa nhầm
          deviceOwner = null;
          deleteDoc(doc(cols.deviceOwnersCol, deviceDocId)).catch(() => {});
        }
      } catch {
        // Giữ nguyên deviceOwner để đảm bảo an toàn
      }
    }

    // Cập nhật / dọn cache local khớp 100% với Cloud (kể cả khi GVCN vừa gỡ khóa trên máy khác)
    if (studentBinding) sSet(localBindingKey, studentBinding);
    else sRemove(localBindingKey);

    if (deviceOwner) sSet(localOwnerKey, deviceOwner);
    else sRemove(localOwnerKey);

    const evaluated = evaluatePair(studentBinding, deviceOwner);
    if (evaluated.status === 'matched') {
      setPersistedSyncAt(matchCacheKey, Date.now(), true);
    } else {
      clearPersistedSyncAt(`deviceMatch:${schoolId}:${studentDocId}`);
    }
    return evaluated;
  } catch (e) {
    logFirestoreIssue('Error verifying 1-1 student device binding', e);
    const cachedBinding = sGet<StudentDeviceBinding | null>(localBindingKey, null);
    const cachedOwner = sGet<DeviceOwnerRecord | null>(localOwnerKey, null);
    return evaluatePair(cachedBinding, cachedOwner);
  }
}

/**
 * Lưu cố định liên kết 1 máy ↔ 1 học sinh sau lần điểm danh hợp lệ đầu tiên
 */
export async function syncCommitStudentDeviceBinding(params: {
  lop: string;
  studentId: string;
  studentName: string;
  fingerprint: string;
  deviceLabel?: string;
}): Promise<void> {
  const schoolId = getSchoolId();
  const lop = resolveCanonicalLop(params.lop);
  const { studentId, studentName, fingerprint, deviceLabel } = params;
  const cleanId = studentId.trim();
  const now = Date.now();
  const studentDocId = safeStudentDeviceDocId(lop, cleanId);
  const deviceDocId = safeDeviceOwnerDocId(fingerprint);

  const binding: StudentDeviceBinding = {
    lop,
    studentId: cleanId,
    studentName: studentName.trim() || cleanId,
    fingerprint,
    deviceLabel: deviceLabel || 'Thiết bị web',
    boundAt: now,
    lastSeenAt: now,
    changeCount: 0,
    approvedByTeacher: false,
  };

  const ownerRec: DeviceOwnerRecord = {
    fingerprint,
    lop,
    studentId: cleanId,
    studentName: studentName.trim() || cleanId,
    boundAt: now,
    lastSeenAt: now,
  };

  sSet(`studentDeviceBinding:${studentDocId}`, binding);
  sSet(`deviceOwner:${deviceDocId}`, ownerRec);
  setPersistedSyncAt(`deviceMatch:${schoolId}:${studentDocId}:${deviceDocId}`, now, true);

  const classMap = getClassDeviceBindings(lop);
  classMap[cleanId.toLowerCase()] = binding;
  setClassDeviceBindings(lop, classMap);

  try {
    const cols = getSchoolCollections(schoolId);
    const batch = writeBatch(dbLite);
    batch.set(doc(cols.studentDevicesCol, studentDocId), binding);
    batch.set(doc(cols.deviceOwnersCol, deviceDocId), ownerRec);
    await batch.commit();
  } catch (e) {
    logFirestoreIssue('Error committing 1-1 student device binding', e);
  }
}

/**
 * Tải danh sách thiết bị đã khóa của 1 lớp (cho giao diện GVCN)
 */
export async function syncGetClassDeviceBindings(
  lop: string
): Promise<Record<string, StudentDeviceBinding>> {
  const canonicalLop = resolveCanonicalLop(lop);
  if (!canonicalLop) return {};
  if (isInQuotaCooldown()) {
    return getClassDeviceBindings(canonicalLop);
  }
  try {
    const cols = getSchoolCollections();
    const q = query(cols.studentDevicesCol, where('lop', '==', canonicalLop));
    const snap = await getDocs(q);
    const map: Record<string, StudentDeviceBinding> = {};
    snap.forEach((d) => {
      const data = d.data() as StudentDeviceBinding;
      if (data?.studentId) {
        map[data.studentId.trim().toLowerCase()] = data;
      }
    });
    setClassDeviceBindings(canonicalLop, map);
    return map;
  } catch (e) {
    logFirestoreIssue('Error fetching class device bindings', e);
    return getClassDeviceBindings(canonicalLop);
  }
}

/**
 * GVCN duyệt yêu cầu đổi máy: chuyển khóa sang máy mới & tự động hủy hiệu lực máy cũ
 */
export async function syncApproveDeviceChange(
  req: PendingDeviceRequest,
  fallbackLop?: string
): Promise<{ ok: boolean; message?: string }> {
  const lop = (req.lop || fallbackLop || '').trim();
  const cleanId = req.studentId.trim();
  const cleanIdLower = cleanId.toLowerCase();
  if (!lop || !cleanId || !req.fingerprint) {
    return { ok: false, message: 'Thiếu thông tin lớp hoặc mã thiết bị để duyệt đổi máy.' };
  }

  try {
    const cols = getSchoolCollections();
    const studentDocId = safeStudentDeviceDocId(lop, cleanId);
    const newDeviceDocId = safeDeviceOwnerDocId(req.fingerprint);

    const [oldStudentSnap, newOwnerSnap] = await Promise.all([
      getDoc(doc(cols.studentDevicesCol, studentDocId)),
      getDoc(doc(cols.deviceOwnersCol, newDeviceDocId)),
    ]);

    // Kiểm tra máy mới có đang thuộc về học sinh khác không
    if (newOwnerSnap.exists()) {
      const ownerData = newOwnerSnap.data() as DeviceOwnerRecord;
      if (ownerData.lop !== lop || ownerData.studentId.trim().toLowerCase() !== cleanIdLower) {
        const ownerStudentSnap = await getDoc(
          doc(cols.studentDevicesCol, safeStudentDeviceDocId(ownerData.lop, ownerData.studentId))
        );
        const ownerStillBound =
          ownerStudentSnap.exists() &&
          (ownerStudentSnap.data() as StudentDeviceBinding).fingerprint === req.fingerprint;
        if (ownerStillBound) {
          return {
            ok: false,
            message: `Thiết bị này hiện đang khóa cho học sinh ${ownerData.studentName} (${ownerData.studentId} - Lớp ${ownerData.lop}). Vui lòng gỡ khóa máy cho học sinh đó trước khi duyệt!`,
          };
        }
      }
    }

    const oldBinding = oldStudentSnap.exists()
      ? (oldStudentSnap.data() as StudentDeviceBinding)
      : null;
    const now = Date.now();
    const nextChangeCount = (oldBinding?.changeCount || 0) + 1;

    const newBinding: StudentDeviceBinding = {
      lop,
      studentId: cleanId,
      studentName: req.studentName || oldBinding?.studentName || cleanId,
      fingerprint: req.fingerprint,
      deviceLabel: req.deviceLabel || 'Thiết bị mới (GVCN duyệt)',
      boundAt: now,
      lastSeenAt: now,
      changeCount: nextChangeCount,
      approvedByTeacher: true,
    };

    const newOwner: DeviceOwnerRecord = {
      fingerprint: req.fingerprint,
      lop,
      studentId: cleanId,
      studentName: newBinding.studentName,
      boundAt: now,
      lastSeenAt: now,
    };

    const batch = writeBatch(dbLite);
    // Hủy quyền máy cũ nếu khác máy mới
    if (oldBinding?.fingerprint && oldBinding.fingerprint !== req.fingerprint) {
      batch.delete(doc(cols.deviceOwnersCol, safeDeviceOwnerDocId(oldBinding.fingerprint)));
    }
    batch.set(doc(cols.studentDevicesCol, studentDocId), newBinding);
    batch.set(doc(cols.deviceOwnersCol, newDeviceDocId), newOwner);
    batch.delete(doc(cols.pendingDevicesCol, req.id));
    await batch.commit();

    // Cập nhật cache local
    const classMap = getClassDeviceBindings(lop);
    classMap[cleanIdLower] = newBinding;
    setClassDeviceBindings(lop, classMap);

    const pendingList = sGet<PendingDeviceRequest[]>('pendingDevices', []).filter(
      (r) => r.id !== req.id
    );
    sSet('pendingDevices', pendingList);

    syncAppendClassLog(lop, {
      actorRole: 'gvcn',
      actorName: `GVCN Lớp ${lop}`,
      actorId: cleanId,
      actionTitle: `GVCN duyệt đổi máy điểm danh (${newBinding.studentName})`,
      details: `Đã gắn sang thiết bị mới (${newBinding.deviceLabel}) và hủy khóa máy cũ • Lần đổi thứ ${nextChangeCount}${req.reason ? ` • Lý do: ${req.reason}` : ''}`,
    });

    dispatchStorageUpdated();
    return { ok: true };
  } catch (e: any) {
    logFirestoreIssue('Error approving device change', e);
    return {
      ok: false,
      message: `Lỗi kết nối khi duyệt đổi máy: ${e?.message || 'Vui lòng thử lại.'}`,
    };
  }
}

/**
 * GVCN gỡ khóa thiết bị của 1 học sinh (lần điểm danh hợp lệ tiếp theo sẽ tự khóa vào máy mới)
 */
export async function syncUnbindStudentDevice(
  lop: string,
  studentId: string,
  studentName?: string
): Promise<boolean> {
  const cleanId = studentId.trim();
  const cleanIdLower = cleanId.toLowerCase();
  if (!lop || !cleanId) return false;

  try {
    const cols = getSchoolCollections();
    const studentDocId = safeStudentDeviceDocId(lop, cleanId);
    const snap = await getDoc(doc(cols.studentDevicesCol, studentDocId));
    const existing = snap.exists() ? (snap.data() as StudentDeviceBinding) : null;

    const batch = writeBatch(dbLite);
    batch.delete(doc(cols.studentDevicesCol, studentDocId));
    if (existing?.fingerprint) {
      batch.delete(doc(cols.deviceOwnersCol, safeDeviceOwnerDocId(existing.fingerprint)));
    }
    await batch.commit();

    // Xóa cache local
    const classMap = getClassDeviceBindings(lop);
    delete classMap[cleanIdLower];
    setClassDeviceBindings(lop, classMap);
    try {
      localStorage.removeItem(`sc_${getSchoolId()}:studentDeviceBinding:${studentDocId}`);
      if (existing?.fingerprint) {
        localStorage.removeItem(
          `sc_${getSchoolId()}:deviceOwner:${safeDeviceOwnerDocId(existing.fingerprint)}`
        );
      }
    } catch {}

    syncAppendClassLog(lop, {
      actorRole: 'gvcn',
      actorName: `GVCN Lớp ${lop}`,
      actorId: cleanId,
      actionTitle: `GVCN gỡ khóa thiết bị (${studentName || existing?.studentName || cleanId})`,
      details: `Đã hủy liên kết thiết bị cũ (${existing?.deviceLabel || 'Không rõ'}). Học sinh có thể điểm danh để tự động khóa vào máy mới.`,
    });

    dispatchStorageUpdated();
    return true;
  } catch (e) {
    logFirestoreIssue('Error unbinding student device', e);
    return false;
  }
}

/**
 * Fetch all special rules
 */
export async function syncGetSpecialRules(): Promise<SpecialCheckinRule[]> {
  if (isInQuotaCooldown()) {
    return sGet<SpecialCheckinRule[]>('specialRules', []);
  }
  try {
    const cols = getSchoolCollections();
    const snap = await getDocs(cols.specialRulesCol);
    const rules: SpecialCheckinRule[] = [];
    snap.forEach((d) => {
      rules.push(d.data() as SpecialCheckinRule);
    });
    sSet('specialRules', rules);
    return rules;
  } catch (e) {
    logFirestoreIssue('Error fetching special rules', e);
    return sGet<SpecialCheckinRule[]>('specialRules', []);
  }
}

/**
 * Save/Update a special rule
 */
export async function syncSaveSpecialRule(rule: SpecialCheckinRule): Promise<void> {
  try {
    const cols = getSchoolCollections();
    await setDoc(doc(cols.specialRulesCol, rule.studentId), rule);

    const rules = sGet<SpecialCheckinRule[]>('specialRules', []);
    const index = rules.findIndex((r) => r.studentId === rule.studentId);
    if (index !== -1) rules[index] = rule;
    else rules.push(rule);
    sSet('specialRules', rules);
  } catch (e) {
    logFirestoreIssue('Error saving special rule', e);
  }
}

/**
 * Delete a special rule
 */
export async function syncDeleteSpecialRule(studentId: string): Promise<void> {
  try {
    const cols = getSchoolCollections();
    await deleteDoc(doc(cols.specialRulesCol, studentId));

    const rules = sGet<SpecialCheckinRule[]>('specialRules', []);
    const filtered = rules.filter((r) => r.studentId !== studentId);
    sSet('specialRules', filtered);
  } catch (e) {
    logFirestoreIssue('Error deleting special rule', e);
  }
}

/**
 * Fetch remote data for current school (Used ONLY by authenticated Admin / Union).
 * - Default (`includeHistory = false`): loads ONLY `targetDate` (default today) + `_extra` from `daysCol` & `checkinsCol`,
 *   saving 95%+ of read units compared to downloading the entire school year on every dashboard open!
 * - `includeHistory = true` (used on demand by ReportsModal / ExcuseAuditModal / FlaggedModal):
 *   loads all historical `daysCol` docs + today's `checkinsCol`, cached for 3 minutes.
 */
export async function syncFromFirestore(
  force = false,
  options?: { includeHistory?: boolean; targetDate?: string }
): Promise<void> {
  const schoolId = getSchoolId();
  const includeHistory = Boolean(options?.includeHistory);
  const targetDate = options?.targetDate || localDateKey();
  const cacheKey = includeHistory
    ? `allSchoolHistory:${schoolId}`
    : `allSchool:${schoolId}:${targetDate}`;
  const staticSchoolCacheKey = `allSchoolStatic:${schoolId}`;

  return runDeduplicatedSync<void>(
    cacheKey,
    async () => {
      try {
        const cols = getSchoolCollections(schoolId);

        await syncSchoolSecuritySettings(force);

        const existingLocalClasses = sGet<string[]>(ROSTER_LIST_KEY, []);
        const staticMetaFresh =
          !force &&
          existingLocalClasses.length > 0 &&
          Date.now() - getPersistedSyncAt(staticSchoolCacheKey) < STAFF_STATIC_CACHE_TTL_MS;

        let lopList: string[] = existingLocalClasses;
        if (!staticMetaFresh) {
          // 2. Fetch class list & class operation logs
          const classesSnap = await getDocs(cols.classesCol);
          const fetchedLops: string[] = [];
          classesSnap.forEach((d) => {
            const data = d.data();
            if (data && data.lop) {
              fetchedLops.push(data.lop);
            }
            if (data && Array.isArray(data.logs)) {
              sSet('classLogs:' + d.id, data.logs);
            } else {
              sSet('classLogs:' + d.id, []);
            }
          });

          fetchedLops.sort(compareViNumeric);
          lopList = fetchedLops;
          const listChanged =
            fetchedLops.length !== existingLocalClasses.length ||
            fetchedLops.some((c, i) => c !== existingLocalClasses[i]);
          sSet(ROSTER_LIST_KEY, lopList);
          reconcileSchoolClassesInLocalStorage(lopList);
          if (lopList.length > 0 && listChanged) {
            await setDoc(cols.classIndexRef, { classNames: lopList }, { merge: true });
          }
        }

        // 3. Fetch rosters, configs, PINs (only if static cache expired or force=true) + scoped days/checkins
        const todayStr = localDateKey();
        const sessionDatesToQuery = includeHistory
          ? [todayStr, `${todayStr}_extra`]
          : [targetDate, `${targetDate}_extra`];

        const [rostersSnap, configsSnap, pinsSnap, daysSnap, scopedCheckinsSnap] = await Promise.all([
          staticMetaFresh ? Promise.resolve(null) : getDocs(cols.rostersCol),
          staticMetaFresh ? Promise.resolve(null) : getDocs(cols.configsCol),
          staticMetaFresh ? Promise.resolve(null) : getDocs(cols.pinsCol),
          includeHistory
            ? getDocs(cols.daysCol)
            : getDocs(query(cols.daysCol, where('date', 'in', sessionDatesToQuery))),
          getDocs(query(cols.checkinsCol, where('date', 'in', sessionDatesToQuery))),
        ]);

        if (rostersSnap) {
          rostersSnap.forEach((d) => {
            if (d.data()?.students) sSet('roster:' + d.id, d.data().students);
          });
        }
        if (configsSnap) {
          configsSnap.forEach((d) => {
            if (d.data()?.config) sSet('classConfig:' + d.id, d.data().config);
            if (d.data()?.reportConfirmations) sSet('reportConfirmations:' + d.id, d.data().reportConfirmations);
          });
        }
        if (pinsSnap) {
          pinsSnap.forEach((d) => {
            const rawPin = d.data()?.pin;
            if (rawPin !== undefined && rawPin !== null && String(rawPin).trim()) {
              sSet('classPin:' + d.id, String(rawPin).trim());
            }
          });
        }
        if (!staticMetaFresh && lopList.length > 0) {
          setPersistedSyncAt(staticSchoolCacheKey, Date.now(), true);
        }

        // Group scoped sharded checkins by canonical slug + date
        const checkinsByDayKey: Record<string, { lop: string; slug: string; date: string; items: ShardedCheckinDoc[] }> = {};
        scopedCheckinsSnap.forEach((d) => {
          const item = d.data() as ShardedCheckinDoc;
          if (item && item.lop && item.date) {
            const canonical = resolveCanonicalLop(item.lop);
            const sl = lopSlug(canonical);
            const dayKey = `day:${sl}:${item.date}`;
            if (!checkinsByDayKey[dayKey]) {
              checkinsByDayKey[dayKey] = { lop: canonical, slug: sl, date: item.date, items: [] };
            }
            checkinsByDayKey[dayKey].items.push(item);
          }
        });

        const validDayKeys = new Set<string>();
        const seenDayKeys = new Set<string>();
        const unconsolidatedToMerge: Array<{
          lop: string;
          slug: string;
          date: string;
          baseDay: DayData;
        }> = [];

        daysSnap.forEach((d) => {
          const data = d.data();
          if (data && data.lop && data.date) {
            const canonical = resolveCanonicalLop(data.lop);
            const slug = lopSlug(canonical);
            const dayKey = `day:${slug}:${data.date}`;
            seenDayKeys.add(dayKey);
            validDayKeys.add(dayKey);

            let dayData: DayData = {
              status: data.status || 'open',
              closedAt: data.closedAt || undefined,
              records: data.records || {},
              deletedAt: data.deletedAt || undefined,
              dailyReportSignoff: data.dailyReportSignoff || undefined,
            };
            const isAlreadyQueriedDate = sessionDatesToQuery.includes(data.date);
            if (includeHistory && data.hasShardedCheckins === true && !isAlreadyQueriedDate) {
              unconsolidatedToMerge.push({ lop: canonical, slug, date: data.date, baseDay: dayData });
            }
            const matchingCheckins = checkinsByDayKey[dayKey]?.items || [];
            if (matchingCheckins.length > 0) {
              dayData = mergeDayWithCheckins(dayData, matchingCheckins);
            }
            if (checkAndApplyDebtExpiration(canonical, data.date, dayData)) {
              void syncSaveDayData(canonical, data.date, dayData);
            } else {
              sSet(dayKey, dayData);
            }
          }
        });

        // Hydrate any class-date that exists ONLY in sharded checkinsCol
        Object.entries(checkinsByDayKey).forEach(([dayKey, entry]) => {
          if (!seenDayKeys.has(dayKey) && entry.items.length > 0) {
            validDayKeys.add(dayKey);
            const dayData = mergeDayWithCheckins({ status: 'open', records: {} }, entry.items);
            if (checkAndApplyDebtExpiration(entry.lop, entry.date, dayData)) {
              void syncSaveDayData(entry.lop, entry.date, dayData);
            } else {
              sSet(dayKey, dayData);
            }
          }
        });

        if (includeHistory) {
          if (unconsolidatedToMerge.length > 0) {
            await consolidateUnmergedDays(schoolId, unconsolidatedToMerge);
          }
          // Purge any deleted/cleared days across the whole school when we have the full snapshot
          reconcileSchoolDaysInLocalStorage(validDayKeys);
        } else {
          // Reconcile only the queried date(s) so other cached dates remain intact
          for (const lopName of lopList) {
            const sl = lopSlug(lopName);
            for (const dt of sessionDatesToQuery) {
              const dk = `day:${sl}:${dt}`;
              if (!validDayKeys.has(dk)) {
                sRemove(dk);
              }
            }
          }
        }

        await Promise.all([syncGetSpecialRules(), syncGetPendingDevices()]);
      } catch (e) {
        logFirestoreIssue('Error syncing from Firestore', e);
      }
    },
    () => undefined,
    { force, ttlMs: includeHistory ? REPORT_HISTORY_TTL_MS : READ_SYNC_TTL_MS }
  );
}

/**
 * Lightweight on-demand fetch of ALL classes for ONE specific date (when BGH/Union changes the calendar date).
 * Auto-consolidates strictly past dates that still have `hasShardedCheckins === true` into `daysCol` once.
 */
export async function syncSchoolDateData(dateStr: string, force = false): Promise<void> {
  const cleanDate = (dateStr || '').trim();
  if (!cleanDate) return;
  const schoolId = getSchoolId();
  const sessionDates = [cleanDate, `${cleanDate}_extra`];
  const todayStr = localDateKey();
  const isStrictlyPastDate = cleanDate < todayStr;

  return runDeduplicatedSync<void>(
    `schoolDate:${schoolId}:${cleanDate}`,
    async () => {
      try {
        const cols = getSchoolCollections(schoolId);
        const [daysSnap, checkinsSnap] = await Promise.all([
          getDocs(query(cols.daysCol, where('date', 'in', sessionDates))),
          getDocs(query(cols.checkinsCol, where('date', 'in', sessionDates))),
        ]);

        const checkinsByDayKey: Record<string, { lop: string; slug: string; date: string; items: ShardedCheckinDoc[] }> = {};
        checkinsSnap.forEach((d) => {
          const item = d.data() as ShardedCheckinDoc;
          if (item && item.lop && item.date) {
            const canonical = resolveCanonicalLop(item.lop);
            const sl = lopSlug(canonical);
            const dayKey = `day:${sl}:${item.date}`;
            if (!checkinsByDayKey[dayKey]) {
              checkinsByDayKey[dayKey] = { lop: canonical, slug: sl, date: item.date, items: [] };
            }
            checkinsByDayKey[dayKey].items.push(item);
          }
        });

        const seen = new Set<string>();
        const pastDocsToConsolidate: Array<{ lop: string; slug: string; date: string; dayData: DayData }> = [];

        daysSnap.forEach((d) => {
          const data = d.data();
          if (data && data.lop && data.date) {
            const canonical = resolveCanonicalLop(data.lop);
            const sl = lopSlug(canonical);
            const dayKey = `day:${sl}:${data.date}`;
            seen.add(dayKey);
            let dayData: DayData = {
              status: data.status || 'open',
              closedAt: data.closedAt || undefined,
              records: data.records || {},
              deletedAt: data.deletedAt || undefined,
              dailyReportSignoff: data.dailyReportSignoff || undefined,
            };
            const matching = checkinsByDayKey[dayKey]?.items || [];
            if (matching.length > 0) {
              dayData = mergeDayWithCheckins(dayData, matching);
            }
            sSet(dayKey, dayData);
            if (isStrictlyPastDate && data.hasShardedCheckins === true) {
              pastDocsToConsolidate.push({ lop: canonical, slug: sl, date: data.date, dayData });
            }
          }
        });

        Object.entries(checkinsByDayKey).forEach(([dayKey, entry]) => {
          if (!seen.has(dayKey) && entry.items.length > 0) {
            const merged = mergeDayWithCheckins({ status: 'open', records: {} }, entry.items);
            sSet(dayKey, merged);
            if (isStrictlyPastDate) {
              pastDocsToConsolidate.push({ lop: entry.lop, slug: entry.slug, date: entry.date, dayData: merged });
            }
          }
        });

        if (pastDocsToConsolidate.length > 0) {
          await Promise.all(
            pastDocsToConsolidate.map((item) =>
              setDoc(doc(cols.daysCol, `${item.slug}_${item.date}`), {
                lop: item.lop,
                date: item.date,
                status: item.dayData.status || 'open',
                closedAt: item.dayData.closedAt || null,
                records: item.dayData.records || {},
                deletedAt: item.dayData.deletedAt || {},
                dailyReportSignoff: item.dayData.dailyReportSignoff || null,
                hasShardedCheckins: false,
              }).catch(() => {})
            )
          );
        }
      } catch (e) {
        logFirestoreIssue(`Error syncing school date ${cleanDate}`, e);
      }
    },
    () => undefined,
    { force, ttlMs: 120_000 }
  );
}

/**
 * Save roster to Firestore & localStorage (with 1 automatic retry & boolean confirmation)
 */
export async function syncSaveRoster(lop: string, students: Student[]): Promise<boolean> {
  const clean = resolveCanonicalLop(lop);
  if (!clean) return false;
  const slug = lopSlug(clean);
  sSet('roster:' + slug, students);

  const list = sGet<string[]>(ROSTER_LIST_KEY, []);
  if (!list.some((l) => l.toLowerCase() === clean.toLowerCase())) {
    list.push(clean);
    list.sort(compareViNumeric);
    sSet(ROSTER_LIST_KEY, list);
  }

  const tryWrite = async () => {
    const schoolId = getSchoolId();
    const cols = getSchoolCollections(schoolId);
    await Promise.all([
      setDoc(doc(cols.classesCol, slug), { lop: clean }, { merge: true }),
      setDoc(doc(cols.rostersCol, slug), { students, updatedAt: Date.now() }),
      updateClassIndexDoc(list),
    ]);
    invalidateSyncCache(`studentClass:${schoolId}:${slug}`);
    invalidateSyncCache(`teacherClass:${schoolId}:${slug}`);
    invalidateSyncCache(`allSchool:${schoolId}`);
  };

  try {
    await tryWrite();
    return true;
  } catch (firstErr) {
    if (isQuotaExceededError(firstErr)) {
      logFirestoreIssue('Error saving roster to Firestore', firstErr);
      return false;
    }
    try {
      await new Promise((r) => setTimeout(r, 600));
      await tryWrite();
      return true;
    } catch (e) {
      logFirestoreIssue('Error saving roster to Firestore', e || firstErr);
      return false;
    }
  }
}

/**
 * Save class config to Firestore & localStorage (with 1 automatic retry & boolean confirmation)
 */
export async function syncSaveClassConfig(lop: string, cfg: ClassConfig): Promise<boolean> {
  const clean = resolveCanonicalLop(lop);
  if (!clean) return false;
  const slug = lopSlug(clean);
  sSet('classConfig:' + slug, cfg);

  const tryWrite = async () => {
    const schoolId = getSchoolId();
    const cols = getSchoolCollections(schoolId);
    await Promise.all([
      setDoc(doc(cols.configsCol, slug), { config: cfg, lop: clean, updatedAt: Date.now() }, { merge: true }),
      setDoc(doc(cols.classesCol, slug), { lop: clean }, { merge: true }),
    ]);
    invalidateSyncCache(`studentClass:${schoolId}:${slug}`);
    invalidateSyncCache(`teacherClass:${schoolId}:${slug}`);
    invalidateSyncCache(`allSchool:${schoolId}`);
  };

  try {
    await tryWrite();
    return true;
  } catch (firstErr) {
    if (isQuotaExceededError(firstErr)) {
      logFirestoreIssue('Error saving class config to Firestore', firstErr);
      return false;
    }
    try {
      await new Promise((r) => setTimeout(r, 600));
      await tryWrite();
      return true;
    } catch (e) {
      logFirestoreIssue('Error saving class config to Firestore', e || firstErr);
      return false;
    }
  }
}

/**
 * Save GVCN period report confirmation (week, month, semester) to Firestore & localStorage
 */
export async function syncSavePeriodReportConfirmation(
  lop: string,
  mode: ReportMode,
  targetValue: string,
  signoff: MonthlyReportSignoff | null
): Promise<void> {
  const clean = resolveCanonicalLop(lop);
  if (!clean || !targetValue) return;
  const slug = lopSlug(clean);
  const updatedMap = setPeriodReportConfirmation(clean, mode, targetValue, signoff);

  try {
    const cols = getSchoolCollections();
    await setDoc(doc(cols.configsCol, slug), { reportConfirmations: updatedMap }, { merge: true });
  } catch (e) {
    logFirestoreIssue('Error saving period report confirmation to Firestore', e);
  }
}

/**
 * Save day data (Teacher/Admin edits, close day, delete records) to Firestore & localStorage.
 * Automatically tracks removed students in `deletedAt`, removes stale sharded check-in docs,
 * and retries once on transient network errors.
 */
export async function syncSaveDayData(lop: string, date: string, day: DayData): Promise<boolean> {
  const clean = resolveCanonicalLop(lop);
  if (!clean || !date) return false;
  const slug = lopSlug(clean);
  const key = `day:${slug}:${date}`;

  const prevLocal = sGet<DayData | null>(key, null);
  const nextDeletedAt: Record<string, number> = { ...(day.deletedAt || {}) };
  const removedIds: string[] = [];
  const orphanedPhotoRefs: string[] = [];

  if (prevLocal?.records) {
    const now = Date.now();
    Object.entries(prevLocal.records).forEach(([sId, prevRec]) => {
      const nextRec = day.records?.[sId];
      if (!nextRec) {
        nextDeletedAt[sId] = now;
        removedIds.push(sId);
        if (isPhotoRef(prevRec?.excusePhoto)) orphanedPhotoRefs.push(prevRec.excusePhoto);
        if (isPhotoRef(prevRec?.proxyPhoto)) orphanedPhotoRefs.push(prevRec.proxyPhoto);
      } else {
        if (isPhotoRef(prevRec?.excusePhoto) && prevRec.excusePhoto !== nextRec.excusePhoto) {
          orphanedPhotoRefs.push(prevRec.excusePhoto);
        }
        if (isPhotoRef(prevRec?.proxyPhoto) && prevRec.proxyPhoto !== nextRec.proxyPhoto) {
          orphanedPhotoRefs.push(prevRec.proxyPhoto);
        }
      }
    });
  }

  const normalizedDay: DayData = {
    status: day.status,
    ...(day.closedAt ? { closedAt: day.closedAt } : {}),
    records: day.records || {},
    ...(Object.keys(nextDeletedAt).length > 0 ? { deletedAt: nextDeletedAt } : {}),
    ...(day.dailyReportSignoff ? { dailyReportSignoff: day.dailyReportSignoff } : {}),
  };

  sSet(key, normalizedDay);

  const tryWrite = async () => {
    const schoolId = getSchoolId();
    const cols = getSchoolCollections(schoolId);
    const docId = `${slug}_${date}`;

    // Offload any inline base64 photos into dedicated `photos` collection before writing class day doc
    const offloadedRecords: Record<string, AttendanceRecord> = { ...normalizedDay.records };
    let offloadedAny = false;
    for (const [sId, rec] of Object.entries(normalizedDay.records)) {
      if (rec && (isInlinePhotoDataUrl(rec.excusePhoto) || isInlinePhotoDataUrl(rec.proxyPhoto))) {
        offloadedRecords[sId] = await offloadRecordPhotos(clean, date, sId, rec, schoolId);
        offloadedAny = true;
      }
    }
    if (offloadedAny) {
      normalizedDay.records = offloadedRecords;
      sSet(key, normalizedDay);
    }

    await setDoc(doc(cols.daysCol, docId), {
      lop: clean,
      date,
      status: normalizedDay.status,
      closedAt: normalizedDay.closedAt || null,
      records: normalizedDay.records,
      deletedAt: normalizedDay.deletedAt || {},
      dailyReportSignoff: normalizedDay.dailyReportSignoff || null,
      hasShardedCheckins: false,
    });
    markedShardedDaysSet.delete(`${schoolId}:${slug}:${date}`);

    if (removedIds.length > 0) {
      await Promise.all(
        removedIds.map((sId) =>
          deleteDoc(doc(cols.checkinsCol, safeCheckinDocId(slug, date, sId))).catch(() => {})
        )
      );
    }
    if (orphanedPhotoRefs.length > 0) {
      await Promise.all(
        orphanedPhotoRefs.map((ref) => deleteSeparatePhotoByRef(ref, schoolId).catch(() => {}))
      );
    }
    invalidateSyncCache(`studentClass:${schoolId}:${slug}`);
    invalidateSyncCache(`teacherClass:${schoolId}:${slug}`);
    invalidateSyncCache(`allSchool:${schoolId}`);
  };

  try {
    await tryWrite();
    return true;
  } catch (firstErr) {
    if (isQuotaExceededError(firstErr)) {
      logFirestoreIssue('Error saving day data to Firestore', firstErr);
      return false;
    }
    try {
      await new Promise((r) => setTimeout(r, 600));
      await tryWrite();
      return true;
    } catch (e) {
      logFirestoreIssue('Error saving day data to Firestore', e || firstErr);
      return false;
    }
  }
}

/**
 * Save a single student's record (excuse, supplement photo, fraud lock) to its own tiny sharded doc (<1KB = 1 WU).
 * Avoids bloating class `daysCol` docs: only writes a lightweight stub marker once per class-date so reports
 * and GVCN/BGH views always discover and consolidate it without paying 20-25 KB writes per student.
 */
export async function syncSaveSingleStudentRecord(
  lop: string,
  date: string,
  studentId: string,
  record: AttendanceRecord
): Promise<boolean> {
  const cleanLop = resolveCanonicalLop(lop);
  const cleanId = studentId.trim();
  if (!cleanLop || !date || !cleanId) return false;

  const slug = lopSlug(cleanLop);
  const key = `day:${slug}:${date}`;
  const updatedAt = Date.now();

  const localDay = sGet<DayData>(key, { status: 'open', records: {} });
  let preparedRecord = record;

  const tryWrite = async () => {
    const schoolId = getSchoolId();
    const cols = getSchoolCollections(schoolId);
    preparedRecord = await offloadRecordPhotos(cleanLop, date, cleanId, preparedRecord, schoolId);

    const updatedLocal: DayData = {
      ...localDay,
      records: {
        ...localDay.records,
        [cleanId]: preparedRecord,
      },
    };

    const checkinDocRef = doc(cols.checkinsCol, safeCheckinDocId(slug, date, cleanId));
    await setDoc(checkinDocRef, {
      lop: cleanLop,
      date,
      studentId: cleanId,
      record: preparedRecord,
      updatedAt,
    });

    // Mark class-date stub once (tiny <0.3KB doc, no `records` bloat) so historical reports always find it
    const markerKey = `${schoolId}:${slug}:${date}`;
    if (!markedShardedDaysSet.has(markerKey)) {
      const dayDocRef = doc(cols.daysCol, `${slug}_${date}`);
      await setDoc(
        dayDocRef,
        {
          lop: cleanLop,
          date,
          status: updatedLocal.status || 'open',
          hasShardedCheckins: true,
        },
        { merge: true }
      )
        .then(() => {
          markedShardedDaysSet.add(markerKey);
        })
        .catch((mergeErr) => {
          logFirestoreIssue('Secondary day marker warning', mergeErr);
        });
    }

    sSet(key, updatedLocal);
    invalidateSyncCache(`studentClass:${schoolId}:${slug}`);
    invalidateSyncCache(`studentToday:${schoolId}:${slug}:${cleanId.toLowerCase()}`);
    invalidateSyncCache(`teacherClass:${schoolId}:${slug}`);
    invalidateSyncCache(`allSchool:${schoolId}`);
  };

  try {
    await tryWrite();
    return true;
  } catch (firstErr) {
    if (isQuotaExceededError(firstErr)) {
      logFirestoreIssue('Error saving sharded student record to Firestore', firstErr);
      return false;
    }
    try {
      await new Promise((r) => setTimeout(r, 600));
      await tryWrite();
      return true;
    } catch (e) {
      logFirestoreIssue('Error saving sharded student record to Firestore', e || firstErr);
      return false;
    }
  }
}

export interface AtomicAttendanceResult {
  ok: boolean;
  reasonCode?:
    | 'closed'
    | 'not_started'
    | 'expired'
    | 'locked_absent'
    | 'already_gps'
    | 'already_proxy'
    | 'teacher_manual'
    | 'has_excuse'
    | 'error';
  message?: string;
  dayData?: DayData;
  supersededProxy?: boolean;
}

/**
 * Write-sharded Atomic Check-in using Firestore Transaction on the INDIVIDUAL student's check-in document.
 * - Zero write contention across 1,700 students even if all press Check-in at the exact same millisecond.
 * - Atomically resolves exact-second collision between Student self GPS and Monitor proxy on the same student.
 */
export async function syncAtomicAttendanceUpdate(params: {
  lop: string;
  date: string;
  studentId: string;
  mode: 'student_gps' | 'monitor_proxy';
  record: AttendanceRecord;
}): Promise<AtomicAttendanceResult> {
  const cleanLop = resolveCanonicalLop(params.lop);
  const cleanId = params.studentId.trim();
  if (!cleanLop || !params.date || !cleanId) {
    return { ok: false, reasonCode: 'error', message: 'Thiếu thông tin lớp, ngày hoặc mã số học sinh.' };
  }

  const slug = lopSlug(cleanLop);
  const key = `day:${slug}:${params.date}`;
  const docId = `${slug}_${params.date}`;
  const checkinId = safeCheckinDocId(slug, params.date, cleanId);

  const evaluateConflict = (
    dayStatus: 'open' | 'closed',
    existing?: AttendanceRecord
  ): AtomicAttendanceResult | null => {
    if (dayStatus === 'closed') {
      return {
        ok: false,
        reasonCode: 'closed',
        message: 'Giáo viên đã đóng điểm danh cho hôm nay.',
      };
    }

    if (!existing) return null;

    if (existing.isLockedAbsent) {
      return {
        ok: false,
        reasonCode: 'locked_absent',
        message: 'Học sinh đã bị hệ thống KHÓA CỨNG VẮNG KHÔNG PHÉP do vi phạm gian lận thiết bị!',
      };
    }

    if (
      existing.status === 'excused_pending' ||
      existing.status === 'excused_approved' ||
      existing.status === 'excused_rejected' ||
      existing.excuseReason
    ) {
      return {
        ok: false,
        reasonCode: 'has_excuse',
        message: 'Học sinh đã xin phép nghỉ học hôm nay, không thể điểm danh có mặt.',
      };
    }

    if (existing.checkinSource === 'manual' || existing.lastUpdatedAction?.includes('GVCN')) {
      return {
        ok: false,
        reasonCode: 'teacher_manual',
        message: 'Giáo viên chủ nhiệm (GVCN) đã điểm danh trực tiếp cho học sinh này rồi.',
      };
    }

    if (params.mode === 'student_gps') {
      if (existing.status === 'present' || existing.status === 'late') {
        return {
          ok: false,
          reasonCode: 'already_gps',
          message: 'Bạn đã điểm danh thành công hôm nay rồi.',
        };
      }
      // If existing is 'proxy_pending', Student self GPS supersedes it!
      return null;
    } else {
      if (existing.status === 'present' || existing.status === 'late') {
        return {
          ok: false,
          reasonCode: 'already_gps',
          message:
            existing.checkinSource === 'gps'
              ? `Học sinh ${existing.name || cleanId} vừa tự điểm danh GPS thành công cùng thời điểm! Hệ thống ưu tiên kết quả tự điểm danh của học sinh.`
              : `Học sinh ${existing.name || cleanId} đã được điểm danh có mặt hôm nay rồi.`,
        };
      }
      if (existing.status === 'proxy_pending') {
        return {
          ok: false,
          reasonCode: 'already_proxy',
          message: `Học sinh ${existing.name || cleanId} vừa được gửi điểm danh hộ trước đó rồi.`,
        };
      }
      return null;
    }
  };

  const executeCloudAtomic = async (): Promise<AtomicAttendanceResult> => {
    const schoolId = getSchoolId();
    const cols = getSchoolCollections(schoolId);
    const dayDocRef = doc(cols.daysCol, docId);
    const checkinDocRef = doc(cols.checkinsCol, checkinId);
    const configDocRef = doc(cols.configsCol, slug);

    // 1. Fetch day summary (always authoritative), and reuse fresh local config/security (<15m) to halve check-in reads
    const nowMs = Date.now();
    const localCfg = getClassConfig(cleanLop);
    const hasFreshCfg =
      Boolean(localCfg && (localCfg.lat !== 0 || localCfg.enableExtraShift)) &&
      nowMs - getPersistedSyncAt(`studentClassMeta:${schoolId}:${slug}`) < ATOMIC_META_FRESH_TTL_MS;
    const hasFreshSec =
      nowMs - getPersistedSyncAt(`security:${schoolId}`) < ATOMIC_META_FRESH_TTL_MS;

    const [daySnap, configSnap, secSnap] = await Promise.all([
      getDoc(dayDocRef),
      hasFreshCfg ? Promise.resolve(null) : getDoc(configDocRef),
      hasFreshSec ? Promise.resolve(null) : getDoc(cols.securityRef),
    ]);
    const remoteSecData = secSnap && secSnap.exists() ? secSnap.data() : null;
    if (remoteSecData) {
      setPersistedSyncAt(`security:${schoolId}`, Date.now(), true);
    }
    if (remoteSecData?.shiftSchedules) {
      setSchoolShiftSchedules(remoteSecData.shiftSchedules as SchoolShiftSchedules);
    }
    const effectiveShiftSchedules = remoteSecData?.shiftSchedules
      ? (remoteSecData.shiftSchedules as SchoolShiftSchedules)
      : getSchoolShiftSchedules();

    if (remoteSecData?.attendanceStart) {
      setSchoolAttendanceStart(remoteSecData.attendanceStart as SchoolAttendanceStart);
    }
    const effectiveAttendanceStart = remoteSecData?.attendanceStart
      ? normalizeSchoolAttendanceStart(remoteSecData.attendanceStart as SchoolAttendanceStart)
      : getSchoolAttendanceStart();

    const nowTime = localTimeKey();
    if (isBeforeSchoolAttendanceStart(params.date, nowTime, effectiveAttendanceStart)) {
      return {
        ok: false,
        reasonCode: 'not_started',
        message: `Chưa đến ngày giờ bắt đầu tính điểm danh toàn trường (từ ${effectiveAttendanceStart.startTime} ngày ${fmtDateVN(effectiveAttendanceStart.startDate)} theo quy định BGH).`,
      };
    }

    const remoteCfgData = configSnap && configSnap.exists() ? configSnap.data() : null;
    const remoteCfg = remoteCfgData?.config ? (remoteCfgData.config as ClassConfig) : null;
    const effectiveCfg = remoteCfg || localCfg;
    const sessionMode = isExtraSessionDateKey(params.date) ? 'extra' : 'main';

    if (sessionMode === 'extra' && effectiveCfg && !effectiveCfg.enableExtraShift) {
      return {
        ok: false,
        reasonCode: 'not_started',
        message: 'Lớp này chưa được GVCN bật điểm danh trái buổi (học thêm / phụ đạo).',
      };
    }

    if (effectiveCfg) {
      const sessionWin = getEffectiveSessionConfig(effectiveCfg, sessionMode, effectiveShiftSchedules);
      if (sessionWin.startTime && sessionWin.endTime) {
        if (nowTime < sessionWin.startTime) {
          return {
            ok: false,
            reasonCode: 'not_started',
            message:
              params.mode === 'monitor_proxy'
                ? `Chưa đến giờ điểm danh ${sessionMode === 'extra' ? 'trái buổi ' : ''}(bắt đầu lúc ${sessionWin.startTime}). Ban Cán Sự chưa thể điểm danh hộ!`
                : `Chưa đến giờ điểm danh ${sessionMode === 'extra' ? 'trái buổi ' : ''}— bắt đầu lúc ${sessionWin.startTime}.`,
          };
        }
        if (nowTime > sessionWin.lateEndTime) {
          const lateDetail =
            sessionWin.lateMinutes > 0
              ? `đi muộn +${sessionWin.lateMinutes} phút đến ${sessionWin.lateEndTime}`
              : 'không áp dụng khung đi muộn';
          return {
            ok: false,
            reasonCode: 'expired',
            message:
              params.mode === 'monitor_proxy'
                ? `Đã hết giờ điểm danh ${sessionMode === 'extra' ? 'trái buổi ' : ''}hôm nay (kết thúc lúc ${sessionWin.endTime}, ${lateDetail}). Ban Cán Sự không thể tiếp tục điểm danh hộ nữa!`
                : `Đã quá giờ điểm danh ${sessionMode === 'extra' ? 'trái buổi ' : ''}(${sessionWin.endTime}, ${lateDetail}). Không thể điểm danh được nữa.`,
          };
        }
      }
    }

    const dayStatus: 'open' | 'closed' = daySnap.exists() ? (daySnap.data()?.status || 'open') : 'open';
    const dayDeletedAt: number = daySnap.exists() ? (daySnap.data()?.deletedAt?.[cleanId] || 0) : 0;
    const dayExistingRecord: AttendanceRecord | undefined = daySnap.exists()
      ? daySnap.data()?.records?.[cleanId]
      : undefined;

    const dayConflict = evaluateConflict(dayStatus, dayExistingRecord);
    if (dayConflict) {
      return dayConflict;
    }

    // Offload any inline base64 photo BEFORE the transaction so checkins/days docs stay compact (<1KB)
    const lightRecord = await offloadRecordPhotos(cleanLop, params.date, cleanId, params.record, schoolId);

    // 2. Atomic Transaction strictly on THIS student's sharded checkin document (REST-backed)
    const txResult = await runTransaction(dbLite, async (tx): Promise<AtomicAttendanceResult> => {
      const snap = await tx.get(checkinDocRef);
      const shardData = snap.exists() ? (snap.data() as ShardedCheckinDoc) : null;
      const isShardDeleted = Boolean(shardData && dayDeletedAt >= (shardData.updatedAt || 0));
      const shardExisting = !isShardDeleted ? shardData?.record : undefined;

      const conflict = evaluateConflict(dayStatus, shardExisting);
      if (conflict) {
        return conflict;
      }

      const supersededProxy = Boolean(
        params.mode === 'student_gps' &&
          (shardExisting?.status === 'proxy_pending' || dayExistingRecord?.status === 'proxy_pending')
      );

      const finalRecord: AttendanceRecord = { ...lightRecord };
      if (supersededProxy) {
        finalRecord.lastUpdatedAction =
          'Học sinh tự điểm danh GPS thành công (ưu tiên thay thế lượt BCS điểm danh hộ gửi cùng lúc)';
      }

      tx.set(checkinDocRef, {
        lop: cleanLop,
        date: params.date,
        studentId: cleanId,
        record: finalRecord,
        updatedAt: Date.now(),
      });

      const baseRemoteDay: DayData = daySnap.exists()
        ? {
            status: dayStatus,
            closedAt: daySnap.data()?.closedAt || undefined,
            records: daySnap.data()?.records || {},
            deletedAt: daySnap.data()?.deletedAt || undefined,
            dailyReportSignoff: daySnap.data()?.dailyReportSignoff || undefined,
          }
        : { status: dayStatus, records: {} };

      const updatedDay: DayData = {
        ...baseRemoteDay,
        status: dayStatus,
        records: {
          ...baseRemoteDay.records,
          [cleanId]: finalRecord,
        },
      };

      return {
        ok: true,
        dayData: updatedDay,
        supersededProxy,
      };
    });

    if (txResult.ok && txResult.dayData) {
      // Write-quota breakthrough: DO NOT merge every student's record into the class `daysCol` doc
      // (which grows to 20-25 KB and burns ~25,000 write units/day for 1,700 students!).
      // Instead, ONLY the 1st student of a class creates/marks a tiny <0.3 KB stub (`hasShardedCheckins: true`),
      // costing ~40 write units total across the whole school; GVCN/BGH merge & consolidate automatically.
      const markerKey = `${schoolId}:${slug}:${params.date}`;
      const alreadyMarkedRemote = daySnap.exists() && daySnap.data()?.hasShardedCheckins === true;
      if (alreadyMarkedRemote) {
        markedShardedDaysSet.add(markerKey);
      } else if (!markedShardedDaysSet.has(markerKey)) {
        await setDoc(
          dayDocRef,
          {
            lop: cleanLop,
            date: params.date,
            status: dayStatus,
            hasShardedCheckins: true,
          },
          { merge: true }
        )
          .then(() => {
            markedShardedDaysSet.add(markerKey);
          })
          .catch((mergeErr) => {
            logFirestoreIssue('Secondary day stub marker warning after atomic checkin', mergeErr);
          });
      }
      const prevLocal = sGet<DayData | null>(key, null);
      sSet(key, mergeRemoteDayKeepingLocalShards(txResult.dayData, prevLocal));
      invalidateSyncCache(`studentClass:${schoolId}:${slug}`);
      invalidateSyncCache(`studentToday:${schoolId}:${slug}:${cleanId.toLowerCase()}`);
      invalidateSyncCache(`teacherClass:${schoolId}:${slug}`);
      invalidateSyncCache(`allSchool:${schoolId}`);
    }

    return txResult;
  };

  try {
    return await executeCloudAtomic();
  } catch (firstErr) {
    if (isQuotaExceededError(firstErr)) {
      logFirestoreIssue('Quota exceeded in syncAtomicAttendanceUpdate', firstErr);
      return {
        ok: false,
        reasonCode: 'error',
        message:
          'Máy chủ Firestore tạm thời đã chạm hạn mức miễn phí trong ngày (sẽ tự đặt lại vào ngày hôm sau hoặc sau khi nâng cấp gói). Vui lòng thử lại sau!',
      };
    }
    // One automatic retry for transient mobile network blips
    try {
      await new Promise((r) => setTimeout(r, 600));
      return await executeCloudAtomic();
    } catch (e) {
      logFirestoreIssue('Cloud sync failed in syncAtomicAttendanceUpdate', e || firstErr);
      // NEVER falsely report success locally when cloud commit failed — otherwise Student phone
      // shows Present while GVCN & BGH computers show Absent!
      return {
        ok: false,
        reasonCode: 'error',
        message: isQuotaExceededError(e)
          ? 'Máy chủ Firestore tạm thời đã chạm hạn mức miễn phí trong ngày (sẽ tự đặt lại vào ngày hôm sau hoặc sau khi nâng cấp gói). Vui lòng thử lại sau!'
          : 'Không thể đồng bộ điểm danh lên máy chủ (mạng yếu hoặc mất kết nối). Vui lòng kiểm tra Wi-Fi / 4G và bấm điểm danh lại để kết quả được lưu đồng nhất trên toàn hệ thống!',
      };
    }
  }
}

/**
 * Fetch day data for a class and date from Firestore (merging sharded checkins + day summary)
 */
export async function syncGetDayData(lop: string, date: string): Promise<DayData> {
  const clean = resolveCanonicalLop(lop);
  const slug = lopSlug(clean);
  const key = `day:${slug}:${date}`;

  if (!isInQuotaCooldown()) {
    try {
      const cols = getSchoolCollections();
      const docId = `${slug}_${date}`;
      const [snap, checkinsSnap] = await Promise.all([
        getDoc(doc(cols.daysCol, docId)),
        getDocs(query(cols.checkinsCol, where('lop', '==', clean), where('date', '==', date))),
      ]);

      const checkins: ShardedCheckinDoc[] = [];
      checkinsSnap.forEach((d) => checkins.push(d.data() as ShardedCheckinDoc));

      if (snap.exists() || checkins.length > 0) {
        const data = snap.exists() ? snap.data() : {};
        const baseDay: DayData = {
          status: data?.status || 'open',
          closedAt: data?.closedAt,
          records: data?.records || {},
          deletedAt: data?.deletedAt || undefined,
          dailyReportSignoff: data?.dailyReportSignoff || undefined,
        };
        const mergedDay = mergeDayWithCheckins(baseDay, checkins);
        if (checkAndApplyDebtExpiration(clean, date, mergedDay)) {
          await syncSaveDayData(clean, date, mergedDay);
        } else {
          sSet(key, mergedDay);
        }
        return mergedDay;
      } else {
        // Cloud has neither day doc nor sharded checkins -> clear any stale local ghost
        sRemove(key);
        return { status: 'open', records: {} };
      }
    } catch (e) {
      logFirestoreIssue('Error fetching day data from Firestore', e);
    }
  }

  const existing = sGet<DayData | null>(key, null);
  if (existing) return existing;
  return { status: 'open', records: {} };
}

/**
 * Save class PIN
 */
export async function syncSaveClassPin(lop: string, pin: string): Promise<void> {
  const clean = resolveCanonicalLop(lop);
  const slug = lopSlug(clean);
  sSet('classPin:' + slug, pin.trim());

  try {
    const cols = getSchoolCollections();
    await setDoc(doc(cols.pinsCol, slug), { pin: pin.trim() }, { merge: true });
    invalidateSyncCache(`pin:${getSchoolId()}:${slug}`);
  } catch (e) {
    logFirestoreIssue('Error saving class pin to Firestore', e);
  }
}

/**
 * Save master PIN
 */
export async function syncSaveMasterPin(pin: string): Promise<boolean> {
  if (!pin || pin.trim().length < 4) return false;
  const clean = pin.trim();
  sSet(MASTER_PIN_KEY, clean);

  try {
    const cols = getSchoolCollections();
    await setDoc(cols.securityRef, { masterPin: clean }, { merge: true });
    invalidateSyncCache(`security:${getSchoolId()}`);
    return true;
  } catch (e) {
    logFirestoreIssue('Error saving master pin to Firestore', e);
    return false;
  }
}

/**
 * Save Union (Đoàn trường) PIN to Firestore & localStorage
 */
export async function syncSaveUnionPin(pin: string): Promise<boolean> {
  if (!pin || pin.trim().length < 4) return false;
  const clean = pin.trim();
  sSet(UNION_PIN_KEY, clean);

  try {
    const schoolId = getSchoolId();
    const cols = getSchoolCollections(schoolId);
    await setDoc(cols.securityRef, { unionPin: clean }, { merge: true });
    invalidateSyncCache(`security:${schoolId}`);
    return true;
  } catch (e) {
    logFirestoreIssue('Error saving union pin to Firestore', e);
    return false;
  }
}

/**
 * Save BGH default report filter preset to Firestore & localStorage
 * so every computer/browser opened by BGH shares the exact same report schedule settings.
 */
export async function syncSaveBghReportPreset(preset: BghReportPreset): Promise<boolean> {
  setBghReportPreset(preset);

  try {
    const schoolId = getSchoolId();
    const cols = getSchoolCollections(schoolId);
    await setDoc(
      cols.securityRef,
      { bghReportPreset: preset, bghReportPresetUpdatedAt: Date.now() },
      { merge: true }
    );
    invalidateSyncCache(`security:${schoolId}`);
    return true;
  } catch (e) {
    logFirestoreIssue('Error saving BGH report preset to Firestore', e);
    return false;
  }
}

/**
 * Save max late days configuration (BGH setting)
 */
export async function syncSaveMaxLateDays(days: number): Promise<boolean> {
  const cleanDays = Math.max(0, Math.floor(days));
  sSet(MAX_LATE_DAYS_KEY, cleanDays);

  try {
    const cols = getSchoolCollections();
    await setDoc(cols.securityRef, { maxLateDays: cleanDays }, { merge: true });
    invalidateSyncCache(`security:${getSchoolId()}`);
    return true;
  } catch (e) {
    logFirestoreIssue('Error saving maxLateDays to Firestore', e);
    return false;
  }
}

/**
 * Save school-wide Morning / Afternoon shift schedule presets (BGH setting)
 */
export async function syncSaveSchoolShiftSchedules(schedules: SchoolShiftSchedules): Promise<boolean> {
  const payload: SchoolShiftSchedules = {
    ...schedules,
    updatedAt: Date.now(),
  };
  setSchoolShiftSchedules(payload);

  try {
    const schoolId = getSchoolId();
    const cols = getSchoolCollections(schoolId);
    await setDoc(cols.securityRef, { shiftSchedules: payload }, { merge: true });
    invalidateSyncCache(`security:${schoolId}`);
    return true;
  } catch (e) {
    logFirestoreIssue('Error saving shiftSchedules to Firestore', e);
    return false;
  }
}

/**
 * Save school-wide attendance tracking start date & time (BGH setting)
 */
export async function syncSaveSchoolAttendanceStart(cfg: SchoolAttendanceStart): Promise<boolean> {
  const payload = normalizeSchoolAttendanceStart({
    ...cfg,
    updatedAt: Date.now(),
  });
  setSchoolAttendanceStart(payload);

  try {
    const schoolId = getSchoolId();
    const cols = getSchoolCollections(schoolId);
    await setDoc(cols.securityRef, { attendanceStart: payload }, { merge: true });
    invalidateSyncCache(`security:${schoolId}`);
    invalidateSyncCache(`allSchool:${schoolId}`);
    return true;
  } catch (e) {
    logFirestoreIssue('Error saving attendanceStart to Firestore', e);
    return false;
  }
}

/**
 * Batch-apply Morning/Afternoon attendance schedules to multiple/all classes while strictly
 * preserving each class's existing GPS coordinates and radius.
 */
export async function syncBatchApplyClassShiftSchedules(
  assignments: Array<{ lop: string; shift: AttendanceShift }>,
  schedules: SchoolShiftSchedules
): Promise<{ updatedCount: number; cloudSynced: boolean; quotaExceeded?: boolean }> {
  const schoolId = getSchoolId();
  const payload: SchoolShiftSchedules = {
    ...schedules,
    updatedAt: Date.now(),
  };
  setSchoolShiftSchedules(payload);

  const pendingConfigs: Array<{ lop: string; slug: string; cfg: ClassConfig }> = [];
  for (const item of assignments) {
    const clean = (item.lop || '').trim();
    if (!clean) continue;
    const slug = lopSlug(clean);
    const nextCfg = buildClassConfigForShift(getClassConfig(clean), item.shift, payload);
    setClassConfig(clean, nextCfg);
    invalidateSyncCache(`studentClass:${schoolId}:${slug}`);
    invalidateSyncCache(`studentClassMeta:${schoolId}:${slug}`);
    pendingConfigs.push({ lop: clean, slug, cfg: nextCfg });
  }

  try {
    const cols = getSchoolCollections(schoolId);
    // Commit security presets + first chunk of class configs cleanly in batches of 400
    await setDoc(cols.securityRef, { shiftSchedules: payload }, { merge: true });
    invalidateSyncCache(`security:${schoolId}`);

    for (let i = 0; i < pendingConfigs.length; i += 400) {
      const chunk = pendingConfigs.slice(i, i + 400);
      const batch = writeBatch(dbLite);
      chunk.forEach((entry) => {
        batch.set(doc(cols.configsCol, entry.slug), { config: entry.cfg }, { merge: true });
      });
      await batch.commit();
    }
    invalidateSyncCache(`allSchool:${schoolId}`);
    invalidateSyncCache(`allSchoolStatic:${schoolId}`);
    return { updatedCount: pendingConfigs.length, cloudSynced: true };
  } catch (e) {
    logFirestoreIssue('Error batch applying class shift schedules to Firestore', e);
    return {
      updatedCount: pendingConfigs.length,
      cloudSynced: false,
      quotaExceeded: isQuotaExceededError(e),
    };
  }
}

/**
 * Save school-wide default GPS coordinates & radius (BGH setting)
 */
export async function syncSaveSchoolDefaultGps(gps: SchoolDefaultGps): Promise<boolean> {
  const normalized = normalizeSchoolDefaultGps({
    ...gps,
    updatedAt: Date.now(),
  });
  if (!normalized) return false;
  setSchoolDefaultGps(normalized);

  try {
    const schoolId = getSchoolId();
    const cols = getSchoolCollections(schoolId);
    await setDoc(cols.securityRef, { defaultGps: normalized }, { merge: true });
    invalidateSyncCache(`security:${schoolId}`);
    invalidateSyncCache(`allSchool:${schoolId}`);
    invalidateSyncCache(`allSchoolStatic:${schoolId}`);
    return true;
  } catch (e) {
    logFirestoreIssue('Error saving defaultGps to Firestore', e);
    return false;
  }
}

/**
 * Batch-apply GPS coordinates & radius to multiple/all classes while strictly
 * preserving each class's existing shift, check-in hours, late minutes, excuse deadline,
 * and extra-shift (trái buổi) settings.
 */
export async function syncBatchApplyClassGps(
  targets: Array<{ lop: string; lat: number; lng: number; radius: number }>,
  schoolDefaultGps?: SchoolDefaultGps | null
): Promise<{ updatedCount: number; cloudSynced: boolean; quotaExceeded?: boolean }> {
  const schoolId = getSchoolId();
  const normalizedDefault = schoolDefaultGps
    ? normalizeSchoolDefaultGps({ ...schoolDefaultGps, updatedAt: Date.now() })
    : null;
  if (normalizedDefault) {
    setSchoolDefaultGps(normalizedDefault);
  }

  const schedules = getSchoolShiftSchedules();
  const pendingConfigs: Array<{ lop: string; slug: string; cfg: ClassConfig }> = [];
  for (const item of targets) {
    const clean = (item.lop || '').trim();
    if (!clean) continue;
    const slug = lopSlug(clean);
    const nextCfg = buildClassConfigWithGps(
      getClassConfig(clean),
      { lat: item.lat, lng: item.lng, radius: item.radius },
      schedules
    );
    setClassConfig(clean, nextCfg);
    invalidateSyncCache(`studentClass:${schoolId}:${slug}`);
    invalidateSyncCache(`studentClassMeta:${schoolId}:${slug}`);
    pendingConfigs.push({ lop: clean, slug, cfg: nextCfg });
  }

  try {
    const cols = getSchoolCollections(schoolId);
    if (normalizedDefault) {
      await setDoc(cols.securityRef, { defaultGps: normalizedDefault }, { merge: true });
      invalidateSyncCache(`security:${schoolId}`);
    }

    for (let i = 0; i < pendingConfigs.length; i += 400) {
      const chunk = pendingConfigs.slice(i, i + 400);
      const batch = writeBatch(dbLite);
      chunk.forEach((entry) => {
        batch.set(doc(cols.configsCol, entry.slug), { config: entry.cfg }, { merge: true });
      });
      await batch.commit();
    }
    invalidateSyncCache(`allSchool:${schoolId}`);
    invalidateSyncCache(`allSchoolStatic:${schoolId}`);
    return { updatedCount: pendingConfigs.length, cloudSynced: true };
  } catch (e) {
    logFirestoreIssue('Error batch applying class GPS to Firestore', e);
    return {
      updatedCount: pendingConfigs.length,
      cloudSynced: false,
      quotaExceeded: isQuotaExceededError(e),
    };
  }
}

/**
 * Save school display name (BGH setting) to Firestore & localStorage for a given school workspace
 */
async function invalidateServerSchoolCache(schoolId: string): Promise<void> {
  if (typeof window === 'undefined' || !schoolId) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    await fetch('/api/school-cache/invalidate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schoolId }),
      signal: controller.signal,
    });
    clearTimeout(timer);
  } catch {
    // Ignore cache invalidation network errors when offline
  }
}

export async function syncSaveSchoolDisplayName(name: string, targetSchoolId?: string): Promise<boolean> {
  const clean = (name || '').trim();
  if (!clean) return false;
  const schoolId = targetSchoolId || getSchoolId();

  try {
    localStorage.setItem(`sc_${schoolId}:${SCHOOL_DISPLAY_NAME_KEY}`, JSON.stringify(clean));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app_storage_updated', { detail: { key: SCHOOL_DISPLAY_NAME_KEY } }));
    }
  } catch (e) {
    // ignore
  }

  try {
    const cols = getSchoolCollections(schoolId);
    await setDoc(cols.securityRef, { schoolDisplayName: clean }, { merge: true });
    invalidateSyncCache(`security:${schoolId}`);
    await invalidateServerSchoolCache(schoolId);
    return true;
  } catch (e) {
    logFirestoreIssue('Error saving schoolDisplayName to Firestore', e);
    return false;
  }
}

/**
 * Save school custom logo (BGH setting) to Firestore & localStorage for a given school workspace
 */
export async function syncSaveSchoolLogo(logoDataUrl: string, targetSchoolId?: string): Promise<boolean> {
  const clean = (logoDataUrl || '').trim();
  const schoolId = targetSchoolId || getSchoolId();
  const version = clean ? String(Date.now()) : 'empty';

  try {
    localStorage.setItem(`sc_${schoolId}:${SCHOOL_LOGO_KEY}`, JSON.stringify(clean));
    localStorage.setItem(`sc_${schoolId}:${SCHOOL_LOGO_VERSION_KEY}`, JSON.stringify(version));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app_storage_updated', { detail: { key: SCHOOL_LOGO_KEY } }));
    }
  } catch (e) {
    // ignore
  }

  try {
    const cols = getSchoolCollections(schoolId);
    // Store bulky logo base64 in dedicated `branding` doc and keep `security/settings` tiny (<1KB)
    await Promise.all([
      setDoc(cols.brandingRef, { schoolLogo: clean, updatedAt: Date.now() }, { merge: true }),
      setDoc(cols.securityRef, { schoolLogo: '', schoolLogoVersion: version }, { merge: true }),
    ]);
    invalidateSyncCache(`security:${schoolId}`);
    await invalidateServerSchoolCache(schoolId);
    return true;
  } catch (e) {
    logFirestoreIssue('Error saving schoolLogo to Firestore', e);
    return false;
  }
}

/**
 * Append a real-time class operation log (GVCN or Student action) to localStorage and Firestore
 */
export async function syncAppendClassLog(
  lop: string,
  entry: Omit<ClassOperationLog, 'id' | 'lop' | 'timestamp' | 'date'> & {
    timestamp?: number;
    date?: string;
  }
): Promise<void> {
  const clean = resolveCanonicalLop(lop);
  if (!clean) return;
  const slug = lopSlug(clean);
  const ts = entry.timestamp || Date.now();
  const dateStr = entry.date || localDateKey(new Date(ts));
  let preparedLogPhoto: string | null = entry.photo || null;
  if (isInlinePhotoDataUrl(preparedLogPhoto)) {
    try {
      preparedLogPhoto = await uploadSeparatePhoto({
        dataUrl: preparedLogPhoto,
        lop: clean,
        date: dateStr,
        studentId: entry.actorId || 'log',
        kind: 'log',
      });
    } catch {
      // Never block log saving if photo offload hits cooldown; omit bulky raw base64 from class log
      preparedLogPhoto = null;
    }
  }

  const newLog: ClassOperationLog = {
    id: `${slug}-${ts}-${Math.random().toString(36).slice(2, 6)}`,
    lop: clean,
    date: dateStr,
    timestamp: ts,
    actorRole: entry.actorRole,
    actorName: entry.actorName,
    actorId: entry.actorId,
    actionTitle: entry.actionTitle,
    details: entry.details,
    photo: preparedLogPhoto,
    photoCaptureTime: entry.photoCaptureTime || null,
  };

  const mergeLogs = (lists: ClassOperationLog[][]): ClassOperationLog[] => {
    const byId = new Map<string, ClassOperationLog>();
    for (const list of lists) {
      for (const item of list) {
        if (item && item.id && !byId.has(item.id)) {
          byId.set(item.id, item);
        }
      }
    }
    return Array.from(byId.values())
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
      .slice(0, 120)
      .map((log, idx) =>
        idx >= 8 && log.photo && isInlinePhotoDataUrl(log.photo) ? { ...log, photo: null } : log
      );
  };

  const localUpdated = mergeLogs([[newLog], getClassLogs(clean)]);
  setClassLogs(clean, localUpdated);

  try {
    const cols = getSchoolCollections();
    const classRef = doc(cols.classesCol, slug);
    const snap = await getDoc(classRef).catch(() => null);
    const remoteLogs: ClassOperationLog[] =
      snap && snap.exists() && Array.isArray(snap.data()?.logs) ? snap.data().logs : [];
    const mergedLogs = mergeLogs([[newLog], remoteLogs, localUpdated]);
    setClassLogs(clean, mergedLogs);
    await setDoc(classRef, { lop: clean, logs: mergedLogs }, { merge: true });
  } catch (e) {
    logFirestoreIssue('Error saving class operation log to Firestore', e);
  }
}

/**
 * Clear class attendance data across Firestore (daysCol + checkinsCol + logs) and localStorage
 */
export async function syncClearClassAttendanceData(lop: string): Promise<void> {
  const clean = resolveCanonicalLop(lop);
  if (!clean) return;
  const slug = lopSlug(clean);
  const schoolId = getSchoolId();
  const prefix = `sc_${schoolId}:`;

  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (
        k &&
        k.startsWith(prefix) &&
        (k.includes(`day:${slug}:`) ||
          k.includes(`deviceUsage:${slug}:`) ||
          k.includes(`classLogs:${slug}`))
      ) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app_storage_updated', { detail: { key: `day:${slug}` } }));
    }
  } catch (e) {
    // ignore
  }

  try {
    const cols = getSchoolCollections(schoolId);
    const [daysSnap, checkinsSnap, photosSnap] = await Promise.all([
      getDocs(query(cols.daysCol, where('lop', '==', clean))),
      getDocs(query(cols.checkinsCol, where('lop', '==', clean))),
      getDocs(query(cols.photosCol, where('lop', '==', clean))),
    ]);
    const deletePromises: Promise<unknown>[] = [
      setDoc(doc(cols.classesCol, slug), { lop: clean, logs: [] }, { merge: true }),
    ];
    daysSnap.forEach((d) => deletePromises.push(deleteDoc(doc(cols.daysCol, d.id))));
    checkinsSnap.forEach((d) => deletePromises.push(deleteDoc(doc(cols.checkinsCol, d.id))));
    photosSnap.forEach((d) => deletePromises.push(deleteDoc(doc(cols.photosCol, d.id))));
    await Promise.all(deletePromises);
    invalidateSyncCache(`studentClass:${schoolId}:${slug}`);
    invalidateSyncCache(`teacherClass:${schoolId}:${slug}`);
    invalidateSyncCache(`allSchool:${schoolId}`);
  } catch (e) {
    logFirestoreIssue('Error clearing class attendance data from Firestore', e);
  }
}

export interface OldPhotoCleanupPreview {
  cutoffDate: string;
  photoCount: number;
  approxBytes: number;
  dayCount: number;
}

export interface OldPhotoCleanupSummary {
  cutoffDate: string;
  removedPhotosCount: number;
  freedBytesApprox: number;
  updatedDayDocs: number;
  updatedCheckinDocs: number;
  updatedClassLogDocs: number;
}

function getCutoffDateKey(retentionDays: number): string {
  const safeDays = Math.max(7, Math.floor(Number(retentionDays) || 30));
  const d = new Date();
  d.setDate(d.getDate() - safeDays);
  return localDateKey(d);
}

/**
 * Preview how many old photos exist locally before cutoffDate (strictly older than N days)
 */
export function previewOldPhotosCleanup(retentionDays: number): OldPhotoCleanupPreview {
  const cutoffDate = getCutoffDateKey(retentionDays);
  const schoolId = getSchoolId();
  const prefix = `sc_${schoolId}:`;
  let photoCount = 0;
  let approxBytes = 0;
  const affectedDays = new Set<string>();

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;

      const rel = k.slice(prefix.length);
      if (rel.startsWith('day:')) {
        const parts = rel.split(':');
        const dateStr = parts[parts.length - 1] || '';
        if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && dateStr < cutoffDate) {
          const day = sGet<DayData | null>(rel, null);
          if (day?.records) {
            let dayHasPhoto = false;
            Object.values(day.records).forEach((rec) => {
              if (rec?.excusePhoto) {
                photoCount++;
                approxBytes += isPhotoRef(rec.excusePhoto) ? 65_000 : rec.excusePhoto.length;
                dayHasPhoto = true;
              }
              if (rec?.proxyPhoto) {
                photoCount++;
                approxBytes += isPhotoRef(rec.proxyPhoto) ? 65_000 : rec.proxyPhoto.length;
                dayHasPhoto = true;
              }
            });
            if (dayHasPhoto) affectedDays.add(rel);
          }
        }
      } else if (rel.startsWith('classLogs:')) {
        const logs = sGet<ClassOperationLog[]>(rel, []);
        logs.forEach((log) => {
          if (log?.date && log.date < cutoffDate && log.photo) {
            photoCount++;
            approxBytes += isPhotoRef(log.photo) ? 65_000 : log.photo.length;
          }
        });
      }
    }
  } catch (e) {
    // ignore storage read error
  }

  return {
    cutoffDate,
    photoCount,
    approxBytes,
    dayCount: affectedDays.size,
  };
}

/**
 * Delete ONLY old proof photos (> retentionDays) from Firestore & localStorage,
 * keeping 100% of attendance statuses, reasons, EXIF capture timestamps, and history logs intact.
 */
export async function syncCleanupOldPhotosOnly(
  retentionDays: number
): Promise<OldPhotoCleanupSummary> {
  const cutoffDate = getCutoffDateKey(retentionDays);
  const schoolId = getSchoolId();
  const prefix = `sc_${schoolId}:`;

  let localRemovedPhotos = 0;
  let localFreedBytes = 0;

  // 1. Clean localStorage cache first so BGH UI & cache update immediately
  try {
    const keysToCheck: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        keysToCheck.push(k.slice(prefix.length));
      }
    }

    for (const rel of keysToCheck) {
      if (rel.startsWith('day:')) {
        const parts = rel.split(':');
        const dateStr = parts[parts.length - 1] || '';
        if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && dateStr < cutoffDate) {
          const day = sGet<DayData | null>(rel, null);
          if (day?.records) {
            let changed = false;
            const nextRecords: Record<string, AttendanceRecord> = {};
            Object.entries(day.records).forEach(([sId, rec]) => {
              if (!rec) return;
              if (rec.excusePhoto || rec.proxyPhoto) {
                if (rec.excusePhoto) {
                  localRemovedPhotos++;
                  localFreedBytes += rec.excusePhoto.length;
                }
                if (rec.proxyPhoto) {
                  localRemovedPhotos++;
                  localFreedBytes += rec.proxyPhoto.length;
                }
                nextRecords[sId] = {
                  ...rec,
                  ...(rec.excusePhoto ? { excusePhoto: null } : {}),
                  ...(rec.proxyPhoto ? { proxyPhoto: null } : {}),
                };
                changed = true;
              } else {
                nextRecords[sId] = rec;
              }
            });
            if (changed) {
              sSet(rel, { ...day, records: nextRecords });
            }
          }
        }
      } else if (rel.startsWith('classLogs:')) {
        const logs = sGet<ClassOperationLog[]>(rel, []);
        let changed = false;
        const nextLogs = logs.map((log) => {
          if (log?.date && log.date < cutoffDate && log.photo) {
            localRemovedPhotos++;
            localFreedBytes += log.photo.length;
            changed = true;
            return { ...log, photo: null };
          }
          return log;
        });
        if (changed) {
          sSet(rel, nextLogs);
        }
      }
    }
  } catch (e) {
    console.warn('Error cleaning old photos from localStorage:', e);
  }

  // 2. Clean Firestore documents (daysCol, checkinsCol, classesCol logs) in chunks of 400
  let remoteRemovedPhotos = 0;
  let remoteFreedBytes = 0;
  let updatedDayDocs = 0;
  let updatedCheckinDocs = 0;
  let updatedClassLogDocs = 0;

  try {
    const cols = getSchoolCollections();
    const [daysSnap, checkinsSnap, classesSnap, photosSnap] = await Promise.all([
      getDocs(query(cols.daysCol, where('date', '<', cutoffDate))),
      getDocs(query(cols.checkinsCol, where('date', '<', cutoffDate))),
      getDocs(cols.classesCol),
      getDocs(query(cols.photosCol, where('date', '<', cutoffDate))),
    ]);

    const pendingOps: Array<
      | { type: 'set'; ref: ReturnType<typeof doc>; data: Record<string, unknown> }
      | { type: 'delete'; ref: ReturnType<typeof doc> }
    > = [];

    photosSnap.forEach((d) => {
      const data = d.data();
      const bytes = typeof data?.sizeBytes === 'number' ? data.sizeBytes : String(data?.dataUrl || '').length;
      remoteRemovedPhotos++;
      remoteFreedBytes += bytes;
      pendingOps.push({
        type: 'delete',
        ref: doc(cols.photosCol, d.id),
      });
    });

    daysSnap.forEach((d) => {
      const data = d.data();
      const records = (data?.records || {}) as Record<string, AttendanceRecord>;
      let changed = false;
      const nextRecords: Record<string, AttendanceRecord> = {};

      Object.entries(records).forEach(([sId, rec]) => {
        if (!rec) return;
        if (rec.excusePhoto || rec.proxyPhoto) {
          if (rec.excusePhoto && !isPhotoRef(rec.excusePhoto)) {
            remoteRemovedPhotos++;
            remoteFreedBytes += rec.excusePhoto.length;
          }
          if (rec.proxyPhoto && !isPhotoRef(rec.proxyPhoto)) {
            remoteRemovedPhotos++;
            remoteFreedBytes += rec.proxyPhoto.length;
          }
          nextRecords[sId] = {
            ...rec,
            ...(rec.excusePhoto ? { excusePhoto: null } : {}),
            ...(rec.proxyPhoto ? { proxyPhoto: null } : {}),
          };
          changed = true;
        } else {
          nextRecords[sId] = rec;
        }
      });

      if (changed) {
        updatedDayDocs++;
        pendingOps.push({
          type: 'set',
          ref: doc(cols.daysCol, d.id),
          data: { records: nextRecords },
        });
      }
    });

    checkinsSnap.forEach((d) => {
      const data = d.data() as ShardedCheckinDoc;
      const rec = data?.record;
      if (rec && (rec.excusePhoto || rec.proxyPhoto)) {
        if (rec.excusePhoto && !isPhotoRef(rec.excusePhoto)) {
          remoteRemovedPhotos++;
          remoteFreedBytes += rec.excusePhoto.length;
        }
        if (rec.proxyPhoto && !isPhotoRef(rec.proxyPhoto)) {
          remoteRemovedPhotos++;
          remoteFreedBytes += rec.proxyPhoto.length;
        }
        updatedCheckinDocs++;
        pendingOps.push({
          type: 'set',
          ref: doc(cols.checkinsCol, d.id),
          data: {
            record: {
              ...rec,
              ...(rec.excusePhoto ? { excusePhoto: null } : {}),
              ...(rec.proxyPhoto ? { proxyPhoto: null } : {}),
            },
          },
        });
      }
    });

    classesSnap.forEach((d) => {
      const data = d.data();
      const logs = Array.isArray(data?.logs) ? (data.logs as ClassOperationLog[]) : null;
      if (!logs) return;
      let changed = false;
      const nextLogs = logs.map((log) => {
        if (log?.date && log.date < cutoffDate && log.photo) {
          if (!isPhotoRef(log.photo)) {
            remoteRemovedPhotos++;
            remoteFreedBytes += log.photo.length;
          }
          changed = true;
          return { ...log, photo: null };
        }
        return log;
      });
      if (changed) {
        updatedClassLogDocs++;
        pendingOps.push({
          type: 'set',
          ref: doc(cols.classesCol, d.id),
          data: { logs: nextLogs },
        });
      }
    });

    // Commit in batches of 400 to respect Firestore 500-op batch limit
    for (let i = 0; i < pendingOps.length; i += 400) {
      const chunk = pendingOps.slice(i, i + 400);
      const batch = writeBatch(dbLite);
      chunk.forEach((op) => {
        if (op.type === 'delete') {
          batch.delete(op.ref);
        } else {
          batch.set(op.ref, op.data, { merge: true });
        }
      });
      await batch.commit();
    }
  } catch (e) {
    logFirestoreIssue('Error cleaning old photos from Firestore', e);
    throw e;
  }

  return {
    cutoffDate,
    removedPhotosCount: Math.max(remoteRemovedPhotos, localRemovedPhotos),
    freedBytesApprox: Math.max(remoteFreedBytes, localFreedBytes),
    updatedDayDocs,
    updatedCheckinDocs,
    updatedClassLogDocs,
  };
}

export async function syncDeleteLop(lop: string): Promise<void> {
  const clean = resolveCanonicalLop(lop);
  if (!clean) return;
  const slug = lopSlug(clean);
  const schoolId = getSchoolId();
  const prefix = `sc_${schoolId}:`;

  const list = sGet<string[]>(ROSTER_LIST_KEY, []);
  const filtered = list.filter((l) => l.toLowerCase() !== clean.toLowerCase());
  sSet(ROSTER_LIST_KEY, filtered);

  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (
        k &&
        k.startsWith(prefix) &&
        (k.includes(`day:${slug}:`) ||
          k.includes(`deviceUsage:${slug}:`) ||
          k.includes(`classPin:${slug}`) ||
          k.includes(`roster:${slug}`) ||
          k.includes(`classLogs:${slug}`) ||
          k.includes(`classConfig:${slug}`) ||
          k.includes(`reportConfirmations:${slug}`) ||
          k.includes(`classDevices:${slug}`))
      ) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch (e) {
    // ignore
  }

  try {
    const cols = getSchoolCollections(schoolId);
    await Promise.all([
      deleteDoc(doc(cols.classesCol, slug)),
      deleteDoc(doc(cols.rostersCol, slug)),
      deleteDoc(doc(cols.configsCol, slug)),
      deleteDoc(doc(cols.pinsCol, slug)),
      updateClassIndexDoc(filtered),
    ]);

    const [daysSnap, checkinsSnap, photosSnap] = await Promise.all([
      getDocs(query(cols.daysCol, where('lop', '==', clean))),
      getDocs(query(cols.checkinsCol, where('lop', '==', clean))),
      getDocs(query(cols.photosCol, where('lop', '==', clean))),
    ]);
    const deletePromises: Promise<void>[] = [];
    daysSnap.forEach((d) => deletePromises.push(deleteDoc(doc(cols.daysCol, d.id))));
    checkinsSnap.forEach((d) => deletePromises.push(deleteDoc(doc(cols.checkinsCol, d.id))));
    photosSnap.forEach((d) => deletePromises.push(deleteDoc(doc(cols.photosCol, d.id))));
    await Promise.all(deletePromises);
    invalidateSyncCache(`studentClass:${schoolId}:${slug}`);
    invalidateSyncCache(`teacherClass:${schoolId}:${slug}`);
    invalidateSyncCache(`allSchool:${schoolId}`);
    invalidateSyncCache(`classIndex:${schoolId}`);
  } catch (e) {
    logFirestoreIssue('Error deleting class from Firestore', e);
  }
}

/**
 * Setup real-time listener for a SINGLE class and date (used by TeacherView).
 * Combines daysCol doc + sharded checkinsCol + class config/roster/logs for that class.
 * Automatically falls back to lightweight REST polling if WebChannel Listen/channel is blocked.
 */
export function subscribeDayData(
  lop: string,
  date: string,
  onUpdate: (day: DayData) => void
): () => void {
  const clean = resolveCanonicalLop(lop);
  if (!clean || !date) return () => {};
  const slug = lopSlug(clean);
  const docId = `${slug}_${date}`;

  let disposed = false;
  const unsubs: (() => void)[] = [];
  let pollTimer: number | null = null;

  let latestBaseDay: DayData = sGet<DayData>(`day:${slug}:${date}`, { status: 'open', records: {} });
  let latestCheckins: ShardedCheckinDoc[] = [];
  let hasRemoteDayDoc = false;

  const emitMerged = () => {
    if (disposed) return;
    if (!hasRemoteDayDoc && latestCheckins.length === 0) {
      sRemove(`day:${slug}:${date}`);
      onUpdate({ status: 'open', records: {} });
      return;
    }
    const merged = mergeDayWithCheckins(latestBaseDay, latestCheckins);
    sSet(`day:${slug}:${date}`, merged);
    onUpdate(merged);
  };

  void (async () => {
    // For past/historical dates, do a single lightweight REST fetch instead of attaching 5 live WebChannel streams
    const todayKey = localDateKey();
    const isTodayDate = date === todayKey || date === `${todayKey}_extra`;
    if (!isTodayDate) {
      if (!isInQuotaCooldown() && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        const day = await syncGetDayData(clean, date);
        if (!disposed) onUpdate(day);
      }
      return;
    }

    const canStream = await probeWatchStreamSupport();
    if (disposed) return;

    if (canStream) {
      const cols = getSchoolRealtimeCollections();
      unsubs.push(
        onSnapshot(
          rtDoc(cols.daysCol, docId),
          (snap) => {
            if (snap.exists()) {
              hasRemoteDayDoc = true;
              const data = snap.data();
              latestBaseDay = {
                status: data.status || 'open',
                closedAt: data.closedAt,
                records: data.records || {},
                deletedAt: data.deletedAt || undefined,
                dailyReportSignoff: data.dailyReportSignoff || undefined,
              };
            } else {
              hasRemoteDayDoc = false;
              latestBaseDay = { status: 'open', records: {} };
            }
            emitMerged();
          },
          (err) => {
            logFirestoreIssue('Day data snapshot error', err);
          }
        )
      );

      const checkinsQuery = rtQuery(
        cols.checkinsCol,
        rtWhere('lop', '==', clean),
        rtWhere('date', '==', date)
      );
      unsubs.push(
        onSnapshot(
          checkinsQuery,
          (snap) => {
            const next: ShardedCheckinDoc[] = [];
            snap.forEach((d) => next.push(d.data() as ShardedCheckinDoc));
            latestCheckins = next;
            emitMerged();
          },
          (err) => {
            logFirestoreIssue('Checkins snapshot error', err);
          }
        )
      );

      // Keep ONLY the 2 lightweight attendance listeners (days + checkins for this 1 class today).
      // Removed 3 extra listeners (configs, rosters, classes) to save 120 continuous streams across 40 GVCNs.
      if (disposed) {
        unsubs.forEach((u) => {
          try {
            u();
          } catch {
            // ignore
          }
        });
      }
      return;
    }

    const pullRest = async () => {
      if (
        disposed ||
        isInQuotaCooldown() ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      ) {
        return;
      }
      const day = await syncGetDayData(clean, date);
      if (!disposed) onUpdate(day);
    };
    void pullRest();
    if (typeof window !== 'undefined') {
      pollTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible' && !isInQuotaCooldown()) {
          void pullRest();
        }
      }, 90_000);
    }
  })();

  return () => {
    disposed = true;
    if (pollTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(pollTimer);
    }
    unsubs.forEach((u) => {
      try {
        u();
      } catch {
        // ignore
      }
    });
  };
}

/**
 * Quota-optimized synchronization for Admin / Union (BGH / Đoàn trường).
 * Replaces 7 continuous whole-school `onSnapshot` streams (which pushed thousands of realtime update units
 * on every student check-in) with:
 *   1. One initial lightweight REST sync (`syncFromFirestore(false)`, caching static rosters/configs for 60 min).
 *   2. Periodic visible-tab incremental delta sync every 2 minutes using `where('updatedAt', '>', lastCursor)`
 *      (single-field index, fetches ONLY brand-new check-ins since the last tick, 0 realtime update units).
 *   3. Instant full refresh anytime via the "Làm mới" button (`syncFromFirestore(true)`).
 */
export function subscribeAllSchoolData(onUpdate: () => void): () => void {
  let disposed = false;
  let pollTimer: number | null = null;
  let lastDeltaCursor = Date.now() - 5_000;
  let deltaTickCount = 0;

  const pullIncrementalDelta = async () => {
    if (
      disposed ||
      isInQuotaCooldown() ||
      (typeof navigator !== 'undefined' && navigator.onLine === false) ||
      (typeof document !== 'undefined' && document.visibilityState !== 'visible')
    ) {
      return;
    }

    try {
      const schoolId = getSchoolId();
      const cols = getSchoolCollections(schoolId);
      const todayStr = localDateKey();
      const todaySessionDates = [todayStr, `${todayStr}_extra`];
      deltaTickCount += 1;

      // Single-field query on `updatedAt` fetches ONLY newly written check-ins since last tick
      const [newCheckinsSnap, todayDaysSnap] = await Promise.all([
        getDocs(query(cols.checkinsCol, where('updatedAt', '>', lastDeltaCursor))),
        // Refresh compact class-day status docs every 2nd tick (4 min) to pick up GVCN edits/closes
        deltaTickCount % 2 === 0
          ? getDocs(query(cols.daysCol, where('date', 'in', todaySessionDates)))
          : Promise.resolve(null),
      ]);

      let changed = false;
      let nextMaxCursor = lastDeltaCursor;

      if (todayDaysSnap) {
        todayDaysSnap.forEach((d) => {
          const data = d.data();
          if (data && data.lop && data.date) {
            const canonical = resolveCanonicalLop(data.lop);
            const sl = lopSlug(canonical);
            const dayKey = `day:${sl}:${data.date}`;
            const prevLocal = sGet<DayData | null>(dayKey, null);
            const remoteDay: DayData = {
              status: data.status || 'open',
              closedAt: data.closedAt || undefined,
              records: data.records || {},
              deletedAt: data.deletedAt || undefined,
              dailyReportSignoff: data.dailyReportSignoff || undefined,
            };
            sSet(dayKey, mergeRemoteDayKeepingLocalShards(remoteDay, prevLocal));
            changed = true;
          }
        });
      }

      const groupedNew: Record<string, ShardedCheckinDoc[]> = {};
      newCheckinsSnap.forEach((d) => {
        const item = d.data() as ShardedCheckinDoc;
        if (item && item.lop && item.date && item.studentId && item.record) {
          const canonical = resolveCanonicalLop(item.lop);
          const sl = lopSlug(canonical);
          const dayKey = `day:${sl}:${item.date}`;
          if (!groupedNew[dayKey]) groupedNew[dayKey] = [];
          groupedNew[dayKey].push(item);
          if (typeof item.updatedAt === 'number' && item.updatedAt > nextMaxCursor) {
            nextMaxCursor = item.updatedAt;
          }
        }
      });

      Object.entries(groupedNew).forEach(([dayKey, items]) => {
        const baseDay = sGet<DayData>(dayKey, { status: 'open', records: {} });
        const merged = mergeDayWithCheckins(baseDay, items);
        sSet(dayKey, merged);
        changed = true;
      });

      if (nextMaxCursor > lastDeltaCursor) {
        lastDeltaCursor = nextMaxCursor;
      }

      if (changed && !disposed) {
        onUpdate();
      }
    } catch (err) {
      logFirestoreIssue('Admin/Union incremental delta sync warning', err);
    }
  };

  void (async () => {
    const startedAt = Date.now() - 5_000;
    if (!isInQuotaCooldown() && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      await syncFromFirestore(false);
      lastDeltaCursor = startedAt;
      if (!disposed) onUpdate();
    }

    if (!disposed && typeof window !== 'undefined') {
      pollTimer = window.setInterval(() => {
        void pullIncrementalDelta();
      }, 120_000);
    }
  })();

  return () => {
    disposed = true;
    if (pollTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(pollTimer);
    }
  };
}
