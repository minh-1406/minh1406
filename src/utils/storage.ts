import * as XLSX from 'xlsx';
import {
  Student,
  ClassConfig,
  DayData,
  AttendanceRecord,
  AttendanceStatus,
  ReportMode,
  StudentReportStats,
  ClassAttendanceReport,
  ClassSummaryReport,
  SchoolAttendanceReport,
  DetailedAbsenceRecord,
  ClassOperationLog,
  MonthlyReportSignoff,
  AttendanceShift,
  ShiftSchedulePreset,
  SchoolShiftSchedules,
  SchoolAttendanceStart,
  SchoolDefaultGps,
  StudentDeviceBinding,
  ReportFilterConfig,
  ReportShiftFilter,
  ReportStatusFilter,
} from '../types';

export function pad(n: number): string {
  return String(n).padStart(2, '0');
}

const VIETNAM_TZ = 'Asia/Ho_Chi_Minh';
let vnDateTimeFormatter: Intl.DateTimeFormat | null = null;

function getVietnamParts(d: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  try {
    if (!vnDateTimeFormatter && typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      vnDateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: VIETNAM_TZ,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
    }
    if (vnDateTimeFormatter) {
      const parts = vnDateTimeFormatter.formatToParts(d);
      const map: Record<string, string> = {};
      for (const p of parts) {
        if (p.type !== 'literal') map[p.type] = p.value;
      }
      const year = Number(map.year);
      const month = Number(map.month);
      const day = Number(map.day);
      const rawHour = Number(map.hour);
      const hour = rawHour === 24 ? 0 : rawHour;
      const minute = Number(map.minute);
      const second = Number(map.second);
      if (
        Number.isFinite(year) &&
        Number.isFinite(month) &&
        Number.isFinite(day) &&
        Number.isFinite(hour) &&
        Number.isFinite(minute) &&
        Number.isFinite(second)
      ) {
        return { year, month, day, hour, minute, second };
      }
    }
  } catch {
    // Fallback to fixed UTC+7 offset below
  }
  const shifted = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

export function compareViNumeric(a: string, b: string): number {
  return String(a || '').localeCompare(String(b || ''), 'vi', {
    numeric: true,
    sensitivity: 'base',
  });
}

export function lopSlug(lop: string): string {
  return String(lop || '')
    .trim()
    .replace(/[\/\\"'\s]+/g, '_');
}

export function localDateKey(d: Date = new Date()): string {
  const p = getVietnamParts(d);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function localTimeKey(d: Date = new Date()): string {
  const p = getVietnamParts(d);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

export function addMinutesToTime(timeStr: string, minutesToAdd: number): string {
  if (!timeStr || !timeStr.includes(':')) return timeStr;
  const [h, m] = timeStr.split(':').map(Number);
  const totalMins = Math.min(23 * 60 + 59, Math.max(0, h * 60 + m + minutesToAdd));
  const newH = Math.floor(totalMins / 60);
  const newM = totalMins % 60;
  return `${pad(newH)}:${pad(newM)}`;
}

export function fmtTime(ts: number | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '—';
  const p = getVietnamParts(d);
  return `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

export const EXTRA_SESSION_SUFFIX = '_extra';

export function isExtraSessionDateKey(dateKey: string | undefined | null): boolean {
  return Boolean(dateKey && String(dateKey).trim().endsWith(EXTRA_SESSION_SUFFIX));
}

export function extractBaseDateKey(dateKey: string | undefined | null): string {
  if (!dateKey) return '';
  return String(dateKey).trim().replace(/_extra$/, '');
}

export function buildSessionDateKey(baseDateKey: string, sessionMode: 'main' | 'extra'): string {
  const base = extractBaseDateKey(baseDateKey);
  if (!base) return '';
  return sessionMode === 'extra' ? `${base}${EXTRA_SESSION_SUFFIX}` : base;
}

export const WEEKDAY_OPTIONS: { day: number; shortLabel: string; fullLabel: string }[] = [
  { day: 1, shortLabel: 'T2', fullLabel: 'Thứ 2' },
  { day: 2, shortLabel: 'T3', fullLabel: 'Thứ 3' },
  { day: 3, shortLabel: 'T4', fullLabel: 'Thứ 4' },
  { day: 4, shortLabel: 'T5', fullLabel: 'Thứ 5' },
  { day: 5, shortLabel: 'T6', fullLabel: 'Thứ 6' },
  { day: 6, shortLabel: 'T7', fullLabel: 'Thứ 7' },
  { day: 0, shortLabel: 'CN', fullLabel: 'Chủ nhật' },
];

export function getDayOfWeekFromDateKey(dateKey: string): number | null {
  const base = extractBaseDateKey(dateKey);
  const parts = base.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return isNaN(d.getTime()) ? null : d.getDay();
}

export function getWeekdayLabel(dateKey: string): string {
  const dow = getDayOfWeekFromDateKey(dateKey);
  if (dow === null) return '';
  return WEEKDAY_OPTIONS.find((w) => w.day === dow)?.fullLabel || '';
}

export function fmtDateVN(dateKey: string): string {
  if (!dateKey) return '';
  const isExtra = isExtraSessionDateKey(dateKey);
  const base = extractBaseDateKey(dateKey);
  const parts = base.split('-');
  if (parts.length !== 3) return dateKey;
  const [y, m, d] = parts;
  return isExtra ? `${d}/${m}/${y} (Trái buổi)` : `${d}/${m}/${y}`;
}

/**
 * Format timestamp, Date, or EXIF string to exact 24-hour format "HHhMM, dd/mm/yyyy"
 * e.g., 12h45, 05/11/2026
 */
export function format24hDateTime(val: number | string | Date | undefined | null): string {
  if (!val) return '—';

  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return '—';
    // If it's already in "HHhMM, dd/mm/yyyy" or "HHhMM dd/mm/yyyy" format
    if (/^\d{1,2}h\d{2},?\s*\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
      return trimmed;
    }
    // Handle EXIF format "YYYY:MM:DD HH:MM:SS" or "YYYY-MM-DD HH:MM:SS"
    const exifMatch = trimmed.match(/^(\d{4})[:/-](\d{2})[:/-](\d{2})\s+(\d{2}):(\d{2})/);
    if (exifMatch) {
      const [_, y, m, d, hh, mm] = exifMatch;
      return `${hh}h${mm}, ${d}/${m}/${y}`;
    }
  }

  let date: Date;
  if (typeof val === 'number') {
    date = new Date(val);
  } else if (val instanceof Date) {
    date = val;
  } else {
    date = new Date(val);
  }

  if (isNaN(date.getTime())) return String(val);

  const p = getVietnamParts(date);
  return `${pad(p.hour)}h${pad(p.minute)}, ${pad(p.day)}/${pad(p.month)}/${p.year}`;
}

// Storage helpers & School Tenant Isolation
export const SCHOOL_DISPLAY_NAME_KEY = 'security:schoolDisplayName';
export const SCHOOL_LOGO_KEY = 'security:schoolLogo';
export const ACTIVE_SCHOOL_STORAGE_KEY = 'app_active_school_id';
export const DEFAULT_SCHOOL_ID = 'default';

export function toSchoolSlug(input: string): string {
  return String(input || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function readSchoolCookie(): string {
  if (typeof document === 'undefined') return '';
  try {
    const match = document.cookie.match(
      new RegExp(`(?:^|; )${ACTIVE_SCHOOL_STORAGE_KEY}=([^;]*)`)
    );
    return match ? decodeURIComponent(match[1]) : '';
  } catch {
    return '';
  }
}

function writeSchoolCookie(slug: string): void {
  if (typeof document === 'undefined') return;
  try {
    if (!slug || slug === 'default') {
      document.cookie = `${ACTIVE_SCHOOL_STORAGE_KEY}=; path=/; max-age=0; SameSite=Lax`;
    } else {
      document.cookie = `${ACTIVE_SCHOOL_STORAGE_KEY}=${encodeURIComponent(
        slug
      )}; path=/; max-age=31536000; SameSite=Lax`;
    }
  } catch {
    // Ignore cookie write restrictions
  }
}

function getSavedActiveSchoolSlug(): string {
  if (typeof window === 'undefined') return 'default';
  try {
    const fromLs = localStorage.getItem(ACTIVE_SCHOOL_STORAGE_KEY);
    if (fromLs && fromLs.trim()) {
      const slug = toSchoolSlug(fromLs);
      if (slug) return slug;
    }
  } catch {
    // Ignore storage read errors
  }
  const fromCookie = readSchoolCookie();
  if (fromCookie) {
    const slug = toSchoolSlug(fromCookie);
    if (slug) return slug;
  }
  return 'default';
}

function persistActiveSchoolSlug(slug: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (!slug || slug === 'default') {
      localStorage.removeItem(ACTIVE_SCHOOL_STORAGE_KEY);
    } else if (localStorage.getItem(ACTIVE_SCHOOL_STORAGE_KEY) !== slug) {
      localStorage.setItem(ACTIVE_SCHOOL_STORAGE_KEY, slug);
    }
  } catch {
    // Ignore storage write errors
  }
  if (readSchoolCookie() !== (slug === 'default' ? '' : slug)) {
    writeSchoolCookie(slug);
  }
}

export function buildSchoolUrl(
  schoolId: string,
  opts?: { role?: string; lop?: string }
): string {
  const origin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const slug = toSchoolSlug(schoolId) || 'default';
  const pathPart = slug && slug !== 'default' ? `/s/${encodeURIComponent(slug)}` : '/';
  const params = new URLSearchParams();
  if (opts?.role) {
    params.set('role', opts.role);
  }
  if (opts?.lop) {
    params.set('lop', opts.lop);
  }
  const qs = params.toString();
  return `${origin}${pathPart}${qs ? `?${qs}` : ''}`;
}

export function extractSchoolSlugFromInput(rawInput: string): string {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return '';
  try {
    if (
      /^https?:\/\//i.test(trimmed) ||
      trimmed.includes('/s/') ||
      trimmed.includes('school=')
    ) {
      const normalizedUrl = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : trimmed.startsWith('/')
        ? `https://placeholder.local${trimmed}`
        : `https://placeholder.local/${trimmed.startsWith('?') ? trimmed : '?' + trimmed}`;
      const parsed = new URL(normalizedUrl);
      const pathMatch = parsed.pathname.match(/^\/s\/([^/]+)/i);
      if (pathMatch && pathMatch[1]) {
        const slugFromPath = toSchoolSlug(decodeURIComponent(pathMatch[1]));
        if (slugFromPath) return slugFromPath;
      }
      const schoolParam = parsed.searchParams.get('school');
      if (schoolParam && schoolParam.trim()) {
        return toSchoolSlug(schoolParam);
      }
    }
  } catch {
    // Fall back to direct slug parsing
  }
  return toSchoolSlug(trimmed);
}

export function setActiveSchoolId(rawSlug: string): string {
  const slug = toSchoolSlug(rawSlug) || 'default';
  if (typeof window !== 'undefined') {
    persistActiveSchoolSlug(slug);
    try {
      const current = new URL(window.location.href);
      const role = current.searchParams.get('role') || undefined;
      const lop = current.searchParams.get('lop') || undefined;
      const nextUrl = buildSchoolUrl(slug, { role, lop });
      window.history.replaceState({}, '', nextUrl);
    } catch {
      // Ignore URL update errors
    }
    window.dispatchEvent(
      new CustomEvent('app_storage_updated', {
        detail: { key: ACTIVE_SCHOOL_STORAGE_KEY, schoolId: slug },
      })
    );
  }
  return slug;
}

export function getSchoolId(): string {
  if (typeof window === 'undefined') return 'default';

  // 1. Path-based /s/<schoolId>
  const pathMatch = window.location.pathname.match(/^\/s\/([^/]+)/i);
  if (pathMatch && pathMatch[1]) {
    try {
      const slug = toSchoolSlug(decodeURIComponent(pathMatch[1]));
      if (slug && slug !== 'default') {
        persistActiveSchoolSlug(slug);
        return slug;
      }
    } catch {
      // Ignore malformed URI component
    }
  }

  // 2. Legacy query-based ?school=<schoolId>
  const params = new URLSearchParams(window.location.search);
  const s = params.get('school');
  if (s !== null && s.trim()) {
    const slug = toSchoolSlug(s);
    if (slug && slug !== 'default') {
      persistActiveSchoolSlug(slug);
      return slug;
    }
    if (slug === 'default') {
      persistActiveSchoolSlug('default');
      return 'default';
    }
  }

  // 3. Server-injected initial school ID (when on /s/<schoolId>)
  const serverInjected = (window as unknown as { __INITIAL_SCHOOL_ID__?: string })
    .__INITIAL_SCHOOL_ID__;
  if (serverInjected) {
    const slug = toSchoolSlug(serverInjected);
    if (slug && slug !== 'default') {
      persistActiveSchoolSlug(slug);
      return slug;
    }
  }

  // 4. Restore saved active school slug when launched as a standalone Home Screen PWA at /
  //    OR when opening a legacy portal/class link (?role=student&lop=10A1) that omitted /s/<schoolId>
  const hasPortalQuery = Boolean(params.get('role')?.trim() || params.get('lop')?.trim());
  const isStandalone =
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches) ||
    Boolean((window.navigator as unknown as { standalone?: boolean }).standalone);
  if (isStandalone || hasPortalQuery) {
    const savedSlug = getSavedActiveSchoolSlug();
    if (savedSlug && savedSlug !== 'default') {
      return savedSlug;
    }
  }

  return 'default';
}

interface InitialSchoolBrandingPayload {
  schoolId?: string;
  displayName?: string;
  hasCustomLogo?: boolean;
  logoUrl?: string;
  fallbackLogoUrl?: string;
  version?: string;
}

const memorySchoolLogoById = new Map<string, string>();

export function getSchoolFallbackLogoUrl(rawSchoolId?: string): string {
  const slug = toSchoolSlug(rawSchoolId || getSchoolId());
  if (slug === 'truong_thpt_phan_dang_luu' || slug === 'thpt_phan_dang_luu') {
    return '/pdl-logo.png';
  }
  return '';
}

function getServerInjectedBranding(): InitialSchoolBrandingPayload | null {
  if (typeof window === 'undefined') return null;
  const payload = (
    window as unknown as { __INITIAL_SCHOOL_BRANDING__?: InitialSchoolBrandingPayload }
  ).__INITIAL_SCHOOL_BRANDING__;
  if (!payload || !payload.schoolId) return null;
  return payload.schoolId === getSchoolId() ? payload : null;
}

export function getSchoolName(): string {
  if (typeof window === 'undefined') return 'DEFAULT';
  const schoolId = getSchoolId();
  if (schoolId === 'default') {
    return 'DEFAULT';
  }
  const customName = sGet<string>(SCHOOL_DISPLAY_NAME_KEY, '');
  if (customName && customName.trim() && customName.trim() !== 'DEFAULT') {
    return customName.trim();
  }
  const serverBranding = getServerInjectedBranding();
  if (serverBranding?.displayName && serverBranding.displayName !== 'DEFAULT') {
    return serverBranding.displayName;
  }
  if (schoolId === 'truong_thpt_phan_dang_luu' || schoolId === 'thpt_phan_dang_luu') {
    return 'Trường THPT Phan Đăng Lưu';
  }
  return schoolId.replace(/_/g, ' ').toUpperCase();
}

export function setSchoolDisplayName(name: string): boolean {
  const clean = (name || '').trim();
  if (!clean) return false;
  return sSet(SCHOOL_DISPLAY_NAME_KEY, clean);
}

export function getSchoolLogo(): string {
  if (typeof window === 'undefined') return '';
  const schoolId = getSchoolId();
  if (schoolId === 'default') return '';
  const stored = sGet<string>(SCHOOL_LOGO_KEY, '') || '';
  if (stored) {
    memorySchoolLogoById.set(schoolId, stored);
    return stored;
  }
  return memorySchoolLogoById.get(schoolId) || '';
}

/**
 * Display-ready custom school logo: returns stored data URL if synced locally,
 * or falls back seamlessly to the server-injected HTTPS PNG URL / bundled school logo / live school icon endpoint.
 */
export function getDisplaySchoolLogo(): string {
  if (typeof window === 'undefined') return '';
  const schoolId = getSchoolId();
  if (schoolId === 'default') return '';
  const stored = getSchoolLogo();
  if (stored) return stored;
  const serverBranding = getServerInjectedBranding();
  if (serverBranding) {
    if (serverBranding.hasCustomLogo && serverBranding.logoUrl) {
      return serverBranding.logoUrl;
    }
    if (serverBranding.fallbackLogoUrl) {
      return serverBranding.fallbackLogoUrl;
    }
    if (serverBranding.hasCustomLogo === false) {
      return '';
    }
  }
  const bundled = getSchoolFallbackLogoUrl(schoolId);
  if (bundled) {
    return bundled;
  }
  if (sGet<string>('security:schoolLogoVersion', '') !== 'empty') {
    return `/api/school-icon/${encodeURIComponent(schoolId)}/192.png`;
  }
  return '';
}

export function setSchoolLogo(logoDataUrl: string): boolean {
  const clean = (logoDataUrl || '').trim();
  const schoolId = getSchoolId();
  if (schoolId && schoolId !== 'default') {
    if (clean) {
      memorySchoolLogoById.set(schoolId, clean);
    } else {
      memorySchoolLogoById.delete(schoolId);
    }
  }
  const ok = sSet(SCHOOL_LOGO_KEY, clean);
  if (!ok && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('app_storage_updated', { detail: { key: SCHOOL_LOGO_KEY } }));
  }
  return ok;
}

export function sGet<T>(key: string, defaultValue: T): T {
  try {
    const schoolId = getSchoolId();
    const scopedKey = `sc_${schoolId}:${key}`;
    const raw = localStorage.getItem(scopedKey);
    if (raw !== null) {
      return JSON.parse(raw) as T;
    }

    // Legacy fallback ONLY for default workspace (never bleed into isolated schools)
    if (schoolId === 'default') {
      const legacyRaw = localStorage.getItem(key);
      if (legacyRaw !== null) {
        return JSON.parse(legacyRaw) as T;
      }
    }
    return defaultValue;
  } catch (e) {
    console.warn('sGet error for key:', key, e);
    return defaultValue;
  }
}

export function sSet<T>(key: string, value: T): boolean {
  try {
    const scopedKey = `sc_${getSchoolId()}:${key}`;
    localStorage.setItem(scopedKey, JSON.stringify(value));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app_storage_updated', { detail: { key } }));
    }
    return true;
  } catch (e) {
    console.warn('sSet error for key:', key, e);
    return false;
  }
}

