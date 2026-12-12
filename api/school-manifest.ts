import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  VALID_ROLES,
  extractSchoolParamsFromUrl,
  extractSchoolFromCookieHeader,
  fetchSchoolBrandingMeta,
  buildSchoolManifestJson,
} from '../server/branding.mjs';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    const referer = String(req.headers.referer || '');
    const fromReferer = referer
      ? extractSchoolParamsFromUrl(referer)
      : { schoolId: 'default', role: '', lop: '' };
    const rawSchool =
      String(parsed.searchParams.get('school') || '').trim() ||
      (fromReferer.schoolId !== 'default' ? fromReferer.schoolId : '') ||
      extractSchoolFromCookieHeader(String(req.headers.cookie || ''));
    const rawRole = String(parsed.searchParams.get('role') || fromReferer.role || '')
      .trim()
      .toLowerCase();
    const role = VALID_ROLES.has(rawRole) ? rawRole : '';
    const lop = String(parsed.searchParams.get('lop') || fromReferer.lop || '')
      .trim()
      .slice(0, 40);

    const meta = await fetchSchoolBrandingMeta(rawSchool || 'default');
    const manifest = buildSchoolManifestJson(meta, role, lop);

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.end(JSON.stringify(manifest));
  } catch (err) {
    console.error('[api/school-manifest] Failed:', err);
    res.statusCode = 500;
    res.end('{}');
  }
}
