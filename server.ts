import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import { Jimp } from 'jimp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);

interface FirebaseAppletConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId?: string;
}

interface SchoolBrandingMeta {
  schoolId: string;
  displayName: string;
  logoDataUrl: string;
  logoHash: string;
  version: string;
  fetchedAt: number;
}

const VALID_ROLES = new Set(['student', 'teacher', 'admin', 'union']);
const META_CACHE_TTL_MS = 15_000;
const schoolMetaCache = new Map<string, SchoolBrandingMeta>();
const renderedIconCache = new Map<string, Buffer>();

function loadFirebaseConfig(): FirebaseAppletConfig | null {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const raw = fs.readFileSync(cfgPath, 'utf-8');
    const parsed = JSON.parse(raw) as FirebaseAppletConfig;
    if (!parsed.projectId || !parsed.apiKey) return null;
    return parsed;
  } catch (err) {
    console.error('[server] Failed to read firebase-applet-config.json:', err);
    return null;
  }
}

const firebaseConfig = loadFirebaseConfig();

function toSchoolSlug(input: string): string {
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

function escapeHtmlAttr(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function quickHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function buildShortSchoolName(schoolName: string): string {
  const clean = (schoolName || '').trim();
  if (!clean || clean === 'DEFAULT') return 'Điểm Danh';
  const stripped = clean.replace(/^trường\s+/i, '').trim() || clean;
  if (stripped.length <= 16) return stripped;
  const words = stripped.split(/\s+/);
  let acc = '';
  for (const w of words) {
    const next = acc ? `${acc} ${w}` : w;
    if (next.length > 16) break;
    acc = next;
  }
  return acc || stripped.slice(0, 16).trim();
}

function getRoleShortLabel(role: string): string {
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

function extractSchoolParamsFromUrl(urlStr: string): {
  schoolId: string;
  role: string;
  lop: string;
} {
  try {
    const parsed = new URL(urlStr, 'http://localhost');
    let schoolId = '';
    const pathMatch = parsed.pathname.match(/^\/s\/([^/]+)/i);
    if (pathMatch && pathMatch[1]) {
      schoolId = toSchoolSlug(decodeURIComponent(pathMatch[1]));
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

async function fetchSchoolBrandingMeta(rawSchoolId: string): Promise<SchoolBrandingMeta> {
  const schoolId = toSchoolSlug(rawSchoolId) || 'default';
  const fallbackName =
    schoolId !== 'default' ? schoolId.replace(/_/g, ' ').toUpperCase() : 'DEFAULT';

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
  if (cached && Date.now() - cached.fetchedAt < META_CACHE_TTL_MS) {
    return cached;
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
      const json = (await resp.json()) as {
        fields?: {
          schoolDisplayName?: { stringValue?: string };
          schoolLogo?: { stringValue?: string };
        };
      };
      const displayName =
        (json?.fields?.schoolDisplayName?.stringValue || '').trim() || fallbackName;
      const logoDataUrl = (json?.fields?.schoolLogo?.stringValue || '').trim();
      const logoHash = logoDataUrl ? quickHash(logoDataUrl) : '';
      const version = crypto
        .createHash('sha1')
        .update(`${schoolId}|${displayName}|${logoDataUrl.length}|${logoDataUrl.slice(0, 128)}`)
        .digest('hex')
        .slice(0, 10);

      const meta: SchoolBrandingMeta = {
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
      console.warn(`[server] Firestore branding lookup returned HTTP ${resp.status} for ${schoolId}`);
    }
  } catch (err) {
    console.warn(`[server] Firestore branding lookup failed for ${schoolId}:`, err);
  }

  // Never cache failed or empty fallback lookups so temporary errors recover immediately
  return {
    schoolId,
    displayName: fallbackName,
    logoDataUrl: '',
    logoHash: '',
    version: 'fallback',
    fetchedAt: Date.now(),
  };
}

function getDefaultIconPath(variant: string): string {
  const staticRoot = isProd
    ? path.resolve(__dirname, 'dist')
    : path.resolve(__dirname, 'public');
  switch (variant) {
    case '180':
      return path.join(staticRoot, 'apple-touch-icon.png');
    case '192':
      return path.join(staticRoot, 'pwa-192x192.png');
    case 'maskable-512':
      return path.join(staticRoot, 'pwa-maskable-512x512.png');
    case '512':
    default:
      return path.join(staticRoot, 'pwa-512x512.png');
  }
}

async function renderSchoolPngIcon(
  schoolId: string,
  variant: '180' | '192' | '512' | 'maskable-512'
): Promise<Buffer | null> {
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
    const paddingRatio = variant === 'maskable-512' ? 0.16 : 0.07;
    const maxDraw = Math.max(16, Math.round(size * (1 - paddingRatio * 2)));

    logo.contain({ w: maxDraw, h: maxDraw });

    const bg = new Jimp({ width: size, height: size, color: 0xffffffff });
    const offsetX = Math.round((size - logo.width) / 2);
    const offsetY = Math.round((size - logo.height) / 2);
    bg.composite(logo, offsetX, offsetY);

    const pngBuf = await bg.getBuffer('image/png');

    // Bound in-memory icon cache to prevent unbounded growth
    if (renderedIconCache.size > 120) {
      const oldestKey = renderedIconCache.keys().next().value;
      if (oldestKey) renderedIconCache.delete(oldestKey);
    }
    renderedIconCache.set(cacheKey, pngBuf);
    return pngBuf;
  } catch (err) {
    console.error(`[server] Failed to render PNG icon for ${schoolId}/${variant}:`, err);
    return null;
  }
}

function buildSchoolManifestJson(
  meta: SchoolBrandingMeta,
  role: string,
  lop: string
) {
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

  // Path-based start_url (/s/<schoolId>) guarantees iOS Safari & Android launchers
  // NEVER strip the school identity when launching from the Home Screen!
  const startUrl = hasSchool
    ? `/s/${encodeURIComponent(meta.schoolId)}${launchQs ? `?${launchQs}` : ''}`
    : `/${launchQs ? `?${launchQs}` : ''}`;

  const versionQs = meta.version ? `?v=${encodeURIComponent(meta.version)}` : '';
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

function injectSchoolMetaIntoHtml(
  html: string,
  meta: SchoolBrandingMeta,
  role: string,
  lop: string
): string {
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

  // Serve dynamic per-school manifest at /school-manifest.webmanifest so it NEVER collides
  // with VitePWA's precached static /manifest.webmanifest while keeping root directory scope="/"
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

  // Replace existing static title, manifest, and icon tags so iOS Safari & Android Chrome
  // read THIS school's logo and manifest on the very first HTML parse!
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

  // Strip all existing icon/manifest tags cleanly before injecting school-specific ones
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

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '1mb' }));

  // 1. Cache invalidation endpoint called right after BGH updates school name or logo
  app.post('/api/school-cache/invalidate', (req: Request, res: Response) => {
    const rawId = typeof req.body?.schoolId === 'string' ? req.body.schoolId : '';
    const schoolId = toSchoolSlug(rawId);
    if (schoolId) {
      schoolMetaCache.delete(schoolId);
      for (const key of Array.from(renderedIconCache.keys())) {
        if (key.startsWith(`${schoolId}:`)) {
          renderedIconCache.delete(key);
        }
      }
    }
    res.json({ ok: true });
  });

  // 2. Dynamic per-school PNG icon endpoint (real HTTPS PNG for iOS apple-touch-icon & Android WebAPK)
  app.get('/api/school-icon/:schoolId/:file', async (req: Request, res: Response) => {
    const schoolId = toSchoolSlug(req.params.schoolId || '');
    const file = String(req.params.file || '').toLowerCase();
    const variantMap: Record<string, '180' | '192' | '512' | 'maskable-512'> = {
      '180.png': '180',
      '192.png': '192',
      '512.png': '512',
      'maskable-512.png': 'maskable-512',
    };
    const variant = variantMap[file];
    if (!variant) {
      res.status(404).end();
      return;
    }

    const customPng = schoolId ? await renderSchoolPngIcon(schoolId, variant) : null;
    if (customPng) {
      res.setHeader('Content-Type', 'image/png');
      res.setHeader(
        'Cache-Control',
        req.query.v ? 'public, max-age=86400' : 'public, max-age=120'
      );
      res.send(customPng);
      return;
    }

    const fallbackPath = getDefaultIconPath(variant);
    if (fs.existsSync(fallbackPath)) {
      res.setHeader('Content-Type', 'image/png');
      // Never cache fallback default icon under a school URL
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(fallbackPath);
      return;
    }
    res.status(404).end();
  });

  // 3. Dynamic per-school Web App Manifest endpoint (never collides with SW precached manifest.webmanifest)
  app.get(
    ['/school-manifest.webmanifest', '/api/school-manifest.webmanifest'],
    async (req: Request, res: Response) => {
      const rawSchool = String(req.query.school || '');
      const rawRole = String(req.query.role || '').trim().toLowerCase();
      const role = VALID_ROLES.has(rawRole) ? rawRole : '';
      const lop = String(req.query.lop || '').trim().slice(0, 40);

      const meta = await fetchSchoolBrandingMeta(rawSchool || 'default');
      const manifest = buildSchoolManifestJson(meta, role, lop);

      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.send(JSON.stringify(manifest));
    }
  );

  // Also upgrade /manifest.webmanifest dynamically if requested from a school page (via query or Referer)
  app.get('/manifest.webmanifest', async (req: Request, res: Response, next) => {
    const fromQuery = extractSchoolParamsFromUrl(req.originalUrl);
    const fromReferer = req.get('referer')
      ? extractSchoolParamsFromUrl(req.get('referer')!)
      : { schoolId: 'default', role: '', lop: '' };

    const schoolId =
      fromQuery.schoolId !== 'default' ? fromQuery.schoolId : fromReferer.schoolId;
    const role = fromQuery.role || fromReferer.role;
    const lop = fromQuery.lop || fromReferer.lop;

    if (schoolId && schoolId !== 'default') {
      const meta = await fetchSchoolBrandingMeta(schoolId);
      const manifest = buildSchoolManifestJson(meta, role, lop);
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.send(JSON.stringify(manifest));
      return;
    }

    next();
  });

  if (!isProd) {
    // Development mode: mount Vite middlewares and inject per-school head tags into transformed HTML
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
      },
      appType: 'custom',
    });

    app.use(vite.middlewares);

    app.get('*', async (req: Request, res: Response, next) => {
      try {
        const url = req.originalUrl;
        // Skip non-HTML asset/API paths
        if (
          url.startsWith('/api/') ||
          /\.(js|mjs|cjs|ts|tsx|css|png|jpg|jpeg|svg|ico|webp|woff|woff2|map|json|webmanifest)(\?|$)/i.test(
            url
          )
        ) {
          next();
          return;
        }

        const templatePath = path.resolve(__dirname, 'index.html');
        let template = fs.readFileSync(templatePath, 'utf-8');
        template = await vite.transformIndexHtml(url, template);

        const { schoolId, role, lop } = extractSchoolParamsFromUrl(url);
        if (schoolId !== 'default') {
          const meta = await fetchSchoolBrandingMeta(schoolId);
          template = injectSchoolMetaIntoHtml(template, meta, role, lop);
        }

        res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(template);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  } else {
    // Production mode: serve built static assets from dist/ and inject per-school head tags on HTML routes
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');

    app.use(
      express.static(distDir, {
        index: false,
      })
    );

    app.get('*', async (req: Request, res: Response) => {
      try {
        let html = fs.readFileSync(indexHtmlPath, 'utf-8');
        const { schoolId, role, lop } = extractSchoolParamsFromUrl(req.originalUrl);
        if (schoolId !== 'default') {
          const meta = await fetchSchoolBrandingMeta(schoolId);
          html = injectSchoolMetaIntoHtml(html, meta, role, lop);
        }
        res
          .status(200)
          .set({
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache',
          })
          .end(html);
      } catch (err) {
        console.error('[server] Error serving HTML:', err);
        res.status(500).send('Internal Server Error');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[server] Running on http://0.0.0.0:${PORT} (${isProd ? 'production' : 'development'})`);
  });
}

startServer();
