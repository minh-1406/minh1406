import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jimp } from 'jimp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

export const VALID_ROLES = new Set(['student', 'teacher', 'admin', 'union']);
const META_CACHE_TTL_MS = 15 * 60_000;
const EMPTY_LOGO_CACHE_TTL_MS = 5_000;
const schoolMetaCache = new Map();
const renderedIconCache = new Map();

const BUNDLED_SCHOOL_LOGOS = {
  truong_thpt_phan_dang_luu: 'pdl-logo.png',
  thpt_phan_dang_luu: 'pdl-logo.png',
};

function resolvePublicOrDistAsset(fileName) {
  if (!fileName) return '';
  const cleanName = String(fileName).replace(/^\/+/, '');
  const roots = [
    path.resolve(process.cwd(), 'dist'),
    path.resolve(PROJECT_ROOT, 'dist'),
    path.resolve(process.cwd(), 'public'),
    path.resolve(PROJECT_ROOT, 'public'),
  ];
  for (const root of roots) {
    const candidate = path.join(root, cleanName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return '';
}

export function getBundledSchoolLogoPath(schoolId) {
  const slug = toSchoolSlug(schoolId);
  const fileName = BUNDLED_SCHOOL_LOGOS[slug];
  if (!fileName) return '';
  return resolvePublicOrDistAsset(fileName);
}

function hasUsableSchoolLogo(meta) {
  return Boolean(
    (meta?.logoDataUrl && meta.logoDataUrl.startsWith('data:image/')) ||
      (meta?.logoFilePath && fs.existsSync(meta.logoFilePath))
  );
}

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
      const qSchool = parsed.searchParams.get('school') || parsed.searchParams.get('schoolId');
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

function buildBundledFallbackMeta(schoolId, displayName, bundledLogoPath) {
  let fileVersion = 'fallback';
  let logoHash = '';
  if (bundledLogoPath && fs.existsSync(bundledLogoPath)) {
    try {
      const stat = fs.statSync(bundledLogoPath);
      logoHash = quickHash(`bundled:${path.basename(bundledLogoPath)}:${stat.size}`);
      fileVersion = crypto
        .createHash('sha1')
        .update(`${schoolId}|${displayName}|bundled:${path.basename(bundledLogoPath)}|${stat.size}`)
        .digest('hex')
        .slice(0, 10);
    } catch {
      fileVersion = 'bundled';
    }
  }
  return {
    schoolId,
    displayName,
    logoDataUrl: '',
    logoFilePath: bundledLogoPath || '',
    logoHash,
    version: fileVersion,
    fetchedAt: Date.now(),
  };
}

export async function fetchSchoolBrandingMeta(rawSchoolId) {
  const schoolId = toSchoolSlug(rawSchoolId) || 'default';
  const fallbackName =
    schoolId === 'truong_thpt_phan_dang_luu' || schoolId === 'thpt_phan_dang_luu'
      ? 'Trường THPT Phan Đăng Lưu'
      : schoolId !== 'default'
      ? schoolId.replace(/_/g, ' ').toUpperCase()
      : 'DEFAULT';
  const bundledLogoPath = getBundledSchoolLogoPath(schoolId);

  if (schoolId === 'default' || !firebaseConfig) {
    return buildBundledFallbackMeta(schoolId, fallbackName, bundledLogoPath);
  }

  const cached = schoolMetaCache.get(schoolId);
  if (cached) {
    const ttl = hasUsableSchoolLogo(cached) ? META_CACHE_TTL_MS : EMPTY_LOGO_CACHE_TTL_MS;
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
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(endpoint, { signal: controller.signal });
    clearTimeout(timer);

    if (resp.ok) {
      const json = await resp.json();
      const displayName =
        (json?.fields?.schoolDisplayName?.stringValue || '').trim() || fallbackName;
      let rawLogo = (json?.fields?.schoolLogo?.stringValue || '').trim();
      const logoVersion = (json?.fields?.schoolLogoVersion?.stringValue || '').trim();

      if (!rawLogo && logoVersion !== 'empty') {
        try {
          const brandingEndpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
            firebaseConfig.projectId
          )}/databases/${encodeURIComponent(dbId)}/documents/${encodeURIComponent(
            `school_${schoolId}_security`
          )}/branding?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
          const bController = new AbortController();
          const bTimer = setTimeout(() => bController.abort(), 5000);
          const bResp = await fetch(brandingEndpoint, { signal: bController.signal });
          clearTimeout(bTimer);
          if (bResp.ok) {
            const bJson = await bResp.json();
            rawLogo = (bJson?.fields?.schoolLogo?.stringValue || '').trim();
          }
        } catch {
          // Fall back cleanly to bundled logo if branding doc is unreachable
        }
      }

      const logoDataUrl = rawLogo.startsWith('data:image/') ? rawLogo : '';
      let logoFilePath = '';
      if (!logoDataUrl) {
        if (rawLogo.startsWith('/')) {
          logoFilePath = resolvePublicOrDistAsset(rawLogo);
        }
        if (!logoFilePath && bundledLogoPath) {
          logoFilePath = bundledLogoPath;
        }
      }
      const logoHash = logoDataUrl
        ? quickHash(logoDataUrl)
        : logoFilePath
        ? quickHash(`bundled:${path.basename(logoFilePath)}`)
        : '';
      const version = crypto
        .createHash('sha1')
        .update(`${schoolId}|${displayName}|${logoDataUrl.length}|${logoHash}`)
        .digest('hex')
        .slice(0, 10);

      const meta = {
        schoolId,
        displayName,
        logoDataUrl,
        logoFilePath,
        logoHash,
        version,
        fetchedAt: Date.now(),
      };
      schoolMetaCache.set(schoolId, meta);
      // Pre-warm primary icon variants in RAM so browser & iOS/Android requests return in <2ms
      if (hasUsableSchoolLogo(meta)) {
        void renderSchoolPngIcon(schoolId, '192').catch(() => {});
        void renderSchoolPngIcon(schoolId, '180').catch(() => {});
      }
      return meta;
    } else if (resp.status !== 404) {
      console.warn(`[branding] Firestore lookup returned HTTP ${resp.status} for ${schoolId}`);
    }
  } catch (err) {
    console.warn(`[branding] Firestore lookup failed for ${schoolId}:`, err);
  }

  // Keep last-known-good cached metadata (including custom uploaded logo) if Firestore is rate-limited/offline
  if (cached && hasUsableSchoolLogo(cached)) {
    return cached;
  }

  const fallbackMeta = buildBundledFallbackMeta(schoolId, fallbackName, bundledLogoPath);
  if (hasUsableSchoolLogo(fallbackMeta)) {
    // Cache bundled fallback briefly so we still retry Firestore after a short cooldown without hammering it
    fallbackMeta.fetchedAt = Date.now() - (META_CACHE_TTL_MS - 60_000);
    schoolMetaCache.set(schoolId, fallbackMeta);
  }
  return fallbackMeta;
}

