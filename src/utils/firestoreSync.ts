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
import { db, dbLite, probeWatchStreamSupport, resetWatchProbeCache } from '../lib/firebase';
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
  MAX_LATE_DAYS_KEY,
  DEFAULT_MAX_LATE_DAYS,
  SCHOOL_DISPLAY_NAME_KEY,
  SCHOOL_LOGO_KEY,
  sSet,
  sGet,
  lopSlug,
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

const READ_SYNC_TTL_MS = 20_000;
const QUOTA_COOLDOWN_MS = 60_000;
const OFFLINE_COOLDOWN_MS = 4_000;
const inFlightSyncMap = new Map<string, Promise<unknown>>();
const lastSuccessSyncAtMap = new Map<string, number>();
let quotaCooldownUntil = 0;
let offlineCooldownUntil = 0;
let syncIssueSeq = 0;
let lastWarnLogAt = 0;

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
    /quota limit exceeded|quota exceeded|resource-exhausted/i.test(msg)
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
    /client is offline|could not reach cloud firestore backend|failed to get document because the client is offline|request failed with error:\s*undefined|failed to fetch|networkerror|load failed|aborted/i.test(
      msg
    )
  );
}

function logFirestoreIssue(context: string, err: unknown): void {
  syncIssueSeq += 1;
  if (isQuotaExceededError(err)) {
    quotaCooldownUntil = Math.max(quotaCooldownUntil, Date.now() + QUOTA_COOLDOWN_MS);
    const now = Date.now();
    if (now - lastWarnLogAt > 15_000) {
      lastWarnLogAt = now;
      console.warn(
        `[Firestore] ${context}: Quota limit reached — using cached local data during cooldown.`
      );
    }
    return;
  }
  if (isOfflineError(err)) {
    offlineCooldownUntil = Math.max(offlineCooldownUntil, Date.now() + OFFLINE_COOLDOWN_MS);
    const now = Date.now();
    if (now - lastWarnLogAt > 15_000) {
      lastWarnLogAt = now;
      console.warn(`[Firestore] ${context}: Client offline — operating from local cache.`);
    }
    return;
  }
  console.warn(`[Firestore] ${context}:`, err);
}

function invalidateSyncCache(prefix?: string): void {
  if (!prefix) {
    lastSuccessSyncAtMap.clear();
    return;
  }
  for (const key of Array.from(lastSuccessSyncAtMap.keys())) {
    if (key.startsWith(prefix)) {
      lastSuccessSyncAtMap.delete(key);
    }
  }
}

async function runDeduplicatedSync<T>(
  cacheKey: string,
  fn: () => Promise<T>,
  fallbackValue: () => T,
  options?: { force?: boolean; ttlMs?: number }
): Promise<T> {
  const force = Boolean(options?.force);
  const ttlMs = options?.ttlMs ?? READ_SYNC_TTL_MS;
  const now = Date.now();

  if (!force && (now < quotaCooldownUntil || now < offlineCooldownUntil)) {
    return fallbackValue();
  }

  if (!force) {
    const lastOk = lastSuccessSyncAtMap.get(cacheKey) || 0;
    if (now - lastOk < ttlMs) {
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
        lastSuccessSyncAtMap.set(cacheKey, Date.now());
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
    classIndexRef: doc(dbLite, `school_${schoolId}_security`, 'classIndex'),
    pinsCol: collection(dbLite, `school_${schoolId}_pins`),
    specialRulesCol: collection(dbLite, `school_${schoolId}_special_rules`),
    pendingDevicesCol: collection(dbLite, `school_${schoolId}_pending_devices`),
    studentDevicesCol: collection(dbLite, `school_${schoolId}_student_devices`),
    deviceOwnersCol: collection(dbLite, `school_${schoolId}_device_owners`),
  };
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

async function updateClassIndexDoc(classNames: string[]): Promise<void> {
  try {
    const cols = getSchoolCollections();
    const sorted = Array.from(new Set(classNames.filter(Boolean))).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true })
    );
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
            sSet(MASTER_PIN_KEY, secData.masterPin);
          }
          if (secData?.schoolDisplayName) {
            sSet(SCHOOL_DISPLAY_NAME_KEY, secData.schoolDisplayName);
          }
          if (secData?.schoolLogo !== undefined) {
            sSet(SCHOOL_LOGO_KEY, secData.schoolLogo || '');
          }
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
    { force }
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
          list.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
          if (list.length > 0) {
            sSet(ROSTER_LIST_KEY, list);
          }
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
        lopList.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        if (lopList.length > 0) {
          sSet(ROSTER_LIST_KEY, lopList);
          await setDoc(cols.classIndexRef, { classNames: lopList }, { merge: true });
        }
        return lopList;
      } catch (e) {
        logFirestoreIssue('Error syncing class index list', e);
        return sGet<string[]>(ROSTER_LIST_KEY, []);
      }
    },
    () => sGet<string[]>(ROSTER_LIST_KEY, []),
    { force }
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
 * Fetch only 1 class's roster, config, and today's day doc for StudentView (~3 reads)
 * Supports case-insensitive class slug resolution (so old QR links like ?lop=10a1 always match 10A1)
 * and never caches an unconfigured/missing class config in the dedup map.
 */
