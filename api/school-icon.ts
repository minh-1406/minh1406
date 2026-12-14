import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  toSchoolSlug,
  renderSchoolPngIcon,
  getDefaultIconPath,
} from '../server/branding.mjs';

const VARIANT_MAP: Record<string, '180' | '192' | '512' | 'maskable-512'> = {
  '180.png': '180',
  '192.png': '192',
  '512.png': '512',
  'maskable-512.png': 'maskable-512',
};

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    let rawSchoolId = parsed.searchParams.get('schoolId') || '';
    let rawFile = parsed.searchParams.get('file') || '';

    if (!rawSchoolId || !rawFile) {
      const m = parsed.pathname.match(/\/api\/school-icon\/([^/]+)\/([^/]+)/i);
      if (m) {
        rawSchoolId = decodeURIComponent(m[1]);
        rawFile = decodeURIComponent(m[2]);
      }
    }

    const schoolId = toSchoolSlug(rawSchoolId);
    const variant = VARIANT_MAP[String(rawFile).toLowerCase()];
    if (!variant) {
      res.statusCode = 404;
      res.end();
      return;
    }

    const customPng = schoolId ? await renderSchoolPngIcon(schoolId, variant) : null;
    if (customPng) {
      const hasVersion = Boolean(parsed.searchParams.get('v'));
      const cacheHeader = hasVersion
        ? 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800'
        : 'public, max-age=300, s-maxage=1800, stale-while-revalidate=86400';
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Length', String(customPng.length));
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', cacheHeader);
      res.setHeader('CDN-Cache-Control', cacheHeader);
      res.setHeader('Vercel-CDN-Cache-Control', cacheHeader);
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(customPng);
      }
      return;
    }

    const fallbackPath = getDefaultIconPath(variant, true);
    if (fs.existsSync(fallbackPath)) {
      const buf = fs.readFileSync(fallbackPath);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Length', String(buf.length));
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(buf);
      }
      return;
    }

    res.statusCode = 404;
    res.end();
  } catch (err) {
    console.error('[api/school-icon] Failed:', err);
    res.statusCode = 500;
    res.end();
  }
}
