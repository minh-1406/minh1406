import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import {
  VALID_ROLES,
  toSchoolSlug,
  extractSchoolParamsFromUrl,
  extractSchoolFromCookieHeader,
  invalidateSchoolMetaCache,
  fetchSchoolBrandingMeta,
  getDefaultIconPath,
  renderSchoolPngIcon,
  buildSchoolManifestJson,
  injectSchoolMetaIntoHtml,
} from './server/branding.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);

function getRequestOrigin(req: Request): string {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto || req.protocol || 'https';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

function resolveEffectiveSchoolParams(req: Request): {
  schoolId: string;
  role: string;
  lop: string;
} {
  const fromUrl = extractSchoolParamsFromUrl(req.originalUrl);
  if (fromUrl.schoolId && fromUrl.schoolId !== 'default') {
    return fromUrl;
  }
  // If a legacy portal/class link (?role=student&lop=10A1) omits /s/<schoolId>,
  // restore the user's active school from cookie so it still serves the school's logo & manifest.
  if (fromUrl.role || fromUrl.lop) {
    const cookieSchool = extractSchoolFromCookieHeader(req.headers.cookie || '');
    if (cookieSchool) {
      return {
        schoolId: cookieSchool,
        role: fromUrl.role,
        lop: fromUrl.lop,
      };
    }
  }
  return fromUrl;
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '1mb' }));

  // 1. Cache invalidation endpoint called right after BGH updates school name or logo
  app.post('/api/school-cache/invalidate', (req: Request, res: Response) => {
    const rawId = typeof req.body?.schoolId === 'string' ? req.body.schoolId : '';
    invalidateSchoolMetaCache(rawId);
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
      res.setHeader('Content-Length', String(customPng.length));
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader(
        'Cache-Control',
        req.query.v
          ? 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800'
          : 'public, max-age=300, s-maxage=1800, stale-while-revalidate=86400'
      );
      res.send(customPng);
      return;
    }

    const fallbackPath = getDefaultIconPath(variant, isProd);
    if (fs.existsSync(fallbackPath)) {
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Access-Control-Allow-Origin', '*');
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
      const fromReferer = req.get('referer')
        ? extractSchoolParamsFromUrl(req.get('referer')!)
        : { schoolId: 'default', role: '', lop: '' };
      const rawSchool =
        String(req.query.school || '').trim() ||
        (fromReferer.schoolId !== 'default' ? fromReferer.schoolId : '') ||
        extractSchoolFromCookieHeader(req.headers.cookie || '');
      const rawRole = String(req.query.role || fromReferer.role || '').trim().toLowerCase();
      const role = VALID_ROLES.has(rawRole) ? rawRole : '';
      const lop = String(req.query.lop || fromReferer.lop || '').trim().slice(0, 40);

      const meta = await fetchSchoolBrandingMeta(rawSchool || 'default');
      const manifest = buildSchoolManifestJson(meta, role, lop);

      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.send(JSON.stringify(manifest));
    }
  );

  // Also upgrade /manifest.webmanifest dynamically if requested from a school page (via query, Referer, or cookie)
  app.get('/manifest.webmanifest', async (req: Request, res: Response, next) => {
    const fromQuery = extractSchoolParamsFromUrl(req.originalUrl);
    const fromReferer = req.get('referer')
      ? extractSchoolParamsFromUrl(req.get('referer')!)
      : { schoolId: 'default', role: '', lop: '' };
    const cookieSchool = extractSchoolFromCookieHeader(req.headers.cookie || '');

    const schoolId =
      fromQuery.schoolId !== 'default'
        ? fromQuery.schoolId
        : fromReferer.schoolId !== 'default'
        ? fromReferer.schoolId
        : fromQuery.role || fromQuery.lop || fromReferer.role || fromReferer.lop
        ? cookieSchool
        : '';
    const role = fromQuery.role || fromReferer.role;
    const lop = fromQuery.lop || fromReferer.lop;

    if (schoolId && schoolId !== 'default') {
      const meta = await fetchSchoolBrandingMeta(schoolId);
      const manifest = buildSchoolManifestJson(meta, role, lop);
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.send(JSON.stringify(manifest));
      return;
    }

    next();
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
      },
      appType: 'custom',
    });

    app.use(
      express.static(path.resolve(__dirname, 'public'), {
        index: false,
        setHeaders: (res, filePath) => {
          if (/\.docx$/i.test(filePath)) {
            res.setHeader(
              'Content-Type',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            );
            res.setHeader(
              'Content-Disposition',
              `attachment; filename="${path.basename(filePath)}"`
            );
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.use(vite.middlewares);

    app.get('*', async (req: Request, res: Response, next) => {
      try {
        const url = req.originalUrl;
        if (
          url.startsWith('/api/') ||
          /\.(js|mjs|cjs|ts|tsx|css|png|jpg|jpeg|svg|ico|webp|woff|woff2|map|json|webmanifest|docx|doc|pdf|xlsx|csv)(\?|$)/i.test(
            url
          )
        ) {
          next();
          return;
        }

        const templatePath = path.resolve(__dirname, 'index.html');
        let template = fs.readFileSync(templatePath, 'utf-8');
        template = await vite.transformIndexHtml(url, template);

        const { schoolId, role, lop } = resolveEffectiveSchoolParams(req);
        if (schoolId !== 'default') {
          const meta = await fetchSchoolBrandingMeta(schoolId);
          template = injectSchoolMetaIntoHtml(template, meta, role, lop, getRequestOrigin(req));
        }

        res
          .status(200)
          .set({
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
          })
          .end(template);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');

    app.use(
      express.static(distDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (/\.docx$/i.test(filePath)) {
            res.setHeader(
              'Content-Type',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            );
            res.setHeader(
              'Content-Disposition',
              `attachment; filename="${path.basename(filePath)}"`
            );
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );

    app.get('*', async (req: Request, res: Response, next) => {
      try {
        if (
          req.originalUrl.startsWith('/api/') ||
          /\.(js|mjs|cjs|ts|tsx|css|png|jpg|jpeg|svg|ico|webp|woff|woff2|map|json|webmanifest|docx|doc|pdf|xlsx|csv)(\?|$)/i.test(
            req.originalUrl
          )
        ) {
          next();
          return;
        }
        let html = fs.readFileSync(indexHtmlPath, 'utf-8');
        const { schoolId, role, lop } = resolveEffectiveSchoolParams(req);
        if (schoolId !== 'default') {
          const meta = await fetchSchoolBrandingMeta(schoolId);
          html = injectSchoolMetaIntoHtml(html, meta, role, lop, getRequestOrigin(req));
        }
        res
          .status(200)
          .set({
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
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