export function getBundledSchoolLogoPublicUrl(schoolId) {
  const slug = toSchoolSlug(schoolId);
  const fileName = BUNDLED_SCHOOL_LOGOS[slug];
  return fileName ? `/${fileName}` : '';
}

export function extractSchoolFromCookieHeader(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== 'string') return '';
  try {
    const match = cookieHeader.match(/(?:^|;\s*)app_active_school_id=([^;]*)/);
    if (!match || !match[1]) return '';
    const slug = toSchoolSlug(decodeURIComponent(match[1]));
    return slug && slug !== 'default' ? slug : '';
  } catch {
    return '';
  }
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
  if (!hasUsableSchoolLogo(meta)) {
    return null;
  }

  const cacheKey = `${schoolId}:${variant}:${meta.version}`;
  const cachedBuf = renderedIconCache.get(cacheKey);
  if (cachedBuf) {
    return cachedBuf;
  }

  let rawBuf = null;
  if (meta.logoDataUrl && meta.logoDataUrl.startsWith('data:image/')) {
    const commaIdx = meta.logoDataUrl.indexOf(',');
    if (commaIdx !== -1) {
      rawBuf = Buffer.from(meta.logoDataUrl.slice(commaIdx + 1), 'base64');
    }
  } else if (meta.logoFilePath && fs.existsSync(meta.logoFilePath)) {
    rawBuf = fs.readFileSync(meta.logoFilePath);
  }

  if (!rawBuf || rawBuf.length === 0) return null;

  try {
    const logo = await Jimp.fromBuffer(rawBuf);

    const size = variant === '180' ? 180 : variant === '192' ? 192 : 512;
    const needsOpaqueBg = variant === '180' || variant === '512' || variant === 'maskable-512';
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
  const hasCustomLogo = hasUsableSchoolLogo(meta);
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

export function injectSchoolMetaIntoHtml(html, meta, role, lop, origin = '') {
  const hasSchool = Boolean(meta.schoolId && meta.schoolId !== 'default');
  if (!hasSchool) return html;

  const hasCustomLogo = hasUsableSchoolLogo(meta);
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

  const launchParams = new URLSearchParams();
  if (role && VALID_ROLES.has(role)) launchParams.set('role', role);
  if (lop) launchParams.set('lop', lop);
  const launchQs = launchParams.toString();
  const canonicalPath = `/s/${encodeURIComponent(meta.schoolId)}${launchQs ? `?${launchQs}` : ''}`;

  const manifestHref = `/school-manifest.webmanifest?${manifestParams.toString()}`;
  const vQs = meta.version && meta.version !== 'fallback' ? `?v=${encodeURIComponent(meta.version)}` : '';
  const appleIconPath = hasCustomLogo
    ? `/api/school-icon/${encodeURIComponent(meta.schoolId)}/180.png${vQs}`
    : '/apple-touch-icon.png';
  const favIconPath = hasCustomLogo
    ? `/api/school-icon/${encodeURIComponent(meta.schoolId)}/192.png${vQs}`
    : '/pwa-192x192.png';
  const ogImagePath = hasCustomLogo
    ? `/api/school-icon/${encodeURIComponent(meta.schoolId)}/512.png${vQs}`
    : '/pwa-512x512.png';

  const cleanOrigin = String(origin || '').replace(/\/+$/, '');
  const abs = (p) => (cleanOrigin ? `${cleanOrigin}${p}` : p);

  const canonicalUrl = abs(canonicalPath);
  const appleIconHref = abs(appleIconPath);
  const favIconHref = abs(favIconPath);
  const ogImageHref = abs(ogImagePath);
  const fallbackLogoUrl = getBundledSchoolLogoPublicUrl(meta.schoolId);

  const initialBrandingPayload = {
    schoolId: meta.schoolId,
    displayName: meta.displayName,
    hasCustomLogo,
    logoUrl: hasCustomLogo ? favIconPath : '',
    fallbackLogoUrl,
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
  out = out.replace(/<meta\s+property="og:(?:url|site_name|image(?::[^"]*)?)"[^>]*>/gi, '');
  out = out.replace(/<meta\s+name="twitter:(?:title|description|image)"[^>]*>/gi, '');

  const injectedMetaAndIcons = [
    hasCustomLogo
      ? `<link rel="preload" as="image" href="${escapeHtmlAttr(favIconPath)}" fetchpriority="high" />`
      : '',
    `<link rel="shortcut icon" type="image/png" href="${escapeHtmlAttr(favIconHref)}" />`,
    `<link rel="icon" type="image/png" sizes="192x192" href="${escapeHtmlAttr(favIconHref)}" />`,
    `<link rel="apple-touch-icon" sizes="180x180" href="${escapeHtmlAttr(appleIconHref)}" />`,
    `<link rel="apple-touch-icon" href="${escapeHtmlAttr(appleIconHref)}" />`,
    `<link rel="manifest" href="${escapeHtmlAttr(manifestHref)}" />`,
    `<meta property="og:url" content="${escapeHtmlAttr(canonicalUrl)}" />`,
    `<meta property="og:site_name" content="${escapeHtmlAttr(meta.displayName || 'Điểm Danh GPS')}" />`,
    `<meta property="og:image" content="${escapeHtmlAttr(ogImageHref)}" />`,
    `<meta property="og:image:secure_url" content="${escapeHtmlAttr(ogImageHref)}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="512" />`,
    `<meta property="og:image:height" content="512" />`,
    `<meta name="twitter:title" content="${escapeHtmlAttr(fullTitle)}" />`,
    `<meta name="twitter:description" content="${escapeHtmlAttr(desc)}" />`,
    `<meta name="twitter:image" content="${escapeHtmlAttr(ogImageHref)}" />`,
  ]
    .filter(Boolean)
    .join('\n    ');

  const injectedBootScript = `<script>window.__INITIAL_SCHOOL_ID__=${JSON.stringify(meta.schoolId)};window.__INITIAL_SCHOOL_BRANDING__=${JSON.stringify(initialBrandingPayload)};</script>`;

  if (/<\/title>/i.test(out)) {
    out = out.replace(/<\/title>/i, `</title>\n    ${injectedMetaAndIcons}`);
  } else {
    out = out.replace('</head>', `    ${injectedMetaAndIcons}\n  </head>`);
  }
  out = out.replace('</head>', `    ${injectedBootScript}\n  </head>`);

  // Inject an instant 0ms branded first-paint splash inside #root so scanning any QR/link
  // immediately displays the school's own logo & name before the JS bundle finishes hydrating.
  if (hasCustomLogo) {
    const splashSubtitle = roleLabel
      ? lop
        ? `Cổng ${roleLabel} • Lớp ${lop}`
        : `Cổng ${roleLabel}`
      : lop
      ? `Lớp ${lop}`
      : 'Hệ thống điểm danh GPS';
    const onErrorFallback = fallbackLogoUrl
      ? ` onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${escapeHtmlAttr(fallbackLogoUrl)}';}"`
      : '';
    const splashHtml = `<div id="root"><div style="min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;background:#EEF1E7;color:#1F3B32;font-family:'Be Vietnam Pro',system-ui,sans-serif;"><img src="${escapeHtmlAttr(favIconPath)}" alt="${escapeHtmlAttr(meta.displayName)}" width="96" height="96"${onErrorFallback} style="width:96px;height:96px;object-fit:contain;margin-bottom:14px;filter:drop-shadow(0 2px 6px rgba(31,59,50,0.12));" /><div style="font-size:18px;font-weight:800;letter-spacing:-0.01em;color:#1B241F;">${escapeHtmlAttr(meta.displayName)}</div><div style="margin-top:6px;font-size:13px;font-weight:700;color:#245346;background:#E1EEE8;border:1px solid rgba(62,124,107,0.35);padding:4px 12px;border-radius:999px;">${escapeHtmlAttr(splashSubtitle)}</div><div style="margin-top:12px;font-size:12px;color:#5B6A61;">Đang mở trang điểm danh...</div></div></div>`;
    out = out.replace('<div id="root"></div>', splashHtml);
  }

  return out;
}
