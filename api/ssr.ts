import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  extractSchoolParamsFromUrl,
  fetchSchoolBrandingMeta,
  injectSchoolMetaIntoHtml,
} from '../server/branding.mjs';

function resolveIndexHtmlPath(): string {
  const candidates = [
    path.resolve(process.cwd(), 'dist', 'index.html'),
    path.resolve(process.cwd(), 'index.html'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[0];
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const htmlPath = resolveIndexHtmlPath();
    if (!fs.existsSync(htmlPath)) {
      res.statusCode = 404;
      res.end('index.html not found');
      return;
    }

    let html = fs.readFileSync(htmlPath, 'utf-8');
    const { schoolId, role, lop } = extractSchoolParamsFromUrl(req.url || '/');
    if (schoolId !== 'default') {
      const meta = await fetchSchoolBrandingMeta(schoolId);
      html = injectSchoolMetaIntoHtml(html, meta, role, lop);
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.end(html);
  } catch (err) {
    console.error('[api/ssr] Failed:', err);
    res.statusCode = 500;
    res.end('Internal Server Error');
  }
}