export function sRemove(key: string): void {
  try {
    const scopedKey = `sc_${getSchoolId()}:${key}`;
    localStorage.removeItem(scopedKey);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app_storage_updated', { detail: { key } }));
    }
  } catch (e) {
    console.warn('sRemove error for key:', key, e);
  }
}

export const ROSTER_LIST_KEY = 'rosters:list';

export function getLopList(): string[] {
  const list = sGet<string[]>(ROSTER_LIST_KEY, []);
  if (!Array.isArray(list)) return [];
  const uniqueMap = new Map<string, string>();
  for (const item of list) {
    const clean = String(item || '').trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!uniqueMap.has(lower)) uniqueMap.set(lower, clean);
  }
  return Array.from(uniqueMap.values()).sort(compareViNumeric);
}

/**
 * Resolve any class name variant (e.g. "10a1" from an old QR code) to the canonical
 * class name stored in ROSTER_LIST_KEY (e.g. "10A1") so every device/browser reads & writes
 * the exact same Firestore docs and localStorage keys.
 */
export function resolveCanonicalLop(lop: string): string {
  const clean = String(lop || '').trim();
  if (!clean) return '';
  const list = getLopList();
  const matched = list.find((c) => c.trim().toLowerCase() === clean.toLowerCase());
  return matched || clean;
}

export function ensureLopInList(lop: string): void {
  const clean = resolveCanonicalLop(lop);
  if (!clean) return;
  const list = getLopList();
  if (!list.some((l) => l.toLowerCase() === clean.toLowerCase())) {
    list.push(clean);
    list.sort(compareViNumeric);
    sSet(ROSTER_LIST_KEY, list);
  }
}

/**
 * Remove stale class-scoped keys from localStorage when Firestore no longer has those classes
 * (e.g., a class was deleted on another computer/browser).
 */
export function reconcileSchoolClassesInLocalStorage(validLops: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    const schoolId = getSchoolId();
    const prefix = `sc_${schoolId}:`;
    const validSlugs = new Set<string>();
    validLops.forEach((l) => {
      const sl = lopSlug(l);
      if (sl) {
        validSlugs.add(sl);
        validSlugs.add(sl.toLowerCase());
      }
    });

    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const rel = k.slice(prefix.length);

      let slugCandidate = '';
      if (rel.startsWith('day:')) {
        const rest = rel.slice('day:'.length);
        const idx = rest.indexOf(':');
        slugCandidate = idx > 0 ? rest.slice(0, idx) : '';
      } else if (rel.startsWith('roster:')) {
        slugCandidate = rel.slice('roster:'.length);
      } else if (rel.startsWith('classConfig:')) {
        slugCandidate = rel.slice('classConfig:'.length);
      } else if (rel.startsWith('classPin:')) {
        slugCandidate = rel.slice('classPin:'.length);
      } else if (rel.startsWith('classLogs:')) {
        slugCandidate = rel.slice('classLogs:'.length);
      } else if (rel.startsWith('reportConfirmations:')) {
        slugCandidate = rel.slice('reportConfirmations:'.length);
      } else if (rel.startsWith('classDevices:')) {
        slugCandidate = rel.slice('classDevices:'.length);
      }

      if (slugCandidate && !validSlugs.has(slugCandidate) && !validSlugs.has(slugCandidate.toLowerCase())) {
        keysToRemove.push(k);
      }
    }

    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore storage cleanup errors
  }
}

/**
 * Remove stale day keys for a single class when Firestore no longer contains those dates
 * (e.g., class attendance was cleared/reset on another device).
 */
export function reconcileClassDaysInLocalStorage(lop: string, validDates: Set<string>): void {
  if (typeof window === 'undefined' || !lop) return;
  try {
    const schoolId = getSchoolId();
    const prefix = `sc_${schoolId}:`;
    const targetSlugs = new Set<string>([lopSlug(lop), ...resolveAlternateLopSlugs(lop)].filter(Boolean));
    const keysToRemove: string[] = [];

    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const rel = k.slice(prefix.length);
      if (!rel.startsWith('day:')) continue;
      const rest = rel.slice('day:'.length);
      const sep = rest.indexOf(':');
      if (sep <= 0) continue;
      const keySlug = rest.slice(0, sep);
      const dateStr = rest.slice(sep + 1);
      if (targetSlugs.has(keySlug) && !validDates.has(dateStr)) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore storage cleanup errors
  }
}

/**
 * Remove stale day keys across the entire school when Firestore's authoritative days+checkins
 * no longer contain those class-date entries.
 */
export function reconcileSchoolDaysInLocalStorage(validDayKeys: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    const schoolId = getSchoolId();
    const prefix = `sc_${schoolId}:`;
    const keysToRemove: string[] = [];

    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const rel = k.slice(prefix.length);
      if (!rel.startsWith('day:')) continue;
      if (!validDayKeys.has(rel)) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore storage cleanup errors
  }
}

function resolveAlternateLopSlugs(lop: string): string[] {
  const clean = String(lop || '').trim();
  if (!clean) return [];
  const primary = lopSlug(clean);
  const candidates: string[] = [];
  const pushUnique = (s: string) => {
    if (s && s !== primary && !candidates.includes(s)) {
      candidates.push(s);
    }
  };
  pushUnique(lopSlug(clean.toUpperCase()));
  const list = getLopList();
  const matched = list.find((c) => c.trim().toLowerCase() === clean.toLowerCase());
  if (matched) {
    pushUnique(lopSlug(matched));
  }
  return candidates;
}

export function normalizeStudentIdInput(rawId: string): string {
  return String(rawId || '')
    .replace(/[\uFEFF\u200B-\u200D\u00A0]/g, '')
    .trim();
}

export function findExactStudentInRoster(
  roster: Student[],
  rawInputId: string
): Student | undefined {
  const clean = normalizeStudentIdInput(rawInputId);
  if (!clean || !Array.isArray(roster) || roster.length === 0) return undefined;
  const lower = clean.toLowerCase();

  // 1. Strict exact match (trimmed, case-insensitive, stripped invisible BOM/zero-width chars)
  const exact = roster.find((s) => normalizeStudentIdInput(s.id).toLowerCase() === lower);
  if (exact) return exact;

  // 2. Leading-zero numeric equivalence ONLY when input is pure digits AND uniquely matches 1 student
  // (e.g. roster has "01" and student types "1", or vice versa). Never matches substrings like "1" -> "10".
  if (/^\d+$/.test(clean)) {
    const strippedNum = clean.replace(/^0+/, '') || '0';
    const numericMatches = roster.filter((s) => {
      const sid = normalizeStudentIdInput(s.id);
      return /^\d+$/.test(sid) && (sid.replace(/^0+/, '') || '0') === strippedNum;
    });
    if (numericMatches.length === 1) {
      return numericMatches[0];
    }
  }

  return undefined;
}

export function getRoster(lop: string): Student[] {
  if (!lop) return [];
  const primary = sGet<Student[]>('roster:' + lopSlug(lop), []);
  if (Array.isArray(primary) && primary.length > 0) return primary;
  for (const altSlug of resolveAlternateLopSlugs(lop)) {
    const alt = sGet<Student[]>('roster:' + altSlug, []);
    if (Array.isArray(alt) && alt.length > 0) return alt;
  }
  return primary;
}

export function setRoster(lop: string, students: Student[]): boolean {
  const ok = sSet('roster:' + lopSlug(lop), students);
  if (ok) ensureLopInList(lop);
  return ok;
}