export async function syncStudentClassData(lop: string, force = false): Promise<void> {
  const clean = (lop || '').trim();
  if (!clean) return;
  const schoolId = getSchoolId();
  const slug = lopSlug(clean);
  const today = localDateKey();
  const cacheKey = `studentClass:${schoolId}:${slug}:${today}`;

  return runDeduplicatedSync<void>(
    cacheKey,
    async () => {
      let hasValidConfig = false;
      try {
        const cols = getSchoolCollections(schoolId);

        // Build candidate class slugs (exact, uppercase, and known classIndex case-insensitive match)
        const candidateSlugs: string[] = [slug];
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

        let resolvedSlug = slug;
        let [rosterDoc, configDoc, dayDoc, extraDayDoc] = await Promise.all([
          getDoc(doc(cols.rostersCol, slug)),
          getDoc(doc(cols.configsCol, slug)),
          getDoc(doc(cols.daysCol, `${slug}_${today}`)),
          getDoc(doc(cols.daysCol, `${slug}_${today}_extra`)),
        ]);

        // Fallback to alternate casing slugs if primary config or roster doc was not found
        if (!configDoc.exists() || !rosterDoc.exists()) {
          for (const altSlug of candidateSlugs.slice(1)) {
            const [altRoster, altConfig] = await Promise.all([
              !rosterDoc.exists() ? getDoc(doc(cols.rostersCol, altSlug)) : Promise.resolve(rosterDoc),
              !configDoc.exists() ? getDoc(doc(cols.configsCol, altSlug)) : Promise.resolve(configDoc),
            ]);
            if (altConfig.exists() || altRoster.exists()) {
              resolvedSlug = altSlug;
              if (!rosterDoc.exists() && altRoster.exists()) rosterDoc = altRoster;
              if (!configDoc.exists() && altConfig.exists()) configDoc = altConfig;
              if (!dayDoc.exists()) {
                dayDoc = await getDoc(doc(cols.daysCol, `${altSlug}_${today}`));
              }
              if (!extraDayDoc.exists()) {
                extraDayDoc = await getDoc(doc(cols.daysCol, `${altSlug}_${today}_extra`));
              }
              break;
            }
          }
        }

        if (rosterDoc.exists() && rosterDoc.data().students) {
          const students = rosterDoc.data().students;
          sSet('roster:' + resolvedSlug, students);
          if (resolvedSlug !== slug) {
            sSet('roster:' + slug, students);
          }
        }
        if (configDoc.exists() && configDoc.data().config) {
          const cfg = configDoc.data().config as ClassConfig;
          sSet('classConfig:' + resolvedSlug, cfg);
          if (resolvedSlug !== slug) {
            sSet('classConfig:' + slug, cfg);
          }
          if (cfg && (cfg.lat !== 0 || cfg.enableExtraShift)) {
            hasValidConfig = true;
          }
        }
        if (dayDoc.exists()) {
          const data = dayDoc.data();
          const existingLocal = sGet<DayData | null>(`day:${slug}:${today}`, null);
          const dayData: DayData = {
            status: data.status || 'open',
            closedAt: data.closedAt || undefined,
            records: {
              ...(existingLocal?.records || {}),
              ...(data.records || {}),
            },
            deletedAt: data.deletedAt || undefined,
            dailyReportSignoff: data.dailyReportSignoff || existingLocal?.dailyReportSignoff || undefined,
          };
          sSet(`day:${resolvedSlug}:${today}`, dayData);
          if (resolvedSlug !== slug) {
            sSet(`day:${slug}:${today}`, dayData);
          }
        }
        if (extraDayDoc.exists()) {
          const data = extraDayDoc.data();
          const existingLocal = sGet<DayData | null>(`day:${slug}:${today}_extra`, null);
          const extraDayData: DayData = {
            status: data.status || 'open',
            closedAt: data.closedAt || undefined,
            records: {
              ...(existingLocal?.records || {}),
              ...(data.records || {}),
            },
            deletedAt: data.deletedAt || undefined,
            dailyReportSignoff: data.dailyReportSignoff || existingLocal?.dailyReportSignoff || undefined,
          };
          sSet(`day:${resolvedSlug}:${today}_extra`, extraDayData);
          if (resolvedSlug !== slug) {
            sSet(`day:${slug}:${today}_extra`, extraDayData);
          }
        }
      } catch (e) {
        logFirestoreIssue('Error syncing student class data', e);
      } finally {
        // Never lock out retries if config wasn't found yet (e.g. GVCN just saved it moments later)
        if (!hasValidConfig) {
          queueMicrotask(() => {
            lastSuccessSyncAtMap.delete(cacheKey);
          });
        }
      }
    },
    () => undefined,
    { force }
  );
}

/**
 * Ultra-lightweight bootstrap for Student Role (avoids downloading all 45 classes / 1,700 students!)
 * Total Firestore reads: ~5 reads instead of 200+ reads + 0 whole-school real-time listeners.
 */
export async function syncStudentBootstrap(preferredLop?: string): Promise<void> {
  await syncSchoolSecuritySettings();
  const list = await syncClassIndexList();
  const cleanPreferred = (preferredLop || '').trim();
  const matched = cleanPreferred
    ? list.find((l) => l.toLowerCase() === cleanPreferred.toLowerCase()) || cleanPreferred
    : '';
  const target = matched || list[0] || '';
  if (target) {
    await syncStudentClassData(target);
  }
}

/**
 * Fetch ONLY a specific student's sharded check-in/excuse docs (for their status & excuse history)
 */
export async function syncStudentSelfCheckins(lop: string, studentId: string): Promise<void> {
  const cleanLop = (lop || '').trim();
  const cleanId = (studentId || '').trim();
  if (!cleanLop || !cleanId) return;
  if (Date.now() < quotaCooldownUntil) return;
  const slug = lopSlug(cleanLop);

  try {
    const cols = getSchoolCollections();
    const q = query(
      cols.checkinsCol,
      where('lop', '==', cleanLop),
      where('studentId', '==', cleanId)
    );
    const snap = await getDocs(q);
    snap.forEach((d) => {
      const item = d.data() as ShardedCheckinDoc;
      if (!item || !item.date || !item.record) return;
      const key = `day:${slug}:${item.date}`;
      const localDay = sGet<DayData>(key, { status: 'open', records: {} });
      const merged = mergeDayWithCheckins(localDay, [item]);
      if (checkAndApplyDebtExpiration(cleanLop, item.date, merged)) {
        // Save expired state back for this student
        syncSaveSingleStudentRecord(cleanLop, item.date, cleanId, merged.records[cleanId]);
      } else {
        sSet(key, merged);
      }
    });
  } catch (e) {
    logFirestoreIssue('Error syncing student self checkins', e);
  }
}

