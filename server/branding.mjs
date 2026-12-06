import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jimp } from 'jimp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

export const VALID_ROLES = new Set(['student', 'teacher', 'admin', 'union']);
const META_CACHE_TTL_MS = 30_000;
const EMPTY_LOGO_CACHE_TTL_MS = 2_000;
const schoolMetaCache = new Map();
const renderedIconCache = new Map();

function loadFirebaseConfig() {
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(PROJECT_ROOT, 'firebase-applet-config.json'),
  ];
  for (const cfgPath of candidates) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const raw = fs.readFileSync(cfgPath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed?.projectId && parsed?.apiKey) return parsed;
    } catch (err) {
      console.error('[branding] Failed to read firebase-applet-config.json:', err);
    }
  }
  return null;
}

const firebaseConfig = loadFirebaseConfig();

export function toSchoolSlug(input) {
  return String(input || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

export function escapeHtmlAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function quickHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function buildShortSchoolName(schoolName) {
  const clean = (schoolName || '').trim();
  if (!clean || clean === 'DEFAULT') return 'Điểm Danh';
  const stripped = clean.replace(/^trường\s+/i, '').trim() || clean;
  const withPrefix = /^điểm\s+danh\b/i.test(stripped) ? stripped : `Điểm danh ${stripped}`;
  if (withPrefix.length <= 36) return withPrefix;
  const words = withPrefix.split(/\s+/);
  let acc = '';
  for (const w of words) {
    const next = acc ? `${acc} ${w}` : w;
    if (next.length > 36) break;
    acc = next;
  }
  return acc || withPrefix.slice(0, 36).trim();
}

export function getRoleShortLabel(role) {
  switch (role) {
    case 'teacher':
      return 'GVCN';
    case 'student':
      return 'Học sinh';
    case 'admin':
      return 'Quản trị';
    case 'union':
      return 'Đoàn trường';
    default:
      return '';
  }
}

export function extractSchoolParamsFromUrl(urlStr) {
  try {
    const parsed = new URL(urlStr || '/', 'http://localhost');
    let schoolId = '';
    const pathMatch = parsed.pathname.match(/^\/s\/([^/]+)/i);
    if (pathMatch && pathMatch[1]) {
      schoolId = toSchoolSlug(decodeURIComponent(pathMatch[1]));
    }
    if (!schoolId) {
      const qSchoolPath = parsed.searchParams.get('schoolPath');
      if (qSchoolPath) {
        const firstSeg = qSchoolPath.split('/').filter(Boolean)[0] || '';
        if (firstSeg) schoolId = toSchoolSlug(firstSeg);
      }
    }
    if (!schoolId) {
      const qSchool = parsed.searchParams.get('school');
      if (qSchool) {
        schoolId = toSchoolSlug(qSchool);
      }
    }
    const rawRole = (parsed.searchParams.get('role') || '').trim().toLowerCase();
    const role = VALID_ROLES.has(rawRole) ? rawRole : '';
    const lop = (parsed.searchParams.get('lop') || '').trim().slice(0, 40);
    return {
      schoolId: schoolId || 'default',
      role,
      lop,
    };
  } catch {
    return { schoolId: 'default', role: '', lop: '' };
  }
}

export function invalidateSchoolMetaCache(rawSchoolId) {
  const schoolId = toSchoolSlug(rawSchoolId);
  if (!schoolId) return;
  schoolMetaCache.delete(schoolId);
  for (const key of Array.from(renderedIconCache.keys())) {
    if (key.startsWith(`${schoolId}:`)) {
      renderedIconCache.delete(key);
    }
  }
}

export async function fetchSchoolBrandingMeta(rawSchoolId) {
  const schoolId = toSchoolSlug(rawSchoolId) || 'default';
  const fallbackName =
    schoolId === 'truong_thpt_phan_dang_luu' || schoolId === 'thpt_phan_dang_luu'
      ? 'Trường THPT Phan Đăng Lưu'
      : schoolId !== 'default'
      ? schoolId.replace(/_/g, ' ').toUpperCase()
      : 'DEFAULT';

  if (schoolId === 'default' || !firebaseConfig) {
    return {
      schoolId,
      displayName: fallbackName,
      logoDataUrl: '',
      logoHash: '',
      version: 'default',
      fetchedAt: Date.now(),
    };
  }

  const cached = schoolMetaCache.get(schoolId);
  if (cached) {
    const ttl = cached.logoDataUrl ? META_CACHE_TTL_MS : EMPTY_LOGO_CACHE_TTL_MS;
    if (Date.now() - cached.fetchedAt < ttl) {
      return cached;
    }
  }

  try {
    const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
    const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(dbId)}/documents/${encodeURIComponent(
      `school_${schoolId}_security`
    )}/settings?key=${encodeURIComponent(firebaseConfig.apiKey)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch(endpoint, { signal: controller.signal });
    clearTimeout(timer);

    if (resp.ok) {
      const json = await resp.json();
      const displayName =
        (json?.fields?.schoolDisplayName?.stringValue || '').trim() || fallbackName;
      const logoDataUrl = (json?.fields?.schoolLogo?.stringValue || '').trim();
      const logoHash = logoDataUrl ? quickHash(logoDataUrl) : '';
      const version = crypto
        .createHash('sha1')
        .update(`${schoolId}|${displayName}|${logoDataUrl.length}|${logoHash}`)
        .digest('hex')
        .slice(0, 10);

      const meta = {
        schoolId,
        displayName,
        logoDataUrl,
        logoHash,
        version,
        fetchedAt: Date.now(),
      };
      schoolMetaCache.set(schoolId, meta);
      return meta;
    } else if (resp.status !== 404) {
      console.warn(`[branding] Firestore lookup returned HTTP ${resp.status} for ${schoolId}`);
    }
  } catch (err) {
    console.warn(`[branding] Firestore lookup failed for ${schoolId}:`, err);
  }

  if (cached) {
    return cached;
  }

  return {
    schoolId,
    displayName: fallbackName,
    logoDataUrl: '',
    logoHash: '',
    version: 'fallback',
    fetchedAt: Date.now(),
  };
}

export function getDefaultIconPath(variant, preferDist = true) {
  let fileName = 'pwa-512x512.png';
  if (variant === '180') fileName = 'apple-touch-icon.png';
  else if (variant === '192') fileName = 'pwa-192x192.png';
  else if (variant === 'maskable-512') fileName = 'pwa-maskable-512x512.png';

  const roots = preferDist
    ? [
        path.resolve(process.cwd(), 'dist'),
        path.resolve(PROJECT_ROOT, 'dist'),
        path.resolve(process.cwd(), 'public'),
        path.resolve(PROJECT_ROOT, 'public'),
      ]
    : [
        path.resolve(process.cwd(), 'public'),
        path.resolve(PROJECT_ROOT, 'public'),
        path.resolve(process.cwd(), 'dist'),
        path.resolve(PROJECT_ROOT, 'dist'),
      ];

  for (const root of roots) {
    const candidate = path.join(root, fileName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.join(roots[0], fileName);
}

export async function renderSchoolPngIcon(schoolId, variant) {
  const meta = await fetchSchoolBrandingMeta(schoolId);
  if (!meta.logoDataUrl || !meta.logoDataUrl.startsWith('data:image/')) {
    return null;
  }

  const cacheKey = `${schoolId}:${variant}:${meta.version}`;
  const cachedBuf = renderedIconCache.get(cacheKey);
  if (cachedBuf) {
    return cachedBuf;
  }

  const commaIdx = meta.logoDataUrl.indexOf(',');
  if (commaIdx === -1) return null;

  try {
    const rawBuf = Buffer.from(meta.logoDataUrl.slice(commaIdx + 1), 'base64');
    const logo = await Jimp.fromBuffer(rawBuf);

    const size = variant === '180' ? 180 : variant === '192' ? 192 : 512;
    const needsOpaqueBg = variant === '180' || variant === 'maskable-512';
    const paddingRatio = variant === 'maskable-512' ? 0.16 : needsOpaqueBg ? 0.07 : 0.02;
    const maxDraw = Math.max(16, Math.round(size * (1 - paddingRatio * 2)));

    logo.contain({ w: maxDraw, h: maxDraw });

    const bg = new Jimp({
      width: size,
      height: size,
      color: needsOpaqueBg ? 0xffffffff : 0x00000000,
    });
    const offsetX = Math.round((size - logo.width) / 2);
    const offsetY = Math.round((size - logo.height) / 2);
    bg.composite(logo, offsetX, offsetY);

    const pngBuf = await bg.getBuffer('image/png');

    if (renderedIconCache.size > 120) {
      const oldestKey = renderedIconCache.keys().next().value;
      if (oldestKey) renderedIconCache.delete(oldestKey);
    }
    renderedIconCache.set(cacheKey, pngBuf);
    return pngBuf;
  } catch (err) {
    console.error(`[branding] Failed to render PNG icon for ${schoolId}/${variant}:`, err);
    return null;
  }
}

export function buildSchoolManifestJson(meta, role, lop) {
  const hasSchool = Boolean(meta.schoolId && meta.schoolId !== 'default');
  const hasCustomLogo = Boolean(meta.logoDataUrl && meta.logoDataUrl.startsWith('data:image/'));
  const roleLabel = getRoleShortLabel(role);
  const contextSuffix = roleLabel
    ? lop
      ? ` (${roleLabel} ${lop})`
      : ` (${roleLabel})`
    : lop
    ? ` (Lớp ${lop})`
    : '';
  const fullTitle =
    hasSchool && meta.displayName && meta.displayName !== 'DEFAULT'
      ? `Điểm Danh GPS — ${meta.displayName}${contextSuffix}`
      : `Điểm Danh GPS — Quản Lý Chuyên Cần${contextSuffix}`;
  const shortName = buildShortSchoolName(meta.displayName);

  const launchParams = new URLSearchParams();
  if (role && VALID_ROLES.has(role)) {
    launchParams.set('role', role);
  }
  if (lop) {
    launchParams.set('lop', lop);
  }
  const launchQs = launchParams.toString();

  const startUrl = hasSchool
    ? `/s/${encodeURIComponent(meta.schoolId)}${launchQs ? `?${launchQs}` : ''}`
    : `/${launchQs ? `?${launchQs}` : ''}`;

  const versionQs = meta.version && meta.version !== 'fallback' ? `?v=${encodeURIComponent(meta.version)}` : '';
  const icon192 =
    hasSchool && hasCustomLogo
      ? `/api/school-icon/${encodeURIComponent(meta.schoolId)}/192.png${versionQs}`
      : '/pwa-192x192.png';
  const icon512 =
    hasSchool && hasCustomLogo
      ? `/api/school-icon/${encodeURIComponent(meta.schoolId)}/512.png${versionQs}`
      : '/pwa-512x512.png';
  const maskable512 =
    hasSchool && hasCustomLogo
      ? `/api/school-icon/${encodeURIComponent(meta.schoolId)}/maskable-512.png${versionQs}`
      : '/pwa-maskable-512x512.png';

  return {
    id: startUrl,
    name: fullTitle,
    short_name: shortName,
    description:
      hasSchool && meta.displayName !== 'DEFAULT'
        ? `Hệ thống điểm danh GPS của ${meta.displayName}${contextSuffix}`
        : 'Ứng dụng điểm danh lớp học hàng ngày theo định vị GPS, quản lý danh sách học sinh và duyệt đơn xin phép.',
    start_url: startUrl,
    scope: '/',
    display: 'standalone',
    theme_color: '#1F3B32',
    background_color: '#EEF1E7',
    icons: [
      {
        src: icon192,
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: icon512,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: maskable512,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}

export function injectSchoolMetaIntoHtml(html, meta, role, lop) {
  const hasSchool = Boolean(meta.schoolId && meta.schoolId !== 'default');
  if (!hasSchool) return html;

  const hasCustomLogo = Boolean(meta.logoDataUrl && meta.logoDataUrl.startsWith('data:image/'));
  const roleLabel = getRoleShortLabel(role);
  const contextSuffix = roleLabel
    ? lop
      ? ` (${roleLabel} ${lop})`
      : ` (${roleLabel})`
    : lop
    ? ` (Lớp ${lop})`
    : '';
  const fullTitle =
    meta.displayName && meta.displayName !== 'DEFAULT'
      ? `Điểm Danh GPS — ${meta.displayName}${contextSuffix}`
      : 'Điểm Danh GPS';
  const shortName = buildShortSchoolName(meta.displayName);
  const desc = `Hệ thống điểm danh GPS độc lập của ${meta.displayName}${contextSuffix}`;

  const manifestParams = new URLSearchParams();
  manifestParams.set('school', meta.schoolId);
  if (role && VALID_ROLES.has(role)) manifestParams.set('role', role);
  if (lop) manifestParams.set('lop', lop);
  if (meta.version) manifestParams.set('v', meta.version);

  const manifestHref = `/school-manifest.webmanifest?${manifestParams.toString()}`;
  const vQs = meta.version && meta.version !== 'fallback' ? `?v=${encodeURIComponent(meta.version)}` : '';
  const appleIconHref = hasCustomLogo
    ? `/api/school-icon/${encodeURIComponent(meta.schoolId)}/180.png${vQs}`
    : '/apple-touch-icon.png';
  const favIconHref = hasCustomLogo
    ? `/api/school-icon/${encodeURIComponent(meta.schoolId)}/192.png${vQs}`
    : '/pwa-192x192.png';
  const ogImageHref = hasCustomLogo
    ? `/api/school-icon/${encodeURIComponent(meta.schoolId)}/512.png${vQs}`
    : '/pwa-512x512.png';

  const initialBrandingPayload = {
    schoolId: meta.schoolId,
    displayName: meta.displayName,
    hasCustomLogo,
    logoUrl: hasCustomLogo ? favIconHref : '',
    logoHash: meta.logoHash || '',
    version: meta.version,
  };

  let out = html;
  out = out.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttr(fullTitle)}</title>`);
  out = out.replace(
    /<meta\s+name="apple-mobile-web-app-title"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="apple-mobile-web-app-title" content="${escapeHtmlAttr(shortName)}" />`
  );
  out = out.replace(
    /<meta\s+name="application-name"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="application-name" content="${escapeHtmlAttr(shortName)}" />`
  );
  out = out.replace(
    /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:title" content="${escapeHtmlAttr(fullTitle)}" />`
  );
  out = out.replace(
    /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
    `<meta property="og:description" content="${escapeHtmlAttr(desc)}" />`
  );

  out = out.replace(/<link\s+rel="(?:shortcut\s+)?icon"[^>]*>/gi, '');
  out = out.replace(/<link\s+rel="apple-touch-icon(?:-precomposed)?"[^>]*>/gi, '');
  out = out.replace(/<link\s+rel="manifest"[^>]*>/gi, '');

  const injectedHeadSnippet = [
    `<link rel="icon" type="image/png" sizes="192x192" href="${escapeHtmlAttr(favIconHref)}" />`,
    `<link rel="apple-touch-icon" sizes="180x180" href="${escapeHtmlAttr(appleIconHref)}" />`,
    `<link rel="manifest" href="${escapeHtmlAttr(manifestHref)}" />`,
    `<meta property="og:image" content="${escapeHtmlAttr(ogImageHref)}" />`,
    `<script>window.__INITIAL_SCHOOL_ID__=${JSON.stringify(meta.schoolId)};window.__INITIAL_SCHOOL_BRANDING__=${JSON.stringify(initialBrandingPayload)};</script>`,
  ].join('\n    ');

  out = out.replace('</head>', `    ${injectedHeadSnippet}\n  </head>`);
  return out;
}