export function getClassConfig(lop: string): ClassConfig | null {
  if (!lop) return null;
  const primary = sGet<ClassConfig | null>('classConfig:' + lopSlug(lop), null);
  if (primary && (primary.lat !== 0 || primary.enableExtraShift)) return primary;
  for (const altSlug of resolveAlternateLopSlugs(lop)) {
    const alt = sGet<ClassConfig | null>('classConfig:' + altSlug, null);
    if (alt && (alt.lat !== 0 || alt.enableExtraShift)) return alt;
  }
  if (primary) return primary;
  for (const altSlug of resolveAlternateLopSlugs(lop)) {
    const alt = sGet<ClassConfig | null>('classConfig:' + altSlug, null);
    if (alt) return alt;
  }
  return null;
}

export function getEffectiveClassConfig(lop: string): ClassConfig | null {
  const cfg = getClassConfig(lop);
  if (cfg && (cfg.lat !== 0 || cfg.lng !== 0)) {
    return cfg;
  }
  const schoolGps = getSchoolDefaultGps();
  if (schoolGps && (schoolGps.lat !== 0 || schoolGps.lng !== 0)) {
    return buildClassConfigWithGps(cfg, schoolGps);
  }
  return cfg;
}

export function setClassConfig(lop: string, cfg: ClassConfig): boolean {
  return sSet('classConfig:' + lopSlug(lop), cfg);
}

export function checkAndApplyDebtExpiration(lop: string, date: string, day: DayData): boolean {
  if (!day || !day.records) return false;
  const maxLateDays = getMaxLateDays();
  const windowCheck = isDateWithinLateWindow(date, maxLateDays);

  if (!windowCheck.isExpired) return false;

  let modified = false;
  Object.keys(day.records).forEach((sId) => {
    const rec = day.records[sId];
    if (
      rec &&
      rec.excuseDebtType === 'owing_paper' &&
      !rec.excusePhoto &&
      (rec.status === 'excused_approved' || rec.status === 'excused_pending')
    ) {
      rec.status = 'absent';
      rec.lastUpdatedAction = `Hệ thống tự động chuyển sang Vắng không phép do quá thời hạn ${maxLateDays} ngày quy định của BGH mà chưa bổ sung ảnh đơn`;
      rec.lastUpdatedByTeacherAt = Date.now();
      modified = true;
    }
  });

  return modified;
}

export function getDayData(lop: string, date: string): DayData {
  if (!lop || !date) return { status: 'open', records: {} };
  const canonical = resolveCanonicalLop(lop);
  const primarySlug = lopSlug(canonical);
  const primaryKey = `day:${primarySlug}:${date}`;
  let existing = sGet<DayData | null>(primaryKey, null);

  if (!existing) {
    for (const altSlug of resolveAlternateLopSlugs(lop)) {
      const alt = sGet<DayData | null>(`day:${altSlug}:${date}`, null);
      if (alt) {
        existing = alt;
        break;
      }
    }
  }

  // IMPORTANT: Pure read — NEVER write empty ghost { status: 'open', records: {} } to localStorage
  // so viewing an unrecorded date on one computer never creates phantom days/absences in reports!
  if (!existing) {
    return { status: 'open', records: {} };
  }

  if (checkAndApplyDebtExpiration(canonical, date, existing)) {
    sSet(primaryKey, existing);
  }
  return existing;
}

export function setDayData(lop: string, date: string, day: DayData): boolean {
  const canonical = resolveCanonicalLop(lop);
  const key = `day:${lopSlug(canonical)}:${date}`;
  return sSet(key, day);
}

export function getClassLogs(lop: string): ClassOperationLog[] {
  if (!lop) return [];
  const canonical = resolveCanonicalLop(lop);
  const primary = sGet<ClassOperationLog[]>('classLogs:' + lopSlug(canonical), []);
  if (primary.length > 0) return primary;
  for (const altSlug of resolveAlternateLopSlugs(lop)) {
    const alt = sGet<ClassOperationLog[]>('classLogs:' + altSlug, []);
    if (alt.length > 0) return alt;
  }
  return primary;
}

export function setClassLogs(lop: string, logs: ClassOperationLog[]): boolean {
  if (!lop) return false;
  const canonical = resolveCanonicalLop(lop);
  return sSet('classLogs:' + lopSlug(canonical), logs.slice(0, 120));
}

// Distance Calculation (Haversine in meters)
export function haversine(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000; // Earth radius in meters
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Device Fingerprint
function hashStr(str: string): string {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = (h << 5) + h + str.charCodeAt(i);
    h = h & h;
  }
  return (h >>> 0).toString(16);
}

export function getDeviceFingerprint(): string {
  const STORAGE_KEY = 'app_unique_device_uuid';
  let uuid = '';
  try {
    uuid = localStorage.getItem(STORAGE_KEY) || '';
    if (!uuid) {
      // Generate robust random UUID token
      uuid = 'dev_' + Math.random().toString(36).substring(2) + Date.now().toString(36);
      localStorage.setItem(STORAGE_KEY, uuid);
    }
  } catch (e) {
    uuid = 'fallback_' + Math.random().toString(36).substring(2);
  }

  const n = navigator;
  const s = screen;
  const parts = [
    uuid, // Unique persistent token per browser installation
    n.userAgent,
    n.platform,
    `${s.width}x${s.height}`,
  ].join('|');
  return hashStr(parts);
}

/**
 * Trả về nhãn thiết bị dễ đọc cho GVCN (VD: "iPhone • Safari", "Android • Chrome")
 */
export function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Thiết bị web';
  const ua = navigator.userAgent || '';
  let os = 'Thiết bị';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS/i.test(ua)) os = 'Mac';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Trình duyệt';
  if (/Zalo/i.test(ua)) browser = 'Zalo';
  else if (/FBAN|FBAV/i.test(ua)) browser = 'Facebook';
  else if (/Edg/i.test(ua)) browser = 'Edge';
  else if (/CriOS|Chrome/i.test(ua)) browser = 'Chrome';
  else if (/FxiOS|Firefox/i.test(ua)) browser = 'Firefox';
  else if (/Safari/i.test(ua)) browser = 'Safari';

  return `${os} • ${browser}`;
}

export function getClassDeviceBindings(lop: string): Record<string, StudentDeviceBinding> {
  if (!lop) return {};
  return sGet<Record<string, StudentDeviceBinding>>(`classDeviceBindings:${lopSlug(lop)}`, {});
}

export function setClassDeviceBindings(
  lop: string,
  map: Record<string, StudentDeviceBinding>
): void {
  if (!lop) return;
  sSet(`classDeviceBindings:${lopSlug(lop)}`, map);
}

// Image compression to Data URL (canvas-based)
// 'excuse': giữ độ nét cao (~850-1000px, tối đa ~90KB) để đọc rõ chữ viết tay trên đơn xin phép
// 'proxy': nén gọn nhẹ (~33KB) cho ảnh điểm danh hộ nhận diện khuôn mặt & lớp học
export function fileToCompressedDataURL(
  file: File,
  mode: 'proxy' | 'excuse' = 'proxy'
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const presets =
          mode === 'excuse'
            ? [
                { w: 1000, q: 0.72 },
                { w: 850, q: 0.65 },
                { w: 720, q: 0.58 },
                { w: 600, q: 0.5 },
              ]
            : [
                { w: 700, q: 0.6 },
                { w: 500, q: 0.5 },
                { w: 380, q: 0.4 },
                { w: 260, q: 0.3 },
              ];
        const MAX_LEN = mode === 'excuse' ? 125000 : 45000;
        let result = '';
        for (const p of presets) {
          const scale = Math.min(1, p.w / img.width);
          const w = Math.round(img.width * scale);
          const h = Math.round(img.height * scale);
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, w, h);
            const dataUrl = canvas.toDataURL('image/jpeg', p.q);
            result = dataUrl;
            if (dataUrl.length <= MAX_LEN) break;
          }
        }
        resolve(result || (e.target?.result as string));
      };
      img.onerror = reject;
      img.src = e.target?.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/**
 * Đóng dấu tọa độ GPS, khoảng cách đến tâm lớp và thời gian trực tiếp lên góc dưới ảnh điểm danh hộ của BCS.
 * Giúp ảnh tự mang bằng chứng định vị kể cả khi tải về hoặc xem nhanh.
 */
export function stampGpsWatermarkOnPhoto(
  dataUrl: string,
  info: {
    lat: number;
    lng: number;
    accuracy?: number;
    distance?: number;
    lop?: string;
    timeText?: string;
  }
): Promise<string> {
  return new Promise((resolve) => {
    if (!dataUrl || typeof document === 'undefined') {
      resolve(dataUrl);
      return;
    }
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          resolve(dataUrl);
          return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }

        ctx.drawImage(img, 0, 0, w, h);

        const fontSize = Math.max(11, Math.min(18, Math.round(w * 0.025)));
        const padX = Math.max(8, Math.round(w * 0.022));
        const lineGap = Math.round(fontSize * 1.38);
        const barH = Math.round(lineGap * 2 + fontSize * 0.85);
        const barY = Math.max(0, h - barH);

        // Translucent dark gradient strip at bottom
        const grad = ctx.createLinearGradient(0, barY - 12, 0, h);
        grad.addColorStop(0, 'rgba(10, 20, 16, 0.0)');
        grad.addColorStop(0.22, 'rgba(10, 20, 16, 0.72)');
        grad.addColorStop(1, 'rgba(10, 20, 16, 0.88)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, Math.max(0, barY - 12), w, h - Math.max(0, barY - 12));

        // Left emerald accent bar
        ctx.fillStyle = '#34D399';
        ctx.fillRect(padX, barY + Math.round(fontSize * 0.35), 3, Math.max(16, barH - Math.round(fontSize * 0.7)));

        const textX = padX + 9;
        const accStr = info.accuracy && info.accuracy > 0 ? ` (±${Math.round(info.accuracy)}m)` : '';
        const distStr = info.distance !== undefined ? ` • Cách lớp ~${Math.round(info.distance)}m` : '';
        const line1 = `GPS: ${info.lat.toFixed(6)}, ${info.lng.toFixed(6)}${accStr}${distStr}`;
        const line2 = `${info.timeText || format24hDateTime(Date.now())} • BCS điểm danh hộ${info.lop ? ` • Lớp ${info.lop}` : ''}`;

        ctx.textBaseline = 'top';
        ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
        ctx.fillStyle = '#6EE7B7';
        ctx.fillText(line1, textX, barY + Math.round(fontSize * 0.32), w - textX - padX);

        ctx.font = `600 ${Math.max(10, fontSize - 1)}px system-ui, -apple-system, sans-serif`;
        ctx.fillStyle = '#F8FAFC';
        ctx.fillText(line2, textX, barY + Math.round(fontSize * 0.32) + lineGap, w - textX - padX);

        // Keep compact size for Firestore
        const MAX_LEN = 52000;
        let out = canvas.toDataURL('image/jpeg', 0.65);
        if (out.length > MAX_LEN) {
          out = canvas.toDataURL('image/jpeg', 0.52);
        }
        if (out.length > MAX_LEN) {
          out = canvas.toDataURL('image/jpeg', 0.42);
        }
        resolve(out || dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

// File Parsing for Roster
function looksLikeHeaderCell(v: unknown): boolean {
  const t = String(v || '')
    .trim()
    .toLowerCase();
  return [
    'mshs',
    'ma so',
    'mã số',
    'ma so hs',
    'mã số hs',
    'stt',
    'id',
    'so thu tu',
    'số thứ tự',
    'student id',
    'họ và tên',
    'họ tên',
    'name',
  ].includes(t);
}

export function parseRosterRows(rows: unknown[][]): string {
  return rows
    .map((row) => [String(row[0] || '').trim(), String(row[1] || '').trim()])
    .filter((row) => row[0])
    .filter((row) => !looksLikeHeaderCell(row[0]))
    .map((row) => `${row[0]}, ${row[1]}`)
    .join('\n');
}

export function parseCsvText(text: string): unknown[][] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  const delim =
    lines[0].split(';').length > lines[0].split(',').length ? ';' : ',';
  return lines.map((l) => l.split(delim).map((c) => c.trim()));
}

export async function parseRosterFile(file: File): Promise<string> {
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext === 'csv') {
    const text = await file.text();
    return parseRosterRows(parseCsvText(text));
  } else if (ext === 'xlsx' || ext === 'xls') {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sheetName = wb.SheetNames[0];
    const sheet = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
    });
    return parseRosterRows(rows);
  }
  throw new Error('Định dạng file chưa hỗ trợ. Vui lòng chọn file .csv, .xlsx hoặc .xls');
}