/**
 * Sync data scoped strictly to 1 class for TeacherView (roster, config, pin, logs, specialRules, pendingDevices, and that class's days)
 */
export async function syncTeacherClassContext(lop: string, force = false): Promise<void> {
  const clean = (lop || '').trim();
  if (!clean) return;
  const schoolId = getSchoolId();
  const slug = lopSlug(clean);

  return runDeduplicatedSync<void>(
    `teacherClass:${schoolId}:${slug}`,
    async () => {
      try {
        await syncSchoolSecuritySettings();
        await syncClassIndexList();
        const cols = getSchoolCollections(schoolId);

        const [classDoc, rosterDoc, configDoc, pinDoc, daysSnap, checkinsSnap] = await Promise.all([
          getDoc(doc(cols.classesCol, slug)),
          getDoc(doc(cols.rostersCol, slug)),
          getDoc(doc(cols.configsCol, slug)),
          getDoc(doc(cols.pinsCol, slug)),
          getDocs(query(cols.daysCol, where('lop', '==', clean))),
          getDocs(query(cols.checkinsCol, where('lop', '==', clean))),
        ]);

        if (classDoc.exists() && Array.isArray(classDoc.data()?.logs)) {
          setClassLogs(clean, classDoc.data().logs);
        }
        if (rosterDoc.exists() && rosterDoc.data().students) {
          sSet('roster:' + slug, rosterDoc.data().students);
        }
        if (configDoc.exists() && configDoc.data().config) {
          sSet('classConfig:' + slug, configDoc.data().config);
        }
        if (configDoc.exists() && configDoc.data().reportConfirmations) {
          sSet('reportConfirmations:' + slug, configDoc.data().reportConfirmations);
        }
        if (pinDoc.exists() && pinDoc.data().pin !== undefined && pinDoc.data().pin !== null) {
          const normPin = String(pinDoc.data().pin).trim();
          if (normPin) sSet('classPin:' + slug, normPin);
        }

        const checkinsByDate: Record<string, ShardedCheckinDoc[]> = {};
        checkinsSnap.forEach((d) => {
          const item = d.data() as ShardedCheckinDoc;
          if (item && item.date) {
            if (!checkinsByDate[item.date]) checkinsByDate[item.date] = [];
            checkinsByDate[item.date].push(item);
          }
        });

        const seenDates = new Set<string>();
        daysSnap.forEach((d) => {
          const data = d.data();
          if (data && data.date) {
            seenDates.add(data.date);
            const baseDay: DayData = {
              status: data.status || 'open',
              closedAt: data.closedAt || undefined,
              records: data.records || {},
              deletedAt: data.deletedAt || undefined,
              dailyReportSignoff: data.dailyReportSignoff || undefined,
            };
            const merged = mergeDayWithCheckins(baseDay, checkinsByDate[data.date] || []);
            if (checkAndApplyDebtExpiration(clean, data.date, merged)) {
              syncSaveDayData(clean, data.date, merged);
            } else {
              sSet(`day:${slug}:${data.date}`, merged);
            }
          }
        });

        // Also hydrate dates that exist ONLY in sharded checkinsCol
        Object.entries(checkinsByDate).forEach(([dateStr, items]) => {
          if (!seenDates.has(dateStr)) {
            const merged = mergeDayWithCheckins({ status: 'open', records: {} }, items);
            if (checkAndApplyDebtExpiration(clean, dateStr, merged)) {
              syncSaveDayData(clean, dateStr, merged);
            } else {
              sSet(`day:${slug}:${dateStr}`, merged);
            }
          }
        });

        await Promise.all([syncGetSpecialRules(), syncGetPendingDevices()]);
      } catch (e) {
        logFirestoreIssue('Error syncing teacher class context', e);
      }
    },
    () => undefined,
    { force }
  );
}

/**
 * Fetch all pending device requests
 */
