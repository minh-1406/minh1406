import type { IncomingMessage, ServerResponse } from 'node:http';
import { invalidateSchoolMetaCache } from '../server/branding.mjs';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    let rawBody = '';
    for await (const chunk of req) {
      rawBody += typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
      if (rawBody.length > 65536) break;
    }
    let schoolId = '';
    if (rawBody) {
      try {
        const parsed = JSON.parse(rawBody);
        if (typeof parsed?.schoolId === 'string') schoolId = parsed.schoolId;
      } catch {
        // Ignore invalid JSON body
      }
    }
    invalidateSchoolMetaCache(schoolId);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: true }));
  } catch (err) {
    console.error('[api/school-cache-invalidate] Failed:', err);
    res.statusCode = 500;
    res.end(JSON.stringify({ ok: false }));
  }
}