export async function parseSchoolMasterFile(file: File): Promise<Map<string, Student[]>> {
  const ext = file.name.split('.').pop()?.toLowerCase();
  let rawRows: unknown[][] = [];
  if (ext === 'csv') {
    const text = await file.text();
    rawRows = parseCsvText(text);
  } else if (ext === 'xlsx' || ext === 'xls') {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sheetName = wb.SheetNames[0];
    const sheet = wb.Sheets[sheetName];
    rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
    });
  } else {
    throw new Error('Định dạng file chưa hỗ trợ. Vui lòng chọn file .csv, .xlsx hoặc .xls');
  }

  if (rawRows.length === 0) return new Map();

  let idCol = 0;
  let nameCol = 1;
  let lopCol = 2;

  let startRow = 0;
  for (let r = 0; r < Math.min(5, rawRows.length); r++) {
    const row = rawRows[r].map(c => String(c || '').trim().toLowerCase());
    for (let c = 0; c < row.length; c++) {
      const val = row[c];
      if (/mã|id|mshs|maso/.test(val)) idCol = c;
      if (/họ.*tên|name|hoten/.test(val)) nameCol = c;
      if (/lớp|class|phòng/.test(val)) lopCol = c;
    }
    if (row.some(val => /mã|id|tên|name|lớp|class/.test(val))) {
      startRow = r + 1;
      break;
    }
  }

  const classMap = new Map<string, Student[]>();

  for (let r = startRow; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.length === 0) continue;
    const id = String(row[idCol] || '').trim();
    const name = String(row[nameCol] || '').trim();
    const lop = String(row[lopCol] || '').trim().toUpperCase();

    if (!id || !name) continue;
    if (looksLikeHeaderCell(id) || looksLikeHeaderCell(name)) continue;

    const cleanLop = lop || 'CHUA_PHAN_LOP';
    if (!classMap.has(cleanLop)) {
      classMap.set(cleanLop, []);
    }
    classMap.get(cleanLop)!.push({ id, name });
  }

  return classMap;
}

// PIN & Security Management & System Settings
export const MASTER_PIN_KEY = 'security:masterPin';
export const DEFAULT_MASTER_PIN = 'Admin@2026!';
export const DEFAULT_CLASS_PIN = '1234';

export const UNION_PIN_KEY = 'security:unionPin';
export const DEFAULT_UNION_PIN = 'DoanTruong@2026!';

export const MAX_LATE_DAYS_KEY = 'security:maxLateDays';
export const DEFAULT_MAX_LATE_DAYS = 2; // Mặc định BGH cho phép duyệt trễ trong vòng 2 ngày

export const DEFAULT_LATE_GRACE_MINUTES = 10;

export const SHIFT_SCHEDULES_KEY = 'security:shiftSchedules';
export const DEFAULT_SHIFT_SCHEDULES: SchoolShiftSchedules = {
  morning: {
    startTime: '06:30',
    endTime: '07:15',
    excuseDeadline: '17:00',
    lateMinutes: DEFAULT_LATE_GRACE_MINUTES,
  },
  afternoon: {
    startTime: '12:45',
    endTime: '13:30',
    excuseDeadline: '18:00',
    lateMinutes: DEFAULT_LATE_GRACE_MINUTES,
  },
};

export function getMasterPin(): string {
  return sGet<string>(MASTER_PIN_KEY, DEFAULT_MASTER_PIN);
}

export function setMasterPin(pin: string): boolean {
  if (!pin || pin.trim().length < 4) return false;
  return sSet(MASTER_PIN_KEY, pin.trim());
}

export function getUnionPin(): string {
  return sGet<string>(UNION_PIN_KEY, DEFAULT_UNION_PIN);
}

export function setUnionPin(pin: string): boolean {
  if (!pin || pin.trim().length < 4) return false;
  return sSet(UNION_PIN_KEY, pin.trim());
}

export function getMaxLateDays(): number {
  const val = sGet<number>(MAX_LATE_DAYS_KEY, DEFAULT_MAX_LATE_DAYS);
  return typeof val === 'number' && val >= 0 ? val : DEFAULT_MAX_LATE_DAYS;
}

export function setMaxLateDays(days: number): boolean {
  const cleanDays = Math.max(0, Math.floor(days));
  return sSet(MAX_LATE_DAYS_KEY, cleanDays);
}

export function normalizeLateMinutes(
  val: unknown,
  fallback: number = DEFAULT_LATE_GRACE_MINUTES
): number {
  const num =
    typeof val === 'number'
      ? val
      : typeof val === 'string' && val.trim() !== ''
      ? Number(val.trim())
      : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(120, Math.max(0, Math.floor(num)));
}

function normalizeShiftPreset(
  preset: Partial<ShiftSchedulePreset> | undefined,
  fallback: ShiftSchedulePreset
): ShiftSchedulePreset {
  const isTime = (v: unknown) => typeof v === 'string' && /^\d{2}:\d{2}$/.test(v.trim());
  return {
    startTime: isTime(preset?.startTime) ? preset!.startTime!.trim() : fallback.startTime,
    endTime: isTime(preset?.endTime) ? preset!.endTime!.trim() : fallback.endTime,
    excuseDeadline: isTime(preset?.excuseDeadline) ? preset!.excuseDeadline!.trim() : fallback.excuseDeadline,
    lateMinutes: normalizeLateMinutes(preset?.lateMinutes, fallback.lateMinutes),
  };
}

export function getSchoolShiftSchedules(): SchoolShiftSchedules {
  const stored = sGet<Partial<SchoolShiftSchedules> | null>(SHIFT_SCHEDULES_KEY, null);
  return {
    morning: normalizeShiftPreset(stored?.morning, DEFAULT_SHIFT_SCHEDULES.morning),
    afternoon: normalizeShiftPreset(stored?.afternoon, DEFAULT_SHIFT_SCHEDULES.afternoon),
    updatedAt: typeof stored?.updatedAt === 'number' ? stored.updatedAt : undefined,
  };
}

export function setSchoolShiftSchedules(schedules: SchoolShiftSchedules): boolean {
  const normalized: SchoolShiftSchedules = {
    morning: normalizeShiftPreset(schedules?.morning, DEFAULT_SHIFT_SCHEDULES.morning),
    afternoon: normalizeShiftPreset(schedules?.afternoon, DEFAULT_SHIFT_SCHEDULES.afternoon),
    updatedAt: schedules?.updatedAt || Date.now(),
  };
  return sSet(SHIFT_SCHEDULES_KEY, normalized);
}

export function getEffectiveLateMinutes(
  cfg?: ClassConfig | null,
  overrideSchedules?: Partial<SchoolShiftSchedules> | null
): number {
  if (typeof cfg?.lateMinutes === 'number' && Number.isFinite(cfg.lateMinutes)) {
    return normalizeLateMinutes(cfg.lateMinutes, DEFAULT_LATE_GRACE_MINUTES);
  }
  const inferredShift: AttendanceShift =
    cfg?.shift === 'afternoon' || (!cfg?.shift && Boolean(cfg?.startTime && cfg.startTime >= '12:00'))
      ? 'afternoon'
      : 'morning';
  const schedules = overrideSchedules
    ? {
        morning: normalizeShiftPreset(overrideSchedules.morning, DEFAULT_SHIFT_SCHEDULES.morning),
        afternoon: normalizeShiftPreset(overrideSchedules.afternoon, DEFAULT_SHIFT_SCHEDULES.afternoon),
      }
    : getSchoolShiftSchedules();
  return normalizeLateMinutes(schedules[inferredShift]?.lateMinutes, DEFAULT_LATE_GRACE_MINUTES);
}

export function isExtraShiftScheduledForDate(
  cfg: ClassConfig | null | undefined,
  dateKey: string
): boolean {
  if (!cfg?.enableExtraShift) return false;
  const dow = getDayOfWeekFromDateKey(dateKey);
  if (dow === null) return false;
  const days = Array.isArray(cfg.extraShiftDays) ? cfg.extraShiftDays : [1, 2, 3, 4, 5, 6];
  return days.includes(dow);
}

export function getExtraShiftSubjectForDate(
  cfg: ClassConfig | null | undefined,
  dateKey: string
): string {
  if (!cfg) return 'Học thêm / Trái buổi';
  const dow = getDayOfWeekFromDateKey(dateKey);
  if (dow !== null && cfg.extraShiftSubjects && cfg.extraShiftSubjects[String(dow)]?.trim()) {
    return cfg.extraShiftSubjects[String(dow)].trim();
  }
  return cfg.extraShiftLabel?.trim() || 'Học thêm / Phụ đạo trái buổi';
}

export function getEffectiveSessionConfig(
  cfg?: ClassConfig | null,
  sessionMode: 'main' | 'extra' = 'main',
  overrideSchedules?: Partial<SchoolShiftSchedules> | null
): {
  startTime: string;
  endTime: string;
  lateMinutes: number;
  lateEndTime: string;
  isExtra: boolean;
  shiftLabel: string;
  sessionLabel: string;
} {
  const schedules = overrideSchedules
    ? {
        morning: normalizeShiftPreset(overrideSchedules.morning, DEFAULT_SHIFT_SCHEDULES.morning),
        afternoon: normalizeShiftPreset(overrideSchedules.afternoon, DEFAULT_SHIFT_SCHEDULES.afternoon),
      }
    : getSchoolShiftSchedules();

  const mainIsAfternoon =
    cfg?.shift === 'afternoon' || (!cfg?.shift && Boolean(cfg?.startTime && cfg.startTime >= '12:00'));

  if (sessionMode === 'extra') {
    const oppositePreset = mainIsAfternoon ? schedules.morning : schedules.afternoon;
    const startTime =
      cfg?.extraStartTime && /^\d{2}:\d{2}$/.test(cfg.extraStartTime.trim())
        ? cfg.extraStartTime.trim()
        : oppositePreset.startTime;
    const endTime =
      cfg?.extraEndTime && /^\d{2}:\d{2}$/.test(cfg.extraEndTime.trim())
        ? cfg.extraEndTime.trim()
        : oppositePreset.endTime;
    const lateMinutes =
      typeof cfg?.extraLateMinutes === 'number' && Number.isFinite(cfg.extraLateMinutes)
        ? normalizeLateMinutes(cfg.extraLateMinutes, oppositePreset.lateMinutes)
        : normalizeLateMinutes(oppositePreset.lateMinutes, DEFAULT_LATE_GRACE_MINUTES);
    const lateEndTime = addMinutesToTime(endTime, lateMinutes);
    const shiftLabel = startTime >= '12:00' ? 'Ca chiều trái buổi' : 'Ca sáng trái buổi';
    return {
      startTime,
      endTime,
      lateMinutes,
      lateEndTime,
      isExtra: true,
      shiftLabel,
      sessionLabel: shiftLabel,
    };
  }

  const startTime = cfg?.startTime || schedules.morning.startTime;
  const endTime = cfg?.endTime || schedules.morning.endTime;
  const lateMinutes = getEffectiveLateMinutes(cfg, schedules);
  const lateEndTime = addMinutesToTime(endTime, lateMinutes);
  const shiftLabel = mainIsAfternoon ? 'Ca chiều chính khóa' : 'Ca sáng chính khóa';
  return {
    startTime,
    endTime,
    lateMinutes,
    lateEndTime,
    isExtra: false,
    shiftLabel,
    sessionLabel: shiftLabel,
  };
}

export const SCHOOL_DEFAULT_GPS_KEY = 'security:defaultGps';

export function normalizeSchoolDefaultGps(
  raw?: Partial<SchoolDefaultGps> | null
): SchoolDefaultGps | null {
  if (!raw) return null;
  const lat = typeof raw.lat === 'number' && Number.isFinite(raw.lat) ? raw.lat : 0;
  const lng = typeof raw.lng === 'number' && Number.isFinite(raw.lng) ? raw.lng : 0;
  const radius =
    typeof raw.radius === 'number' && Number.isFinite(raw.radius) && raw.radius > 0
      ? Math.min(2000, Math.max(10, Math.round(raw.radius)))
      : 80;
  if (lat === 0 && lng === 0) return null;
  return {
    lat,
    lng,
    radius,
    ...(typeof raw.updatedAt === 'number' ? { updatedAt: raw.updatedAt } : {}),
  };
}

export function getSchoolDefaultGps(): SchoolDefaultGps | null {
  const stored = sGet<Partial<SchoolDefaultGps> | null>(SCHOOL_DEFAULT_GPS_KEY, null);
  return normalizeSchoolDefaultGps(stored);
}

export function setSchoolDefaultGps(gps: SchoolDefaultGps | null): boolean {
  if (!gps) {
    return sSet(SCHOOL_DEFAULT_GPS_KEY, null);
  }
  const normalized = normalizeSchoolDefaultGps({
    ...gps,
    updatedAt: gps.updatedAt || Date.now(),
  });
  return sSet(SCHOOL_DEFAULT_GPS_KEY, normalized);
}

export function buildClassConfigWithGps(
  existingCfg: ClassConfig | null,
  gps: { lat: number; lng: number; radius: number },
  schedules: SchoolShiftSchedules = getSchoolShiftSchedules()
): ClassConfig {
  const fallbackShift: AttendanceShift =
    existingCfg?.shift === 'afternoon' || (!existingCfg?.shift && Boolean(existingCfg?.startTime && existingCfg.startTime >= '12:00'))
      ? 'afternoon'
      : 'morning';
  const preset = fallbackShift === 'afternoon' ? schedules.afternoon : schedules.morning;
  const cleanRadius = Math.min(2000, Math.max(10, Math.round(gps.radius || 80)));

  return {
    ...(existingCfg || {}),
    lat: gps.lat,
    lng: gps.lng,
    radius: cleanRadius,
    startTime: existingCfg?.startTime || preset.startTime,
    endTime: existingCfg?.endTime || preset.endTime,
    excuseDeadline: existingCfg?.excuseDeadline || preset.excuseDeadline,
    lateMinutes:
      typeof existingCfg?.lateMinutes === 'number' && Number.isFinite(existingCfg.lateMinutes)
        ? existingCfg.lateMinutes
        : preset.lateMinutes,
    ...(existingCfg?.shift ? { shift: existingCfg.shift } : { shift: fallbackShift }),
  };
}