export async function syncGetPendingDevices(): Promise<PendingDeviceRequest[]> {
  if (Date.now() < quotaCooldownUntil) {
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
}): Promise<DeviceVerifyResult> {
  const { lop, studentId, fingerprint } = params;
  const cleanId = studentId.trim();
  const cleanIdLower = cleanId.toLowerCase();
  const studentDocId = safeStudentDeviceDocId(lop, cleanId);
  const deviceDocId = safeDeviceOwnerDocId(fingerprint);
  const localBindingKey = `studentDeviceBinding:${studentDocId}`;
  const localOwnerKey = `deviceOwner:${deviceDocId}`;

  const evaluatePair = (
    studentBinding: StudentDeviceBinding | null,
    deviceOwner: DeviceOwnerRecord | null
  ): DeviceVerifyResult => {
    // Chiều 2: Máy này đang thuộc về học sinh KHÁC
    if (
      deviceOwner &&
      (deviceOwner.lop !== lop || deviceOwner.studentId.trim().toLowerCase() !== cleanIdLower)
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

  if (Date.now() < quotaCooldownUntil) {
    const cachedBinding = sGet<StudentDeviceBinding | null>(localBindingKey, null);
    const cachedOwner = sGet<DeviceOwnerRecord | null>(localOwnerKey, null);
    return evaluatePair(cachedBinding, cachedOwner);
  }

  try {
    const cols = getSchoolCollections();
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
      (deviceOwner.lop !== lop || deviceOwner.studentId.trim().toLowerCase() !== cleanIdLower)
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

    // Cập nhật cache local
    if (studentBinding) sSet(localBindingKey, studentBinding);
    if (deviceOwner) sSet(localOwnerKey, deviceOwner);

    return evaluatePair(studentBinding, deviceOwner);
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
  const { lop, studentId, studentName, fingerprint, deviceLabel } = params;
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

  const classMap = getClassDeviceBindings(lop);
  classMap[cleanId.toLowerCase()] = binding;
  setClassDeviceBindings(lop, classMap);

  try {
    const cols = getSchoolCollections();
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
  if (!lop) return {};
  if (Date.now() < quotaCooldownUntil) {
    return getClassDeviceBindings(lop);
  }
  try {
    const cols = getSchoolCollections();
    const q = query(cols.studentDevicesCol, where('lop', '==', lop));
    const snap = await getDocs(q);
    const map: Record<string, StudentDeviceBinding> = {};
    snap.forEach((d) => {
      const data = d.data() as StudentDeviceBinding;
      if (data?.studentId) {
        map[data.studentId.trim().toLowerCase()] = data;
      }
    });
    setClassDeviceBindings(lop, map);
    return map;
  } catch (e) {
    logFirestoreIssue('Error fetching class device bindings', e);
    return getClassDeviceBindings(lop);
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
  if (Date.now() < quotaCooldownUntil) {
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
 * Fetch all remote data from Firestore for current school (Used ONLY by authenticated Admin / Union)
 */
export async function syncFromFirestore(force = false): Promise<void> {
  const schoolId = getSchoolId();
  return runDeduplicatedSync<void>(
    `allSchool:${schoolId}`,
    async () => {
      try {
        const cols = getSchoolCollections(schoolId);

        await syncSchoolSecuritySettings(force);

        // 2. Fetch class list & class operation logs
        const classesSnap = await getDocs(cols.classesCol);
        const lopList: string[] = [];
        classesSnap.forEach((d) => {
          const data = d.data();
          if (data && data.lop) {
            lopList.push(data.lop);
          }
          if (data && Array.isArray(data.logs)) {
            sSet('classLogs:' + d.id, data.logs);
          }
        });

        if (lopList.length > 0) {
          lopList.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
          sSet(ROSTER_LIST_KEY, lopList);
          await setDoc(cols.classIndexRef, { classNames: lopList }, { merge: true });
        }

        // 3. Fetch rosters, configs & PINs in parallel batches
        const [rostersSnap, configsSnap, pinsSnap, daysSnap, todayCheckinsSnap] = await Promise.all([
          getDocs(cols.rostersCol),
          getDocs(cols.configsCol),
          getDocs(cols.pinsCol),
          getDocs(cols.daysCol),
          getDocs(query(cols.checkinsCol, where('date', '==', localDateKey()))),
        ]);

        rostersSnap.forEach((d) => {
          if (d.data()?.students) sSet('roster:' + d.id, d.data().students);
        });
        configsSnap.forEach((d) => {
          if (d.data()?.config) sSet('classConfig:' + d.id, d.data().config);
          if (d.data()?.reportConfirmations) sSet('reportConfirmations:' + d.id, d.data().reportConfirmations);
        });
        pinsSnap.forEach((d) => {
          const rawPin = d.data()?.pin;
          if (rawPin !== undefined && rawPin !== null && String(rawPin).trim()) {
            sSet('classPin:' + d.id, String(rawPin).trim());
          }
        });

        const todayStr = localDateKey();
        const todayCheckinsBySlug: Record<string, ShardedCheckinDoc[]> = {};
        todayCheckinsSnap.forEach((d) => {
          const item = d.data() as ShardedCheckinDoc;
          if (item && item.lop) {
            const sl = lopSlug(item.lop);
            if (!todayCheckinsBySlug[sl]) todayCheckinsBySlug[sl] = [];
            todayCheckinsBySlug[sl].push(item);
          }
        });

        const seenTodaySlugs = new Set<string>();
        daysSnap.forEach((d) => {
          const data = d.data();
          if (data && data.lop && data.date) {
            const slug = lopSlug(data.lop);
            let dayData: DayData = {
              status: data.status || 'open',
              closedAt: data.closedAt || undefined,
              records: data.records || {},
              deletedAt: data.deletedAt || undefined,
              dailyReportSignoff: data.dailyReportSignoff || undefined,
            };
            if (data.date === todayStr) {
              seenTodaySlugs.add(slug);
              dayData = mergeDayWithCheckins(dayData, todayCheckinsBySlug[slug] || []);
            }
            if (checkAndApplyDebtExpiration(data.lop, data.date, dayData)) {
              syncSaveDayData(data.lop, data.date, dayData);
            } else {
              sSet(`day:${slug}:${data.date}`, dayData);
            }
          }
        });

        Object.entries(todayCheckinsBySlug).forEach(([slug, items]) => {
          if (!seenTodaySlugs.has(slug) && items.length > 0) {
            const dayData = mergeDayWithCheckins({ status: 'open', records: {} }, items);
            sSet(`day:${slug}:${todayStr}`, dayData);
          }
        });
      } catch (e) {
        logFirestoreIssue('Error syncing from Firestore', e);
      }
    },
    () => undefined,
    { force }
  );
}

/**
 * Save roster to Firestore & localStorage
 */
export async function syncSaveRoster(lop: string, students: Student[]): Promise<void> {
  const clean = lop.trim();
  if (!clean) return;
  const slug = lopSlug(clean);
  sSet('roster:' + slug, students);

  const list = sGet<string[]>(ROSTER_LIST_KEY, []);
  if (!list.includes(clean)) {
    list.push(clean);
    list.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    sSet(ROSTER_LIST_KEY, list);
  }

  try {
    const cols = getSchoolCollections();
    await Promise.all([
      setDoc(doc(cols.classesCol, slug), { lop: clean }, { merge: true }),
      setDoc(doc(cols.rostersCol, slug), { students }),
      updateClassIndexDoc(list),
    ]);
    invalidateSyncCache(`studentClass:${getSchoolId()}:${slug}`);
  } catch (e) {
    logFirestoreIssue('Error saving roster to Firestore', e);
  }
}

/**
 * Save class config to Firestore & localStorage (with 1 automatic retry & boolean confirmation)
 */
export async function syncSaveClassConfig(lop: string, cfg: ClassConfig): Promise<boolean> {
  const clean = lop.trim();
  if (!clean) return false;
  const slug = lopSlug(clean);
  sSet('classConfig:' + slug, cfg);

  const tryWrite = async () => {
    const cols = getSchoolCollections();
    await Promise.all([
      setDoc(doc(cols.configsCol, slug), { config: cfg, lop: clean, updatedAt: Date.now() }, { merge: true }),
      setDoc(doc(cols.classesCol, slug), { lop: clean }, { merge: true }),
    ]);
    invalidateSyncCache(`studentClass:${getSchoolId()}:${slug}`);
  };

  try {
    await tryWrite();
    return true;
  } catch (firstErr) {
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
  const clean = lop.trim();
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
 * Automatically tracks removed students in `deletedAt` and removes stale sharded check-in docs.
 */
export async function syncSaveDayData(lop: string, date: string, day: DayData): Promise<void> {
  const clean = lop.trim();
  if (!clean || !date) return;
  const slug = lopSlug(clean);
  const key = `day:${slug}:${date}`;

  const prevLocal = sGet<DayData | null>(key, null);
  const nextDeletedAt: Record<string, number> = { ...(day.deletedAt || {}) };
  const removedIds: string[] = [];

  if (prevLocal?.records) {
    const now = Date.now();
    Object.keys(prevLocal.records).forEach((sId) => {
      if (!day.records || !day.records[sId]) {
        nextDeletedAt[sId] = now;
        removedIds.push(sId);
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

  try {
    const cols = getSchoolCollections();
    const docId = `${slug}_${date}`;
    await setDoc(doc(cols.daysCol, docId), {
      lop: clean,
      date,
      status: normalizedDay.status,
      closedAt: normalizedDay.closedAt || null,
      records: normalizedDay.records,
      deletedAt: normalizedDay.deletedAt || {},
      dailyReportSignoff: normalizedDay.dailyReportSignoff || null,
    });

    if (removedIds.length > 0) {
      await Promise.all(
        removedIds.map((sId) =>
          deleteDoc(doc(cols.checkinsCol, safeCheckinDocId(slug, date, sId))).catch(() => {})
        )
      );
    }
  } catch (e) {
    logFirestoreIssue('Error saving day data to Firestore', e);
  }
}

/**
 * Save a single student's record (excuse, supplement photo, fraud lock) to its own sharded doc
 * + best-effort merge into the class day doc so 1,700 students never overwrite each other.
 */
export async function syncSaveSingleStudentRecord(
  lop: string,
  date: string,
  studentId: string,
  record: AttendanceRecord
): Promise<void> {
  const cleanLop = lop.trim();
  const cleanId = studentId.trim();
  if (!cleanLop || !date || !cleanId) return;

  const slug = lopSlug(cleanLop);
  const key = `day:${slug}:${date}`;
  const updatedAt = Date.now();

  const localDay = sGet<DayData>(key, { status: 'open', records: {} });
  const updatedLocal: DayData = {
    ...localDay,
    records: {
      ...localDay.records,
      [cleanId]: record,
    },
  };
  sSet(key, updatedLocal);

  try {
    const cols = getSchoolCollections();
    const checkinDocRef = doc(cols.checkinsCol, safeCheckinDocId(slug, date, cleanId));
    await setDoc(checkinDocRef, {
      lop: cleanLop,
      date,
      studentId: cleanId,
      record,
      updatedAt,
    });

    // Best-effort merge into class summary doc
    const dayDocRef = doc(cols.daysCol, `${slug}_${date}`);
    setDoc(
      dayDocRef,
      {
        lop: cleanLop,
        date,
        status: updatedLocal.status || 'open',
        records: { [cleanId]: record },
      },
      { merge: true }
    ).catch(() => {});
  } catch (e) {
    logFirestoreIssue('Error saving sharded student record to Firestore', e);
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
  const cleanLop = params.lop.trim();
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

  try {
    const cols = getSchoolCollections();
    const dayDocRef = doc(cols.daysCol, docId);
    const checkinDocRef = doc(cols.checkinsCol, checkinId);
    const configDocRef = doc(cols.configsCol, slug);

    // 1. Fetch latest day summary, class config & school security settings in parallel
    const [daySnap, configSnap, secSnap] = await Promise.all([
      getDoc(dayDocRef),
      getDoc(configDocRef),
      getDoc(cols.securityRef),
    ]);
    const remoteSecData = secSnap.exists() ? secSnap.data() : null;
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

    const remoteCfgData = configSnap.exists() ? configSnap.data() : null;
    const remoteCfg = remoteCfgData?.config ? (remoteCfgData.config as ClassConfig) : null;
    const effectiveCfg = remoteCfg || getClassConfig(cleanLop);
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

      const finalRecord: AttendanceRecord = { ...params.record };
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

      const localDay = sGet<DayData>(key, { status: dayStatus, records: {} });
      const updatedDay: DayData = {
        ...localDay,
        status: dayStatus,
        records: {
          ...localDay.records,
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
      sSet(key, txResult.dayData);
      // Best-effort non-blocking merge into class day doc so Teacher/Admin summary updates immediately
      const writtenRec = txResult.dayData.records[cleanId];
      setDoc(
        dayDocRef,
        {
          lop: cleanLop,
          date: params.date,
          status: dayStatus,
          records: { [cleanId]: writtenRec },
        },
        { merge: true }
      ).catch(() => {});
    }

    return txResult;
  } catch (e) {
    logFirestoreIssue('Error in syncAtomicAttendanceUpdate, falling back to local', e);
    const localStart = getSchoolAttendanceStart();
    if (isBeforeSchoolAttendanceStart(params.date, localTimeKey(), localStart)) {
      return {
        ok: false,
        reasonCode: 'not_started',
        message: `Chưa đến ngày giờ bắt đầu tính điểm danh toàn trường (từ ${localStart.startTime} ngày ${fmtDateVN(localStart.startDate)} theo quy định BGH).`,
      };
    }
    const localCfg = getClassConfig(cleanLop);
    const localSessionMode = isExtraSessionDateKey(params.date) ? 'extra' : 'main';
    if (localCfg) {
      const sessionWin = getEffectiveSessionConfig(localCfg, localSessionMode);
      const nowTime = localTimeKey();
      if (sessionWin.startTime && sessionWin.endTime) {
        if (nowTime < sessionWin.startTime) {
          return {
            ok: false,
            reasonCode: 'not_started',
            message: `Chưa đến giờ điểm danh (bắt đầu lúc ${sessionWin.startTime}).`,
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
            message: `Đã hết giờ điểm danh hôm nay (kết thúc lúc ${sessionWin.endTime}, ${lateDetail}). Không thể điểm danh được nữa!`,
          };
        }
      }
    }
    const localDay = sGet<DayData>(key, { status: 'open', records: {} });
    const conflict = evaluateConflict(localDay.status, localDay.records[cleanId]);
    if (conflict) return conflict;

    const existing = localDay.records[cleanId];
    const supersededProxy = Boolean(params.mode === 'student_gps' && existing?.status === 'proxy_pending');
    const finalRecord: AttendanceRecord = { ...params.record };
    if (supersededProxy) {
      finalRecord.lastUpdatedAction =
        'Học sinh tự điểm danh GPS thành công (ưu tiên thay thế lượt BCS điểm danh hộ gửi cùng lúc)';
    }
    const updatedDay: DayData = {
      ...localDay,
      records: {
        ...localDay.records,
        [cleanId]: finalRecord,
      },
    };
    sSet(key, updatedDay);
    return { ok: true, dayData: updatedDay, supersededProxy };
  }
}

/**
 * Fetch day data for a class and date from Firestore (merging sharded checkins + day summary)
 */
export async function syncGetDayData(lop: string, date: string): Promise<DayData> {
  const clean = lop.trim();
  const slug = lopSlug(clean);
  const key = `day:${slug}:${date}`;

  if (Date.now() >= quotaCooldownUntil) {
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
      }
    } catch (e) {
      logFirestoreIssue('Error fetching day data from Firestore', e);
    }
  }

  const existing = sGet<DayData | null>(key, null);
  if (existing) return existing;
  const newDay: DayData = { status: 'open', records: {} };
  sSet(key, newDay);
  return newDay;
}

/**
 * Save class PIN
 */
export async function syncSaveClassPin(lop: string, pin: string): Promise<void> {
  const clean = lop.trim();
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
): Promise<{ updatedCount: number }> {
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
    return { updatedCount: pendingConfigs.length };
  } catch (e) {
    logFirestoreIssue('Error batch applying class shift schedules to Firestore', e);
    return { updatedCount: pendingConfigs.length };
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
): Promise<{ updatedCount: number }> {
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
    return { updatedCount: pendingConfigs.length };
  } catch (e) {
    logFirestoreIssue('Error batch applying class GPS to Firestore', e);
    return { updatedCount: pendingConfigs.length };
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

  try {
    localStorage.setItem(`sc_${schoolId}:${SCHOOL_LOGO_KEY}`, JSON.stringify(clean));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app_storage_updated', { detail: { key: SCHOOL_LOGO_KEY } }));
    }
  } catch (e) {
    // ignore
  }

  try {
    const cols = getSchoolCollections(schoolId);
    await setDoc(cols.securityRef, { schoolLogo: clean }, { merge: true });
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
  const clean = (lop || '').trim();
  if (!clean) return;
  const slug = lopSlug(clean);
  const ts = entry.timestamp || Date.now();
  const dateStr = entry.date || localDateKey(new Date(ts));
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
    photo: entry.photo || null,
    photoCaptureTime: entry.photoCaptureTime || null,
  };

  const currentLogs = getClassLogs(clean);
  const updatedLogs = [newLog, ...currentLogs]
    .slice(0, 120)
    .map((log, idx) => (idx >= 8 && log.photo ? { ...log, photo: null } : log));
  setClassLogs(clean, updatedLogs);

  try {
    const cols = getSchoolCollections();
    await setDoc(doc(cols.classesCol, slug), { lop: clean, logs: updatedLogs }, { merge: true });
  } catch (e) {
    logFirestoreIssue('Error saving class operation log to Firestore', e);
  }
}

/**
 * Clear class attendance data across Firestore (daysCol + checkinsCol) and localStorage
 */
export async function syncClearClassAttendanceData(lop: string): Promise<void> {
  const clean = lop.trim();
  if (!clean) return;
  const slug = lopSlug(clean);

  const prefix = `sc_${getSchoolId()}:`;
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
  } catch (e) {
    // ignore
  }

  try {
    const cols = getSchoolCollections();
    const [daysSnap, checkinsSnap] = await Promise.all([
      getDocs(query(cols.daysCol, where('lop', '==', clean))),
      getDocs(query(cols.checkinsCol, where('lop', '==', clean))),
    ]);
    const deletePromises: Promise<void>[] = [];
    daysSnap.forEach((d) => deletePromises.push(deleteDoc(doc(cols.daysCol, d.id))));
    checkinsSnap.forEach((d) => deletePromises.push(deleteDoc(doc(cols.checkinsCol, d.id))));
    await Promise.all(deletePromises);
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
                approxBytes += rec.excusePhoto.length;
                dayHasPhoto = true;
              }
              if (rec?.proxyPhoto) {
                photoCount++;
                approxBytes += rec.proxyPhoto.length;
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
            approxBytes += log.photo.length;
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
    const [daysSnap, checkinsSnap, classesSnap] = await Promise.all([
      getDocs(query(cols.daysCol, where('date', '<', cutoffDate))),
      getDocs(query(cols.checkinsCol, where('date', '<', cutoffDate))),
      getDocs(cols.classesCol),
    ]);

    const pendingOps: Array<{
      ref: ReturnType<typeof doc>;
      data: Record<string, unknown>;
    }> = [];

    daysSnap.forEach((d) => {
      const data = d.data();
      const records = (data?.records || {}) as Record<string, AttendanceRecord>;
      let changed = false;
      const nextRecords: Record<string, AttendanceRecord> = {};

      Object.entries(records).forEach(([sId, rec]) => {
        if (!rec) return;
        if (rec.excusePhoto || rec.proxyPhoto) {
          if (rec.excusePhoto) {
            remoteRemovedPhotos++;
            remoteFreedBytes += rec.excusePhoto.length;
          }
          if (rec.proxyPhoto) {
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
          ref: doc(cols.daysCol, d.id),
          data: { records: nextRecords },
        });
      }
    });

    checkinsSnap.forEach((d) => {
      const data = d.data() as ShardedCheckinDoc;
      const rec = data?.record;
      if (rec && (rec.excusePhoto || rec.proxyPhoto)) {
        if (rec.excusePhoto) {
          remoteRemovedPhotos++;
          remoteFreedBytes += rec.excusePhoto.length;
        }
        if (rec.proxyPhoto) {
          remoteRemovedPhotos++;
          remoteFreedBytes += rec.proxyPhoto.length;
        }
        updatedCheckinDocs++;
        pendingOps.push({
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
          remoteRemovedPhotos++;
          remoteFreedBytes += log.photo.length;
          changed = true;
          return { ...log, photo: null };
        }
        return log;
      });
      if (changed) {
        updatedClassLogDocs++;
        pendingOps.push({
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
        batch.set(op.ref, op.data, { merge: true });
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
  const clean = lop.trim();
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
          k.includes(`classConfig:${slug}`))
      ) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch (e) {
    // ignore
  }

  try {
    const cols = getSchoolCollections();
    await Promise.all([
      deleteDoc(doc(cols.classesCol, slug)),
      deleteDoc(doc(cols.rostersCol, slug)),
      deleteDoc(doc(cols.configsCol, slug)),
      deleteDoc(doc(cols.pinsCol, slug)),
      updateClassIndexDoc(filtered),
    ]);

    const [daysSnap, checkinsSnap] = await Promise.all([
      getDocs(query(cols.daysCol, where('lop', '==', clean))),
      getDocs(query(cols.checkinsCol, where('lop', '==', clean))),
    ]);
    const deletePromises: Promise<void>[] = [];
    daysSnap.forEach((d) => deletePromises.push(deleteDoc(doc(cols.daysCol, d.id))));
    checkinsSnap.forEach((d) => deletePromises.push(deleteDoc(doc(cols.checkinsCol, d.id))));
    await Promise.all(deletePromises);
    invalidateSyncCache(`studentClass:${schoolId}:${slug}`);
  } catch (e) {
    logFirestoreIssue('Error deleting class from Firestore', e);
  }
}

/**
 * Setup real-time listener for a SINGLE class and date (used by TeacherView).
 * Combines daysCol doc + sharded checkinsCol for that class & date.
 * Automatically falls back to lightweight REST polling if WebChannel Listen/channel is blocked.
 */
export function subscribeDayData(
  lop: string,
  date: string,
  onUpdate: (day: DayData) => void
): () => void {
  const clean = lop.trim();
  if (!clean || !date) return () => {};
  const slug = lopSlug(clean);
  const docId = `${slug}_${date}`;

  let disposed = false;
  let unsubDay: (() => void) | null = null;
  let unsubCheckins: (() => void) | null = null;
  let pollTimer: number | null = null;

  let latestBaseDay: DayData = sGet<DayData>(`day:${slug}:${date}`, { status: 'open', records: {} });
  let latestCheckins: ShardedCheckinDoc[] = [];

  const emitMerged = () => {
    if (disposed) return;
    const merged = mergeDayWithCheckins(latestBaseDay, latestCheckins);
    sSet(`day:${slug}:${date}`, merged);
    onUpdate(merged);
  };

  void (async () => {
    const canStream = await probeWatchStreamSupport();
    if (disposed) return;

    if (canStream) {
      const cols = getSchoolRealtimeCollections();
      unsubDay = onSnapshot(
        rtDoc(cols.daysCol, docId),
        (snap) => {
          if (snap.exists()) {
            const data = snap.data();
            latestBaseDay = {
              status: data.status || 'open',
              closedAt: data.closedAt,
              records: data.records || {},
              deletedAt: data.deletedAt || undefined,
              dailyReportSignoff: data.dailyReportSignoff || undefined,
            };
            emitMerged();
          }
        },
        (err) => {
          logFirestoreIssue('Day data snapshot error', err);
        }
      );

      const checkinsQuery = rtQuery(
        cols.checkinsCol,
        rtWhere('lop', '==', clean),
        rtWhere('date', '==', date)
      );
      unsubCheckins = onSnapshot(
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
      );
      return;
    }

    const pullRest = async () => {
      if (disposed || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
      const day = await syncGetDayData(clean, date);
      if (!disposed) onUpdate(day);
    };
    void pullRest();
    if (typeof window !== 'undefined') {
      pollTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void pullRest();
        }
      }, 15_000);
    }
  })();

  return () => {
    disposed = true;
    if (pollTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(pollTimer);
    }
    if (unsubDay) unsubDay();
    if (unsubCheckins) unsubCheckins();
  };
}

/**
 * Setup real-time listener for ALL school data (Used ONLY by authenticated Admin / Union).
 * Gates onSnapshot behind probeWatchStreamSupport and falls back cleanly to visible-tab REST sync.
 */
export function subscribeAllSchoolData(onUpdate: () => void): () => void {
  let disposed = false;
  const unsubs: (() => void)[] = [];
  let pollTimer: number | null = null;

  void (async () => {
    const canStream = await probeWatchStreamSupport();
    if (disposed) return;

    if (!canStream) {
      const pullRest = async () => {
        if (disposed || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
        await syncFromFirestore(true);
        if (!disposed) onUpdate();
      };
      void pullRest();
      if (typeof window !== 'undefined') {
        pollTimer = window.setInterval(() => {
          if (document.visibilityState === 'visible') {
            void pullRest();
          }
        }, 25_000);
      }
      return;
    }

    const cols = getSchoolRealtimeCollections();

    // 1. Master PIN & System Settings snapshot listener
    try {
      const unsubSec = onSnapshot(
        cols.securityRef,
        (snap) => {
          if (snap.exists()) {
            const d = snap.data();
            if (d?.masterPin) sSet(MASTER_PIN_KEY, d.masterPin);
            if (d?.schoolDisplayName) sSet(SCHOOL_DISPLAY_NAME_KEY, d.schoolDisplayName);
            if (d?.schoolLogo !== undefined) sSet(SCHOOL_LOGO_KEY, d.schoolLogo || '');
            if (d?.maxLateDays !== undefined) sSet(MAX_LATE_DAYS_KEY, Number(d.maxLateDays));
            if (d?.shiftSchedules) setSchoolShiftSchedules(d.shiftSchedules as SchoolShiftSchedules);
            if (d?.attendanceStart) setSchoolAttendanceStart(d.attendanceStart as SchoolAttendanceStart);
            if (d?.defaultGps !== undefined) {
              setSchoolDefaultGps(normalizeSchoolDefaultGps(d.defaultGps as SchoolDefaultGps));
            }
            onUpdate();
          }
        },
        (err) => logFirestoreIssue('Security sync error', err)
      );
      unsubs.push(unsubSec);
    } catch (e) {
      logFirestoreIssue('Error attaching security snapshot listener', e);
    }

    // 2. Class PINs snapshot listener
    try {
      const unsubPins = onSnapshot(
        cols.pinsCol,
        (snap) => {
          snap.forEach((d) => {
            const data = d.data();
            if (data && data.pin !== undefined && data.pin !== null && String(data.pin).trim()) {
              sSet('classPin:' + d.id, String(data.pin).trim());
            }
          });
          onUpdate();
        },
        (err) => logFirestoreIssue('Pins sync error', err)
      );
      unsubs.push(unsubPins);
    } catch (e) {
      logFirestoreIssue('Error attaching pins snapshot listener', e);
    }

    // 3. Classes list & operation logs snapshot
    try {
      const unsubClasses = onSnapshot(
        cols.classesCol,
        (snap) => {
          const lopList: string[] = [];
          snap.forEach((d) => {
            const data = d.data();
            if (data && data.lop) lopList.push(data.lop);
            if (data && Array.isArray(data.logs)) sSet('classLogs:' + d.id, data.logs);
          });
          lopList.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
          sSet(ROSTER_LIST_KEY, lopList);
          onUpdate();
        },
        (err) => logFirestoreIssue('Classes sync error', err)
      );
      unsubs.push(unsubClasses);
    } catch (e) {
      logFirestoreIssue('Error attaching classes snapshot listener', e);
    }

    // 4. Rosters snapshot
    try {
      const unsubRosters = onSnapshot(
        cols.rostersCol,
        (snap) => {
          snap.forEach((d) => {
            const data = d.data();
            if (data && data.students) sSet('roster:' + d.id, data.students);
          });
          onUpdate();
        },
        (err) => logFirestoreIssue('Rosters sync error', err)
      );
      unsubs.push(unsubRosters);
    } catch (e) {
      logFirestoreIssue('Error attaching rosters snapshot listener', e);
    }

    // 5. Configs snapshot
    try {
      const unsubConfigs = onSnapshot(
        cols.configsCol,
        (snap) => {
          snap.forEach((d) => {
            const data = d.data();
            if (data && data.config) sSet('classConfig:' + d.id, data.config);
            if (data && data.reportConfirmations) sSet('reportConfirmations:' + d.id, data.reportConfirmations);
          });
          onUpdate();
        },
        (err) => logFirestoreIssue('Configs sync error', err)
      );
      unsubs.push(unsubConfigs);
    } catch (e) {
      logFirestoreIssue('Error attaching configs snapshot listener', e);
    }

    // Track base days & today's sharded checkins so Admin/Union stays synced in real time
    let todayCheckinsMap: Record<string, ShardedCheckinDoc[]> = {};

    // 6. Days snapshot
    try {
      const unsubDays = onSnapshot(
        cols.daysCol,
        (snap) => {
          const todayStr = localDateKey();
          snap.forEach((d) => {
            const data = d.data();
            if (data && data.lop && data.date) {
              const slug = lopSlug(data.lop);
              let dayData: DayData = {
                status: data.status || 'open',
                closedAt: data.closedAt || undefined,
                records: data.records || {},
                deletedAt: data.deletedAt || undefined,
                dailyReportSignoff: data.dailyReportSignoff || undefined,
              };
              if (data.date === todayStr && todayCheckinsMap[slug]) {
                dayData = mergeDayWithCheckins(dayData, todayCheckinsMap[slug]);
              }
              sSet(`day:${slug}:${data.date}`, dayData);
            }
          });
          onUpdate();
        },
        (err) => logFirestoreIssue('Days sync error', err)
      );
      unsubs.push(unsubDays);
    } catch (e) {
      logFirestoreIssue('Error attaching days snapshot listener', e);
    }

    // 7. Today's sharded checkins listener for Admin/Union real-time updates
    try {
      const todayStr = localDateKey();
      const unsubTodayCheckins = onSnapshot(
        rtQuery(cols.checkinsCol, rtWhere('date', '==', todayStr)),
        (snap) => {
          const bySlug: Record<string, ShardedCheckinDoc[]> = {};
          snap.forEach((d) => {
            const item = d.data() as ShardedCheckinDoc;
            if (item && item.lop) {
              const sl = lopSlug(item.lop);
              if (!bySlug[sl]) bySlug[sl] = [];
              bySlug[sl].push(item);
            }
          });
          todayCheckinsMap = bySlug;

          Object.entries(bySlug).forEach(([slug, items]) => {
            const existingLocal = sGet<DayData>(`day:${slug}:${todayStr}`, { status: 'open', records: {} });
            const merged = mergeDayWithCheckins(existingLocal, items);
            sSet(`day:${slug}:${todayStr}`, merged);
          });
          onUpdate();
        },
        (err) => logFirestoreIssue('Today checkins sync error', err)
      );
      unsubs.push(unsubTodayCheckins);
    } catch (e) {
      logFirestoreIssue('Error attaching today checkins snapshot listener', e);
    }

    if (disposed) {
      unsubs.forEach((u) => {
        try {
          u();
        } catch {
          // ignore
        }
      });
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
