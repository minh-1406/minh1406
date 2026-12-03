import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  extractSchoolParamsFromUrl,
  fetchSchoolBrandingMeta,
  injectSchoolMetaIntoHtml,
} from '../server/branding.mjs';

async function loadBuiltIndexHtml(req: IncomingMessage): Promise<string> {
  const distCandidates = [
    path.resolve(process.cwd(), 'dist', 'index.html'),
    path.resolve(new URL('../dist/index.html', import.meta.url).pathname),
  ];
  for (const p of distCandidates) {
    try {
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, 'utf-8');
        if (raw.includes('/assets/') || raw.includes('<div id="root">')) {
          return raw;
        }
      }
    } catch {
      // Try next candidate
    }
  }

  // Fallback: fetch static built /index.html from the same Vercel deployment CDN
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host || '';
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  const protoHeader = req.headers['x-forwarded-proto'] || 'https';
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader;
  if (host) {
    const resp = await fetch(`${proto}://${host}/index.html`);
    if (resp.ok) {
      return await resp.text();
    }
  }
  throw new Error('Unable to locate built dist/index.html');
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    let html = await loadBuiltIndexHtml(req);
    const { schoolId, role, lop } = extractSchoolParamsFromUrl(req.url || '/');
    if (schoolId !== 'default') {
      const meta = await fetchSchoolBrandingMeta(schoolId);
      html = injectSchoolMetaIntoHtml(html, meta, role, lop);
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.end(html);
  } catch (err) {
    console.error('[api/ssr] Failed to render school HTML:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Internal Server Error');
  }
}