export function buildClassConfigForShift(
  existingCfg: ClassConfig | null,
  shift: AttendanceShift,
  schedules: SchoolShiftSchedules = getSchoolShiftSchedules()
): ClassConfig {
  const rawPreset = shift === 'afternoon' ? schedules.afternoon : schedules.morning;
  const fallback = shift === 'afternoon' ? DEFAULT_SHIFT_SCHEDULES.afternoon : DEFAULT_SHIFT_SCHEDULES.morning;
  const preset = normalizeShiftPreset(rawPreset, fallback);
  const hasExistingGps = Boolean(
    existingCfg &&
      typeof existingCfg.lat === 'number' &&
      typeof existingCfg.lng === 'number' &&
      (existingCfg.lat !== 0 || existingCfg.lng !== 0)
  );
  const defaultGps = !hasExistingGps ? getSchoolDefaultGps() : null;
  return {
    ...(existingCfg || {}),
    lat: hasExistingGps ? existingCfg!.lat : defaultGps?.lat ?? 0,
    lng: hasExistingGps ? existingCfg!.lng : defaultGps?.lng ?? 0,
    radius:
      hasExistingGps && existingCfg?.radius && existingCfg.radius > 0
        ? existingCfg.radius
        : defaultGps?.radius ?? (existingCfg?.radius && existingCfg.radius > 0 ? existingCfg.radius : 80),
    startTime: preset.startTime,
    endTime: preset.endTime,
    excuseDeadline: preset.excuseDeadline,
    shift,
    lateMinutes: preset.lateMinutes,
  };
}

export const ATTENDANCE_START_KEY = 'security:attendanceStart';
export const DEFAULT_ATTENDANCE_START: SchoolAttendanceStart = {
  enabled: false,
  startDate: '',
  startTime: '06:30',
};

export function normalizeSchoolAttendanceStart(
  raw?: Partial<SchoolAttendanceStart> | null
): SchoolAttendanceStart {
  const startDate =
    typeof raw?.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.startDate.trim())
      ? raw.startDate.trim()
      : '';
  const startTime =
    typeof raw?.startTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.startTime.trim())
      ? raw.startTime.trim()
      : DEFAULT_ATTENDANCE_START.startTime;
  const enabled = Boolean(raw?.enabled && startDate);
  return {
    enabled,
    startDate,
    startTime,
    ...(typeof raw?.updatedAt === 'number' ? { updatedAt: raw.updatedAt } : {}),
  };
}

export function getSchoolAttendanceStart(): SchoolAttendanceStart {
  const stored = sGet<Partial<SchoolAttendanceStart> | null>(ATTENDANCE_START_KEY, null);
  return normalizeSchoolAttendanceStart(stored);
}

export function setSchoolAttendanceStart(cfg: SchoolAttendanceStart): boolean {
  const normalized = normalizeSchoolAttendanceStart({
    ...cfg,
    updatedAt: cfg?.updatedAt || Date.now(),
  });
  return sSet(ATTENDANCE_START_KEY, normalized);
}

/**
 * Check if a given date & time (defaults to now) is strictly before BGH's configured school-wide attendance start.
 */
export function isBeforeSchoolAttendanceStart(
  dateStr?: string,
  timeStr?: string,
  overrideRule?: SchoolAttendanceStart | null
): boolean {
  const rule = overrideRule ? normalizeSchoolAttendanceStart(overrideRule) : getSchoolAttendanceStart();
  if (!rule.enabled || !rule.startDate) return false;
  const d = extractBaseDateKey(dateStr || localDateKey());
  if (!d) return false;
  if (d < rule.startDate) return true;
  if (d > rule.startDate) return false;
  const t = (timeStr || localTimeKey()).trim();
  if (!t) return false;
  return t < (rule.startTime || '00:00');
}

/**
 * Check whether a class's session on `dateStr` occurs before the school-wide attendance start rule.
 */
export function isClassSessionBeforeAttendanceStart(
  dateStr: string,
  classCfg?: ClassConfig | null,
  currentNowTime?: string
): boolean {
  const rule = getSchoolAttendanceStart();
  const baseDate = extractBaseDateKey(dateStr);
  if (!rule.enabled || !rule.startDate || !baseDate) return false;
  if (baseDate < rule.startDate) return true;
  if (baseDate > rule.startDate) return false;

  const today = localDateKey();
  const nowTime = (currentNowTime || localTimeKey()).trim();
  if (baseDate === today && nowTime < rule.startTime) {
    return true;
  }
  const sessionMode = isExtraSessionDateKey(dateStr) ? 'extra' : 'main';
  const sessionCfg = getEffectiveSessionConfig(classCfg, sessionMode);
  if (sessionCfg.lateEndTime && sessionCfg.lateEndTime < rule.startTime) {
    return true;
  }
  return false;
}

/**
 * Tính số ngày cách hôm nay (dương: quá khứ, 0: hôm nay, âm: tương lai)
 */
export function getDaysDiffFromToday(dateStr: string): number {
  const baseDate = extractBaseDateKey(dateStr);
  if (!baseDate) return 0;
  const todayStr = localDateKey();
  if (baseDate === todayStr) return 0;

  const parts1 = baseDate.split('-').map(Number);
  const parts2 = todayStr.split('-').map(Number);
  if (parts1.length !== 3 || parts2.length !== 3) return 0;

  const dt1 = new Date(parts1[0], parts1[1] - 1, parts1[2]);
  const dt2 = new Date(parts2[0], parts2[1] - 1, parts2[2]);

  const diffTime = dt2.getTime() - dt1.getTime();
  return Math.round(diffTime / (1000 * 60 * 60 * 24));
}

/**
 * Kiểm tra xem ngày có nằm trong phạm vi cho phép nộp/duyệt đơn trễ không
 */
export function isDateWithinLateWindow(dateStr: string, maxDays: number = getMaxLateDays()): {
  isAllowed: boolean;
  diffDays: number;
  isToday: boolean;
  isFuture: boolean;
  isExpired: boolean;
} {
  const diffDays = getDaysDiffFromToday(dateStr);
  const isToday = diffDays === 0;
  const isFuture = diffDays < 0;
  const isExpired = diffDays > maxDays;
  const isAllowed = !isFuture && diffDays <= maxDays;

  return { isAllowed, diffDays, isToday, isFuture, isExpired };
}

export function calculateSupplementDeadline(dateStr: string, maxDays: number = getMaxLateDays()): string {
  try {
    const baseDate = extractBaseDateKey(dateStr);
    const parts = baseDate.split('-').map(Number);
    if (parts.length !== 3) return dateStr;
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    dt.setDate(dt.getDate() + maxDays);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(dt.getDate())}/${pad(dt.getMonth() + 1)}/${dt.getFullYear()}`;
  } catch {
    return dateStr;
  }
}

export function getClassPin(lop: string): string | null {
  const clean = (lop || '').trim();
  if (!clean) return null;

  const exactSlug = lopSlug(clean);
  const direct = sGet<string | number | null>('classPin:' + exactSlug, null);
  if (direct !== null && direct !== undefined && String(direct).trim()) {
    return String(direct).trim();
  }

  const upperSlug = lopSlug(clean.toUpperCase());
  if (upperSlug !== exactSlug) {
    const upperVal = sGet<string | number | null>('classPin:' + upperSlug, null);
    if (upperVal !== null && upperVal !== undefined && String(upperVal).trim()) {
      return String(upperVal).trim();
    }
  }

  // Case-insensitive localStorage scan across current school's classPin keys
  try {
    if (typeof localStorage !== 'undefined') {
      const prefix = `sc_${getSchoolId()}:classPin:`;
      const targetLower = exactSlug.toLowerCase();
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) {
          const slugPart = k.slice(prefix.length).toLowerCase();
          if (slugPart === targetLower) {
            const raw = localStorage.getItem(k);
            if (raw !== null) {
              const parsed = JSON.parse(raw);
              if (parsed !== null && parsed !== undefined && String(parsed).trim()) {
                return String(parsed).trim();
              }
            }
          }
        }
      }
    }
  } catch {
    // Ignore storage scan errors
  }

  return null;
}

export function setClassPin(lop: string, pin: string): boolean {
  if (!lop || !pin) return false;
  return sSet('classPin:' + lopSlug(lop), String(pin).trim());
}

export function hasClassPin(lop: string): boolean {
  return getClassPin(lop) !== null;
}

export function checkClassPin(lop: string, inputPin: string): { valid: boolean; isMaster: boolean } {
  const cleanPin = (inputPin || '').trim();
  if (!cleanPin) return { valid: false, isMaster: false };

  // Check Master PIN
  const masterPin = String(getMasterPin() || '').trim();
  if (masterPin && cleanPin === masterPin) {
    return { valid: true, isMaster: true };
  }

  // Require a class context for class-level PIN check
  const cleanLop = (lop || '').trim();
  if (!cleanLop) return { valid: false, isMaster: false };

  // Check Class-specific PIN; fall back to DEFAULT_CLASS_PIN ('1234') if no custom PIN has been set yet
  const classPin = getClassPin(cleanLop);
  const effectiveClassPin = classPin || DEFAULT_CLASS_PIN;
  if (effectiveClassPin === cleanPin) {
    return { valid: true, isMaster: false };
  }

  return { valid: false, isMaster: false };
}

export function clearClassAttendanceData(lop: string): boolean {
  const clean = lop.trim();
  if (!clean) return false;
  const slug = lopSlug(clean);
  try {
    const prefix = `sc_${getSchoolId()}:`;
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
    console.error('Error clearing class attendance data', e);
  }
  return true;
}

export function deleteLop(lop: string): boolean {
  const clean = lop.trim();
  if (!clean) return false;
  const list = getLopList();
  const filtered = list.filter((l) => l.toLowerCase() !== clean.toLowerCase());
  sSet(ROSTER_LIST_KEY, filtered);

  const slug = lopSlug(clean);
  try {
    const prefix = `sc_${getSchoolId()}:`;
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
    console.error('Error deleting class keys', e);
  }
  return true;
}

// Seed sample class if first time and not initialized before
export function initializeSampleDataIfEmpty() {
  const isInitialized = sGet<boolean>('app_initialized', false);
  if (!isInitialized) {
    sSet('app_initialized', true);
  }
}

export function getWeekRange(dateStr: string): { start: string; end: string; label: string } {
  if (!dateStr || !dateStr.includes('-')) {
    const today = new Date();
    dateStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  }
  const parts = dateStr.split('-');
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);
  const d = new Date(y, m, day);

  const dayOfWeek = d.getDay(); // 0 is Sun, 1 is Mon...
  const diffToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;

  const monday = new Date(d);
  monday.setDate(d.getDate() - diffToMonday);

  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  const fmt = (dt: Date) => `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
  const start = fmt(monday);
  const end = fmt(sunday);
  const label = `Tuần: ${pad(monday.getDate())}/${pad(monday.getMonth() + 1)} - ${pad(sunday.getDate())}/${pad(sunday.getMonth() + 1)}/${sunday.getFullYear()}`;
  return { start, end, label };
}

export function isDateInReportRange(
  dateStr: string,
  mode: ReportMode,
  targetValue: string,
  filter?: ReportFilterConfig
): boolean {
  if (!dateStr) return false;
  const baseDate = extractBaseDateKey(dateStr);
  const baseTarget = extractBaseDateKey(targetValue);

  let inPeriod = false;
  if (mode === 'day') {
    inPeriod = dateStr === targetValue || baseDate === baseTarget;
  } else if (mode === 'week') {
    const { start, end } = getWeekRange(baseTarget);
    inPeriod = baseDate >= start && baseDate <= end;
  } else if (mode === 'month') {
    inPeriod = baseDate.startsWith(targetValue);
  } else if (mode === 'semester') {
    const parts = baseDate.split('-');
    if (parts.length === 3) {
      const m = parseInt(parts[1], 10);
      if (targetValue === 'HK1') {
        inPeriod = [9, 10, 11, 12, 1].includes(m);
      } else if (targetValue === 'HK2') {
        inPeriod = [2, 3, 4, 5, 6, 7, 8].includes(m);
      }
    }
  } else if (mode === 'custom') {
    const sDate = extractBaseDateKey(filter?.startDate || baseTarget);
    const eDate = extractBaseDateKey(filter?.endDate || sDate);
    const minD = sDate <= eDate ? sDate : eDate;
    const maxD = sDate <= eDate ? eDate : sDate;
    inPeriod = Boolean(minD && maxD && baseDate >= minD && baseDate <= maxD);
  }

  if (!inPeriod) return false;

  // Weekday filter (1 = Mon ... 6 = Sat, 0 = Sun) for multi-day modes
  if (mode !== 'day' && filter?.weekdays && filter.weekdays.length > 0 && filter.weekdays.length < 7) {
    const parts = baseDate.split('-');
    if (parts.length === 3) {
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      const d = parseInt(parts[2], 10);
      const dow = new Date(y, m, d).getDay();
      if (!filter.weekdays.includes(dow)) {
        return false;
      }
    }
  }

  return true;
}

