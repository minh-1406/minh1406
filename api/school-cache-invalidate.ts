import type { IncomingMessage, ServerResponse } from 'node:http';
import { invalidateSchoolMetaCache } from '../server/branding.mjs';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const maybeBody = (req as IncomingMessage & { body?: { schoolId?: string } }).body;
    if (maybeBody?.schoolId) {
      invalidateSchoolMetaCache(maybeBody.schoolId);
    }
  } catch {
    // Ignore body parse issues
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ ok: true }));
}
