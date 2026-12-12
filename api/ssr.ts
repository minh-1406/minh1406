import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  extractSchoolParamsFromUrl,
  extractSchoolFromCookieHeader,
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

function getVercelOrigin(req: IncomingMessage): string {
  const rawProto = req.headers['x-forwarded-proto'];
  const proto = String(Array.isArray(rawProto) ? rawProto[0] : rawProto || 'https')
    .split(',')[0]
    .trim() || 'https';
  const rawHost = req.headers['x-forwarded-host'] || req.headers.host;
  const host = String(Array.isArray(rawHost) ? rawHost[0] : rawHost || '')
    .split(',')[0]
    .trim();
  return host ? `${proto}://${host}` : '';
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
    let { schoolId, role, lop } = extractSchoolParamsFromUrl(req.url || '/');
    if (schoolId === 'default' && (role || lop)) {
      const cookieSchool = extractSchoolFromCookieHeader(String(req.headers.cookie || ''));
      if (cookieSchool) {
        schoolId = cookieSchool;
      }
    }

    if (schoolId !== 'default') {
      const meta = await fetchSchoolBrandingMeta(schoolId);
      const origin = getVercelOrigin(req);
      html = injectSchoolMetaIntoHtml(html, meta, role, lop, origin);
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