export function isSessionMatchingShiftAndTimeFilter(
  dateStr: string,
  classCfg: ClassConfig | null,
  filter?: ReportFilterConfig
): boolean {
  const isExtra = isExtraSessionDateKey(dateStr);
  const classShift: 'morning' | 'afternoon' = classCfg?.shift === 'afternoon' ? 'afternoon' : 'morning';
  const shiftFilter: ReportShiftFilter = filter?.shiftFilter || 'all';

  if (shiftFilter === 'morning') {
    if (isExtra || classShift !== 'morning') return false;
  } else if (shiftFilter === 'afternoon') {
    if (isExtra || classShift !== 'afternoon') return false;
  } else if (shiftFilter === 'extra') {
    if (!isExtra) return false;
  }

  return true;
}

export function isRecordMatchingTimeWindow(
  record: AttendanceRecord | undefined,
  dateStr: string,
  classCfg: ClassConfig | null,
  filter?: ReportFilterConfig
): boolean {
  if (!filter?.enableTimeFilter || !filter.startTime || !filter.endTime) {
    return true;
  }
  const isExtra = isExtraSessionDateKey(dateStr);
  const effCfg = getEffectiveSessionConfig(classCfg, isExtra ? 'extra' : 'main');
  let hm = effCfg.startTime || '07:00';

  const ts =
    record?.checkinTime ||
    record?.excuseSubmittedAt ||
    record?.excuseDecidedAt ||
    record?.lastUpdatedByTeacherAt;
  if (ts) {
    hm = localTimeKey(new Date(ts));
  }

  if (filter.startTime <= filter.endTime) {
    return hm >= filter.startTime && hm <= filter.endTime;
  }
  // Overnight wrap
  return hm >= filter.startTime || hm <= filter.endTime;
}

export function getReportModeLabel(
  mode: ReportMode,
  targetValue: string,
  filter?: ReportFilterConfig
): string {
  let baseLabel = targetValue;
  if (mode === 'day') {
    baseLabel = `Ngày ${fmtDateVN(targetValue)}`;
  } else if (mode === 'week') {
    const { label } = getWeekRange(targetValue);
    baseLabel = label;
  } else if (mode === 'month') {
    const parts = targetValue.split('-');
    if (parts.length >= 2) baseLabel = `Tháng ${parts[1]}/${parts[0]}`;
    else baseLabel = `Tháng ${targetValue}`;
  } else if (mode === 'semester') {
    baseLabel =
      targetValue === 'HK1' ? 'Học kỳ 1 (Tháng 9 - Tháng 1)' : 'Học kỳ 2 (Tháng 2 - Tháng 8)';
  } else if (mode === 'custom') {
    const sDate = filter?.startDate || targetValue;
    const eDate = filter?.endDate || sDate;
    baseLabel = `Từ ngày ${fmtDateVN(sDate)} đến ngày ${fmtDateVN(eDate)}`;
  }

  if (!filter) return baseLabel;

  const extras: string[] = [];

  if (mode !== 'day' && filter.weekdays && filter.weekdays.length > 0 && filter.weekdays.length < 7) {
    const sorted = [...filter.weekdays].sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b));
    const keyStr = sorted.join(',');
    if (keyStr === '1,2,3,4,5') {
      extras.push('Thứ 2 – Thứ 6');
    } else if (keyStr === '1,2,3,4,5,6') {
      extras.push('Thứ 2 – Thứ 7');
    } else {
      const dayNames: Record<number, string> = {
        1: 'T2',
        2: 'T3',
        3: 'T4',
        4: 'T5',
        5: 'T6',
        6: 'T7',
        0: 'CN',
      };
      extras.push(sorted.map((d) => dayNames[d] || '').join(', '));
    }
  }

  if (filter.shiftFilter && filter.shiftFilter !== 'all') {
    if (filter.shiftFilter === 'morning') extras.push('Ca sáng');
    else if (filter.shiftFilter === 'afternoon') extras.push('Ca chiều');
    else if (filter.shiftFilter === 'extra') extras.push('Ca trái buổi / Học thêm');
  }

  if (filter.enableTimeFilter && filter.startTime && filter.endTime) {
    extras.push(`Khung giờ ${filter.startTime} – ${filter.endTime}`);
  }

  if (filter.statusFilter && filter.statusFilter !== 'all') {
    const statusLabels: Record<ReportStatusFilter, string> = {
      all: 'Tất cả trạng thái',
      all_absent: 'Vắng có phép & Không phép',
      excused_only: 'Chỉ Vắng có phép',
      unexcused_only: 'Chỉ Vắng không phép',
      owing_paper: 'Chỉ Đang nợ đơn xin phép',
      paid_paper: 'Chỉ Đã trả / Đã nộp đơn xin phép',
      proxy_checkin: 'Chỉ Điểm danh hộ (Kèm ảnh & EXIF)',
      late_only: 'Chỉ Đi muộn',
    };
    extras.push(statusLabels[filter.statusFilter]);
  }

  return extras.length > 0 ? `${baseLabel} • ${extras.join(' • ')}` : baseLabel;
}

export const BGH_REPORT_PRESET_KEY = 'bgh_report_preset';

export interface BghReportPreset extends ReportFilterConfig {
  reportMode: ReportMode;
}

export function getBghReportPreset(): BghReportPreset {
  const today = localDateKey();
  const weekRange = getWeekRange(today);
  return sGet<BghReportPreset>(BGH_REPORT_PRESET_KEY, {
    reportMode: 'week',
    startDate: weekRange.start,
    endDate: weekRange.end,
    weekdays: [1, 2, 3, 4, 5],
    shiftFilter: 'all',
    enableTimeFilter: false,
    startTime: '06:30',
    endTime: '17:30',
    statusFilter: 'all',
  });
}

export function setBghReportPreset(preset: BghReportPreset): void {
  sSet(BGH_REPORT_PRESET_KEY, preset);
}

export function getClassReportConfirmationsMap(lop: string): Record<string, MonthlyReportSignoff> {
  if (!lop) return {};
  return sGet<Record<string, MonthlyReportSignoff>>('reportConfirmations:' + lopSlug(lop), {});
}

export function getPeriodReportConfirmation(
  lop: string,
  mode: ReportMode,
  targetValue: string
): MonthlyReportSignoff | null {
  if (!lop || !targetValue) return null;
  if (mode === 'day') {
    const day = getDayData(lop, targetValue);
    if (day?.dailyReportSignoff?.isFinalized) {
      const s = day.dailyReportSignoff;
      const total = s.summary?.totalStudents || getRoster(lop).length;
      const present = s.summary?.presentCount ?? 0;
      return {
        lop,
        monthKey: `day:${targetValue}`,
        signedAt: s.finalizedAt,
        teacherName: s.teacherName || `GVCN Lớp ${lop}`,
        note: s.note,
        summary: {
          totalStudents: total,
          totalDaysRecorded: 1,
          finalizedDaysCount: 1,
          presentCount: present,
          excusedCount: s.summary?.excusedCount ?? 0,
          absentCount: s.summary?.absentCount ?? 0,
          rate: total > 0 ? Math.round((present / total) * 100) : 0,
        },
      };
    }
  }
  const map = getClassReportConfirmationsMap(lop);
  return map[`${mode}:${targetValue}`] || (mode === 'month' ? map[targetValue] || null : null);
}

export function setPeriodReportConfirmation(
  lop: string,
  mode: ReportMode,
  targetValue: string,
  signoff: MonthlyReportSignoff | null
): Record<string, MonthlyReportSignoff> {
  if (!lop || !targetValue) return {};
  const slug = lopSlug(lop);
  const map = { ...getClassReportConfirmationsMap(lop) };
  const key = `${mode}:${targetValue}`;
  if (signoff) {
    map[key] = signoff;
    if (mode === 'month') {
      map[targetValue] = signoff;
    }
  } else {
    delete map[key];
    if (mode === 'month') {
      delete map[targetValue];
    }
  }
  sSet('reportConfirmations:' + slug, map);
  return map;
}

export function getAttendanceReport(
  lop: string,
  mode: ReportMode,
  targetValue: string,
  filter?: ReportFilterConfig
): ClassAttendanceReport {
  const canonicalLop = resolveCanonicalLop(lop);
  const roster = getRoster(canonicalLop);
  const slug = lopSlug(canonicalLop);
  const prefix = `sc_${getSchoolId()}:day:${slug}:`;

  const dayRecordsList: {
    date: string;
    records: Record<string, AttendanceRecord>;
    isFinalized: boolean;
  }[] = [];

  const classCfg = getClassConfig(canonicalLop);
  const seenDates = new Set<string>();

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        const dateStr = k.replace(prefix, '');
        if (seenDates.has(dateStr)) continue;
        if (
          isDateInReportRange(dateStr, mode, targetValue, filter) &&
          !isClassSessionBeforeAttendanceStart(dateStr, classCfg) &&
          isSessionMatchingShiftAndTimeFilter(dateStr, classCfg, filter)
        ) {
          const dayData = sGet<DayData | null>(k.replace(`sc_${getSchoolId()}:`, ''), null);
          if (dayData && dayData.records) {
            const hasAnyRecord = Object.keys(dayData.records).length > 0;
            const isExplicitlyFinalizedOrClosed =
              dayData.status === 'closed' || Boolean(dayData.dailyReportSignoff?.isFinalized);
            // Ignore empty open placeholder days so every device computes identical day & absence counts
            if (!hasAnyRecord && !isExplicitlyFinalizedOrClosed) {
              continue;
            }
            if (filter?.enableTimeFilter && filter.startTime && filter.endTime) {
              const isExtra = isExtraSessionDateKey(dateStr);
              const effCfg = getEffectiveSessionConfig(classCfg, isExtra ? 'extra' : 'main');
              const sessionStart = effCfg.startTime || '07:00';
              const anyRecordMatches = Object.values(dayData.records).some((r) =>
                isRecordMatchingTimeWindow(r, dateStr, classCfg, filter)
              );
              const sessionMatches =
                filter.startTime <= filter.endTime
                  ? sessionStart >= filter.startTime && sessionStart <= filter.endTime
                  : sessionStart >= filter.startTime || sessionStart <= filter.endTime;
              if (!anyRecordMatches && !sessionMatches) {
                continue;
              }
            }
            seenDates.add(dateStr);
            dayRecordsList.push({
              date: dateStr,
              records: dayData.records,
              isFinalized: Boolean(dayData.dailyReportSignoff?.isFinalized),
            });
          }
        }
      }
    }
  } catch (e) {
    console.error('Error computing attendance report', e);
  }

  // Deterministic chronological ordering across all browsers/OSes
  dayRecordsList.sort((a, b) => a.date.localeCompare(b.date));

  const totalDays = dayRecordsList.length;
  const finalizedDaysCount = dayRecordsList.filter((d) => d.isFinalized).length;

  const statsMap: Record<
    string,
    {
      present: number;
      late: number;
      excused: number;
      absent: number;
      owingPaper: number;
      paidPaper: number;
      proxyCheckin: number;
    }
  > = {};
  roster.forEach((s) => {
    statsMap[s.id] = {
      present: 0,
      late: 0,
      excused: 0,
      absent: 0,
      owingPaper: 0,
      paidPaper: 0,
      proxyCheckin: 0,
    };
  });

  let classOwingPaper = 0;
  let classPaidPaper = 0;
  let classProxyCheckin = 0;
  let classLate = 0;

  dayRecordsList.forEach((d) => {
    roster.forEach((s) => {
      const rec = d.records[s.id];
      if (!isRecordMatchingTimeWindow(rec, d.date, classCfg, filter)) {
        return;
      }
      const st = rec?.status || 'none';
      if (st === 'present' || st === 'late') {
        statsMap[s.id].present++;
        if (st === 'late') {
          statsMap[s.id].late++;
          classLate++;
        }
      } else if (['excused_pending', 'excused_approved', 'excused_rejected'].includes(st)) {
        statsMap[s.id].excused++;
      } else if (st === 'absent') {
        statsMap[s.id].absent++;
      }

      if (rec?.excuseDebtType === 'owing_paper') {
        statsMap[s.id].owingPaper++;
        classOwingPaper++;
      } else if (
        rec?.excuseDebtType === 'has_paper' ||
        (Boolean(rec?.excusePhoto) &&
          ['excused_pending', 'excused_approved'].includes(st))
      ) {
        statsMap[s.id].paidPaper++;
        classPaidPaper++;
      }

      if (
        st === 'proxy_pending' ||
        rec?.checkinSource === 'monitor_proxy' ||
        Boolean(rec?.proxyPhoto)
      ) {
        statsMap[s.id].proxyCheckin++;
        classProxyCheckin++;
      }
    });
  });

  const studentsStats: StudentReportStats[] = roster.map((s) => {
    const st = statsMap[s.id] || {
      present: 0,
      late: 0,
      excused: 0,
      absent: 0,
      owingPaper: 0,
      paidPaper: 0,
      proxyCheckin: 0,
    };
    const recordedCount = totalDays;
    const rate = recordedCount > 0 ? Math.round((st.present / recordedCount) * 100) : 0;
    return {
      studentId: s.id,
      name: s.name,
      totalSessions: recordedCount,
      presentCount: st.present,
      lateCount: st.late,
      excusedCount: st.excused,
      absentCount: st.absent,
      owingPaperCount: st.owingPaper,
      paidPaperCount: st.paidPaper,
      proxyCheckinCount: st.proxyCheckin,
      rate,
    };
  });

  return {
    lop,
    totalDaysRecorded: totalDays,
    finalizedDaysCount,
    owingPaperCount: classOwingPaper,
    paidPaperCount: classPaidPaper,
    proxyCheckinCount: classProxyCheckin,
    lateCount: classLate,
    students: studentsStats,
  };
}

export function getDetailedAbsenceRecords(
  lop: string,
  mode: ReportMode,
  targetValue: string,
  filter?: ReportFilterConfig
): DetailedAbsenceRecord[] {
  const roster = getRoster(lop);
  const slug = lopSlug(lop);
  const prefix = `sc_${getSchoolId()}:day:${slug}:`;
  const result: DetailedAbsenceRecord[] = [];

  const studentNameMap: Record<string, string> = {};
  roster.forEach((s) => {
    studentNameMap[s.id] = s.name;
  });

  const classCfg = getClassConfig(lop);
  const statusFilter: ReportStatusFilter = filter?.statusFilter || 'all';

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        const dateStr = k.replace(prefix, '');
        if (
          isDateInReportRange(dateStr, mode, targetValue, filter) &&
          !isClassSessionBeforeAttendanceStart(dateStr, classCfg) &&
          isSessionMatchingShiftAndTimeFilter(dateStr, classCfg, filter)
        ) {
          const dayData = sGet<DayData | null>(k.replace(`sc_${getSchoolId()}:`, ''), null);
          if (dayData && dayData.records) {
            const isExtra = isExtraSessionDateKey(dateStr);
            const sessionShift: 'morning' | 'afternoon' | 'extra' = isExtra
              ? 'extra'
              : classCfg?.shift === 'afternoon'
              ? 'afternoon'
              : 'morning';

            Object.entries(dayData.records).forEach(([studentId, record]) => {
              if (!isRecordMatchingTimeWindow(record, dateStr, classCfg, filter)) {
                return;
              }

              const st = record.status;
              const isProxyRecord =
                st === 'proxy_pending' ||
                record.checkinSource === 'monitor_proxy' ||
                Boolean(record.proxyPhoto);
              const isPaidPaperRecord =
                record.excuseDebtType === 'has_paper' ||
                (Boolean(record.excusePhoto) &&
                  (st === 'excused_approved' || st === 'excused_pending'));

              let shouldInclude = false;

              if (statusFilter === 'late_only') {
                shouldInclude = st === 'late';
              } else if (statusFilter === 'excused_only') {
                shouldInclude = st === 'excused_approved' || st === 'excused_pending';
              } else if (statusFilter === 'unexcused_only') {
                shouldInclude = st === 'absent' || st === 'excused_rejected';
              } else if (statusFilter === 'owing_paper') {
                shouldInclude = record.excuseDebtType === 'owing_paper';
              } else if (statusFilter === 'paid_paper') {
                shouldInclude = isPaidPaperRecord;
              } else if (statusFilter === 'proxy_checkin') {
                shouldInclude = isProxyRecord;
              } else if (statusFilter === 'all_absent') {
                shouldInclude =
                  st === 'absent' ||
                  st === 'excused_approved' ||
                  st === 'excused_pending' ||
                  st === 'excused_rejected';
              } else {
                // 'all': Include all absences, excuses (owing/paid paper), late records, and proxy check-in records (with photo & EXIF)
                shouldInclude =
                  (st !== 'present' && st !== 'none') ||
                  isProxyRecord ||
                  Boolean(record.excuseDebtType) ||
                  Boolean(record.excusePhoto);
              }

              if (shouldInclude) {
                result.push({
                  lop,
                  shift: sessionShift,
                  date: dateStr,
                  studentId: studentId,
                  name: studentNameMap[studentId] || record.name || 'Unknown',
                  status: record.status,
                  checkinSource: record.checkinSource,
                  distance: record.distance,
                  flagged: record.flagged,
                  flagReason: record.flagReason,
                  excuseReason: record.excuseReason,
                  excusePhoto: record.excusePhoto,
                  excusePhotoCaptureTime: record.excusePhotoCaptureTime,
                  excuseDebtType: record.excuseDebtType,
                  debtSupplementDeadline: record.debtSupplementDeadline,
                  isLateExcuse: record.isLateExcuse,
                  isLockedAbsent: record.isLockedAbsent,
                  lockedPenaltyReason: record.lockedPenaltyReason,
                  proxyPhoto: record.proxyPhoto,
                  proxyPhotoCaptureTime: record.proxyPhotoCaptureTime,
                  proxyPhotoMetadata: record.proxyPhotoMetadata,
                  proxyLat: record.proxyLat,
                  proxyLng: record.proxyLng,
                  proxyAccuracy: record.proxyAccuracy,
                  checkinLat: record.checkinLat,
                  checkinLng: record.checkinLng,
                  checkinAccuracy: record.checkinAccuracy,
                  checkinTime: record.checkinTime,
                  excuseSubmittedAt: record.excuseSubmittedAt,
                  excuseDecidedAt: record.excuseDecidedAt,
                  lastUpdatedByTeacherAt: record.lastUpdatedByTeacherAt,
                  lastUpdatedAction: record.lastUpdatedAction,
                  note: record.note,
                });
              }
            });
          }
        }
      }
    }
  } catch (e) {
    console.error('Error computing detailed absence records', e);
  }

  // Sort deterministically: date desc -> class -> studentId -> name
  return result.sort((a, b) => {
    const dateCmp = b.date.localeCompare(a.date);
    if (dateCmp !== 0) return dateCmp;
    const lopCmp = compareViNumeric(a.lop || '', b.lop || '');
    if (lopCmp !== 0) return lopCmp;
    const idCmp = compareViNumeric(a.studentId, b.studentId);
    if (idCmp !== 0) return idCmp;
    return compareViNumeric(a.name, b.name);
  });
}

export function getSchoolAttendanceReport(
  mode: ReportMode,
  targetValue: string,
  filter?: ReportFilterConfig
): SchoolAttendanceReport {
  const allClasses = getLopList();
  const shiftFilter: ReportShiftFilter = filter?.shiftFilter || 'all';

  const classList = allClasses.filter((lop) => {
    const cfg = getClassConfig(lop);
    const classShift = cfg?.shift === 'afternoon' ? 'afternoon' : 'morning';
    if (shiftFilter === 'morning') return classShift === 'morning';
    if (shiftFilter === 'afternoon') return classShift === 'afternoon';
    return true;
  });

  const classes: ClassSummaryReport[] = [];
  let totalStudents = 0;
  let totalPresent = 0;
  let totalLate = 0;
  let totalExcused = 0;
  let totalAbsent = 0;
  let totalOwingPaper = 0;
  let totalPaidPaper = 0;
  let totalProxyCheckin = 0;
  let totalSessionsSum = 0;

  classList.forEach((lop) => {
    const cfg = getClassConfig(lop);
    const classShift: 'morning' | 'afternoon' = cfg?.shift === 'afternoon' ? 'afternoon' : 'morning';
    const classReport = getAttendanceReport(lop, mode, targetValue, filter);
    const roster = getRoster(lop);
    const numStudents = roster.length;
    totalStudents += numStudents;

    let classPresent = 0;
    let classExcused = 0;
    let classAbsent = 0;

    classReport.students.forEach((s) => {
      classPresent += s.presentCount;
      classExcused += s.excusedCount;
      classAbsent += s.absentCount;
    });

    const totalPossibleSlots = numStudents * classReport.totalDaysRecorded;
    const rate = totalPossibleSlots > 0 ? Math.round((classPresent / totalPossibleSlots) * 100) : 0;

    totalPresent += classPresent;
    totalLate += classReport.lateCount || 0;
    totalExcused += classExcused;
    totalAbsent += classAbsent;
    totalOwingPaper += classReport.owingPaperCount || 0;
    totalPaidPaper += classReport.paidPaperCount || 0;
    totalProxyCheckin += classReport.proxyCheckinCount || 0;
    totalSessionsSum += classReport.totalDaysRecorded;

    classes.push({
      lop,
      shift: classShift,
      totalStudents: numStudents,
      totalDaysRecorded: classReport.totalDaysRecorded,
      finalizedDaysCount: classReport.finalizedDaysCount || 0,
      presentCount: classPresent,
      lateCount: classReport.lateCount || 0,
      excusedCount: classExcused,
      absentCount: classAbsent,
      owingPaperCount: classReport.owingPaperCount || 0,
      paidPaperCount: classReport.paidPaperCount || 0,
      proxyCheckinCount: classReport.proxyCheckinCount || 0,
      rate,
      monthlySignoff: getPeriodReportConfirmation(lop, mode, targetValue),
    });
  });

  const totalPossibleAllSchool = classes.reduce(
    (acc, c) => acc + c.totalStudents * c.totalDaysRecorded,
    0
  );
  const schoolRate =
    totalPossibleAllSchool > 0 ? Math.round((totalPresent / totalPossibleAllSchool) * 100) : 0;

  return {
    mode,
    targetValue,
    totalClasses: classList.length,
    totalStudents,
    totalSessionsRecorded: totalSessionsSum,
    totalPresent,
    totalLate,
    totalExcused,
    totalAbsent,
    totalOwingPaper,
    totalPaidPaper,
    totalProxyCheckin,
    schoolRate,
    classes,
  };
}

export function getAllDetailedAbsenceRecords(
  mode: ReportMode,
  targetValue: string,
  filter?: ReportFilterConfig
): DetailedAbsenceRecord[] {
  const allClasses = getLopList();
  const shiftFilter: ReportShiftFilter = filter?.shiftFilter || 'all';
  const classList = allClasses.filter((lop) => {
    const cfg = getClassConfig(lop);
    const classShift = cfg?.shift === 'afternoon' ? 'afternoon' : 'morning';
    if (shiftFilter === 'morning') return classShift === 'morning';
    if (shiftFilter === 'afternoon') return classShift === 'afternoon';
    return true;
  });

  let allAbsences: DetailedAbsenceRecord[] = [];
  classList.forEach((lop) => {
    const recs = getDetailedAbsenceRecords(lop, mode, targetValue, filter);
    allAbsences = allAbsences.concat(recs);
  });
  return allAbsences.sort((a, b) => {
    const dateCmp = b.date.localeCompare(a.date);
    if (dateCmp !== 0) return dateCmp;
    const lopCmp = compareViNumeric(a.lop || '', b.lop || '');
    if (lopCmp !== 0) return lopCmp;
    const idCmp = compareViNumeric(a.studentId, b.studentId);
    if (idCmp !== 0) return idCmp;
    return compareViNumeric(a.name, b.name);
  });
}

/**
 * Detect GPS spoofing / mock location (Phần mềm giả lập GPS / Fake GPS)
 * Checks for unnatural accuracy values (e.g. exactly 0, 1, or < 2m), missing altitude anomalies, etc.
 */
export function detectMockLocation(pos: GeolocationPosition): { isMock: boolean; reason?: string } {
  const coords = pos.coords;
  const accuracy = coords.accuracy;

  // Fake GPS apps often report accuracy = 0, 1, or extremely low/flat values without realistic environmental noise
  if (accuracy === 0 || accuracy === 1 || (accuracy !== undefined && accuracy < 2)) {
    return {
      isMock: true,
      reason: `Độ chính xác GPS bất thường (${accuracy}m). Có dấu hiệu sử dụng phần mềm giả lập vị trí (Fake GPS).`,
    };
  }

  // Some mock location apps return 0 for altitude while claiming high accuracy or missing altitudeAccuracy
  if (coords.altitude === 0 && coords.altitudeAccuracy === 0 && accuracy < 5) {
    return {
      isMock: true,
      reason: `Thông số độ cao và độ chính xác giả lập (Altitude = 0). Phát hiện phần mềm vị trí ảo.`,
    };
  }

  return { isMock: false };
}
export interface ConvergedGpsFix {
  lat: number;
  lng: number;
  accuracy: number;
  rawPos: GeolocationPosition;
  samplesCollected: number;
  converged: boolean;
}

export interface AcquireGpsOptions {
  targetAccuracyMeters?: number;
  maxSamples?: number;
  maxWaitMs?: number;
  targetCenter?: { lat: number; lng: number; radius: number } | null;
  onSample?: (info: {
    sampleIndex: number;
    bestAccuracy: number;
    currentAccuracy: number;
    lat: number;
    lng: number;
  }) => void;
}

/**
 * Evaluate whether a measured GPS position is within the classroom geofence,
 * compensating for indoor/wall/bad-weather signal attenuation (up to +55m tolerance based on accuracy).
 */
export function evaluateIndoorFriendlyGeofence(params: {
  lat: number;
  lng: number;
  accuracy: number;
  classLat: number;
  classLng: number;
  classRadius: number;
}): {
  withinRadius: boolean;
  rawDistance: number;
  effectiveDistance: number;
  indoorBufferApplied: number;
  usedIndoorCompensation: boolean;
} {
  const rawDistance = haversine(params.lat, params.lng, params.classLat, params.classLng);
  const acc = Number.isFinite(params.accuracy) && params.accuracy > 0 ? params.accuracy : 0;
  // When indoors or blocked by walls/weather, GPS accuracy circle expands (e.g. 25m–120m).
  // Discount up to 65% of reported uncertainty (capped at 55m, or 75% of classRadius) so a student
  // physically inside the classroom whose uncertainty circle overlaps the classroom still passes.
  const maxBuffer = Math.min(55, Math.max(25, Math.round(params.classRadius * 0.65)));
  const indoorBufferApplied = acc > 12 ? Math.min(maxBuffer, Math.round(acc * 0.65)) : 0;
  const effectiveDistance = Math.max(0, rawDistance - indoorBufferApplied);
  const withinDirect = rawDistance <= params.classRadius;
  const withinCompensated = effectiveDistance <= params.classRadius;

  return {
    withinRadius: withinDirect || withinCompensated,
    rawDistance,
    effectiveDistance,
    indoorBufferApplied: withinDirect ? 0 : indoorBufferApplied,
    usedIndoorCompensation: !withinDirect && withinCompensated,
  };
}

/**
 * Multi-sample GPS acquisition using watchPosition with inverse-variance weighting.
 * Collects multiple GPS fixes over a short window (up to maxWaitMs) to filter out initial indoor/wall reflection jumps,
 * and falls back cleanly to standard positioning if high-accuracy satellite lock times out.
 */
export function acquireConvergedGpsPosition(
  options: AcquireGpsOptions = {}
): Promise<ConvergedGpsFix> {
  const targetAccuracy = options.targetAccuracyMeters ?? 18;
  const maxSamples = options.maxSamples ?? 5;
  const maxWaitMs = options.maxWaitMs ?? 6500;

  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Trình duyệt không hỗ trợ định vị GPS.'));
      return;
    }

    const samples: GeolocationPosition[] = [];
    let bestPos: GeolocationPosition | null = null;
    let settled = false;
    let watchId: number | null = null;
    let timerId: number | null = null;

    const cleanup = () => {
      if (watchId !== null) {
        try {
          navigator.geolocation.clearWatch(watchId);
        } catch {
          // ignore
        }
        watchId = null;
      }
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const finalizeWithSamples = () => {
      if (settled) return;
      if (!bestPos || samples.length === 0) return;
      settled = true;
      cleanup();

      // Filter out extreme accuracy outliers (> 2.5x best accuracy) when computing weighted center
      const bestAcc = Math.max(3, bestPos.coords.accuracy || 50);
      const validSamples = samples.filter(
        (s) => (s.coords.accuracy || 100) <= Math.max(bestAcc * 2.4, 65)
      );
      const pool = validSamples.length > 0 ? validSamples : [bestPos];

      let weightSum = 0;
      let weightedLat = 0;
      let weightedLng = 0;

      for (const s of pool) {
        const acc = Math.max(3, s.coords.accuracy || 50);
        const w = 1 / (acc * acc);
        weightSum += w;
        weightedLat += s.coords.latitude * w;
        weightedLng += s.coords.longitude * w;
      }

      const finalLat = weightSum > 0 ? weightedLat / weightSum : bestPos.coords.latitude;
      const finalLng = weightSum > 0 ? weightedLng / weightSum : bestPos.coords.longitude;

      resolve({
        lat: finalLat,
        lng: finalLng,
        accuracy: Math.round(bestPos.coords.accuracy || 0),
        rawPos: bestPos,
        samplesCollected: samples.length,
        converged: (bestPos.coords.accuracy || 999) <= targetAccuracy || samples.length >= 2,
      });
    };

    const handlePosition = (pos: GeolocationPosition) => {
      if (settled) return;
      samples.push(pos);
      if (!bestPos || (pos.coords.accuracy || 9999) < (bestPos.coords.accuracy || 9999)) {
        bestPos = pos;
      }

      options.onSample?.({
        sampleIndex: samples.length,
        bestAccuracy: Math.round(bestPos.coords.accuracy || 0),
        currentAccuracy: Math.round(pos.coords.accuracy || 0),
        lat: bestPos.coords.latitude,
        lng: bestPos.coords.longitude,
      });

      const currentAcc = pos.coords.accuracy || 9999;

      // If checking in against a known classroom center, stop as soon as a sample is cleanly inside the geofence with decent accuracy
      if (options.targetCenter && options.targetCenter.lat !== 0) {
        const check = evaluateIndoorFriendlyGeofence({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: currentAcc,
          classLat: options.targetCenter.lat,
          classLng: options.targetCenter.lng,
          classRadius: options.targetCenter.radius,
        });
        if (check.withinRadius && (currentAcc <= 45 || samples.length >= 2)) {
          bestPos = pos;
          finalizeWithSamples();
          return;
        }
      }

      if (currentAcc <= targetAccuracy || samples.length >= maxSamples) {
        finalizeWithSamples();
      }
    };

    const handleError = (err: GeolocationPositionError) => {
      if (settled) return;
      // If we already collected at least 1 sample before a timeout/intermittent error, use it
      if (bestPos && samples.length > 0) {
        finalizeWithSamples();
        return;
      }
      // Fallback: if high-accuracy satellite lock timed out indoors, try Wi-Fi/Cell positioning (enableHighAccuracy: false)
      cleanup();
      navigator.geolocation.getCurrentPosition(
        (fallbackPos) => {
          if (settled) return;
          samples.push(fallbackPos);
          bestPos = fallbackPos;
          finalizeWithSamples();
        },
        (fallbackErr) => {
          if (settled) return;
          settled = true;
          reject(fallbackErr || err);
        },
        {
          enableHighAccuracy: false,
          timeout: 7000,
          maximumAge: 15000,
        }
      );
    };

    try {
      watchId = navigator.geolocation.watchPosition(handlePosition, handleError, {
        enableHighAccuracy: true,
        timeout: maxWaitMs,
        maximumAge: 0,
      });
    } catch (e) {
      reject(e);
      return;
    }

    timerId = window.setTimeout(() => {
      if (settled) return;
      if (bestPos && samples.length > 0) {
        finalizeWithSamples();
      } else {
        handleError({
          code: 3,
          message: 'Quá thời gian chờ tín hiệu GPS vệ tinh, đang chuyển sang định vị sóng Wi-Fi/Trạm phát...',
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
        } as GeolocationPositionError);
      }
    }, maxWaitMs);
  });
}

export interface ExtraSessionClusterAnalysis {
  hasCluster: boolean;
  centerLat: number;
  centerLng: number;
  clusterRadius: number;
  totalWithGps: number;
  inlierCount: number;
  outlierIds: string[];
  distancesByStudentId: Record<string, number>;
  reasonsByStudentId: Record<string, string>;
}

export function getEffectiveExtraClusterRadius(classRadius?: number): number {
  if (typeof classRadius === 'number' && Number.isFinite(classRadius) && classRadius > 0) {
    return Math.max(100, Math.round(classRadius));
  }
  return 100;
}

/**
 * Tự động xác định cụm vị trí trung tâm của cả lớp trong buổi điểm danh Trái buổi / Học thêm
 * (không cần GVCN/BCS khai báo địa điểm trước).
 * - Khi có từ 3 học sinh trở lên điểm danh kèm GPS, tìm cụm đông nhất (>= 50% số HS, tối thiểu 2 HS)
 *   làm tọa độ trung tâm thực tế của lớp.
 * - Học sinh đứng lệch khỏi tâm cụm vượt ngưỡng bán kính (đã bù sai số sóng GPS trong nhà)
 *   sẽ được gắn cờ cảnh báo nghi điểm danh từ xa.
 */
export function analyzeExtraSessionCluster(
  records: Record<string, AttendanceRecord> | null | undefined,
  classRadius?: number
): ExtraSessionClusterAnalysis {
  const clusterRadius = getEffectiveExtraClusterRadius(classRadius);
  const emptyResult: ExtraSessionClusterAnalysis = {
    hasCluster: false,
    centerLat: 0,
    centerLng: 0,
    clusterRadius,
    totalWithGps: 0,
    inlierCount: 0,
    outlierIds: [],
    distancesByStudentId: {},
    reasonsByStudentId: {},
  };

  if (!records) return emptyResult;

  interface GpsPoint {
    studentId: string;
    lat: number;
    lng: number;
    accuracy: number;
  }

  const points: GpsPoint[] = [];
  Object.keys(records).forEach((studentId) => {
    const rec = records[studentId];
    if (!rec) return;
    if (rec.isLockedAbsent) return;
    if (rec.status !== 'present' && rec.status !== 'late') return;
    if (rec.checkinSource === 'manual') return;
    const lat = typeof rec.checkinLat === 'number' && Number.isFinite(rec.checkinLat) ? rec.checkinLat : rec.proxyLat;
    const lng = typeof rec.checkinLng === 'number' && Number.isFinite(rec.checkinLng) ? rec.checkinLng : rec.proxyLng;
    if (typeof lat !== 'number' || typeof lng !== 'number' || (lat === 0 && lng === 0)) return;
    const rawAcc =
      typeof rec.checkinAccuracy === 'number' && Number.isFinite(rec.checkinAccuracy)
        ? rec.checkinAccuracy
        : typeof rec.proxyAccuracy === 'number' && Number.isFinite(rec.proxyAccuracy)
        ? rec.proxyAccuracy
        : 25;
    points.push({
      studentId,
      lat,
      lng,
      accuracy: Math.max(5, Math.round(rawAcc)),
    });
  });

  if (points.length < 3) {
    return {
      ...emptyResult,
      totalWithGps: points.length,
    };
  }

  // Tìm điểm hạt nhân có số bạn lân cận trong ngưỡng bán kính đông nhất (tránh bị lệch tâm bởi outlier xa)
  let bestNeighbors: GpsPoint[] = [];
  let bestDistSum = Infinity;
  let bestAnchorAcc = Infinity;

  for (let i = 0; i < points.length; i++) {
    const anchor = points[i];
    const neighbors: GpsPoint[] = [];
    let distSum = 0;
    for (let j = 0; j < points.length; j++) {
      const peer = points[j];
      const d = haversine(anchor.lat, anchor.lng, peer.lat, peer.lng);
      const tol = Math.min(80, Math.round(Math.max(anchor.accuracy, peer.accuracy) * 0.75));
      if (d <= clusterRadius + tol) {
        neighbors.push(peer);
        distSum += d;
      }
    }
    const isBetter =
      neighbors.length > bestNeighbors.length ||
      (neighbors.length === bestNeighbors.length && distSum < bestDistSum) ||
      (neighbors.length === bestNeighbors.length && distSum === bestDistSum && anchor.accuracy < bestAnchorAcc);

    if (isBetter) {
      bestNeighbors = neighbors;
      bestDistSum = distSum;
      bestAnchorAcc = anchor.accuracy;
    }
  }

  const minDominantSize = Math.max(2, Math.ceil(points.length * 0.5));
  if (bestNeighbors.length < minDominantSize) {
    return {
      ...emptyResult,
      totalWithGps: points.length,
    };
  }

  // Tính tọa độ tâm cụm từ nhóm đông nhất (ưu tiên trọng số theo độ chính xác GPS)
  let weightSum = 0;
  let weightedLat = 0;
  let weightedLng = 0;
  bestNeighbors.forEach((p) => {
    const w = 1 / Math.max(10, p.accuracy);
    weightSum += w;
    weightedLat += p.lat * w;
    weightedLng += p.lng * w;
  });

  const centerLat = weightSum > 0 ? weightedLat / weightSum : bestNeighbors[0].lat;
  const centerLng = weightSum > 0 ? weightedLng / weightSum : bestNeighbors[0].lng;

  const distancesByStudentId: Record<string, number> = {};
  const reasonsByStudentId: Record<string, string> = {};
  const outlierIds: string[] = [];
  let inlierCount = 0;

  points.forEach((p) => {
    const evalRes = evaluateIndoorFriendlyGeofence({
      lat: p.lat,
      lng: p.lng,
      accuracy: p.accuracy,
      classLat: centerLat,
      classLng: centerLng,
      classRadius: clusterRadius,
    });
    const distMeters = Math.round(evalRes.rawDistance);
    distancesByStudentId[p.studentId] = distMeters;

    if (evalRes.withinRadius) {
      inlierCount += 1;
    } else {
      outlierIds.push(p.studentId);
      reasonsByStudentId[p.studentId] =
        `Đứng cách cụm lớp học trái buổi ~${distMeters}m (ngưỡng ${clusterRadius}m, sai số GPS ±${p.accuracy}m) — nghi điểm danh từ xa`;
    }
  });

  return {
    hasCluster: true,
    centerLat,
    centerLng,
    clusterRadius,
    totalWithGps: points.length,
    inlierCount,
    outlierIds,
    distancesByStudentId,
    reasonsByStudentId,
  };
}

