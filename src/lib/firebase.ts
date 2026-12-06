import { initializeApp, getApps } from 'firebase/app';
import {
  getFirestore as getFirestoreFull,
  initializeFirestore as initializeFirestoreFull,
  enableNetwork,
  type Firestore,
  type FirestoreSettings,
} from 'firebase/firestore';
import {
  getFirestore as getFirestoreLite,
  initializeFirestore as initializeFirestoreLite,
  doc as liteDoc,
  getDoc as liteGetDoc,
  type Firestore as FirestoreLite,
} from 'firebase/firestore/lite';
import firebaseConfig from '../../firebase-applet-config.json';

const app = !getApps().length ? initializeApp(firebaseConfig) : getApps()[0];
const databaseId = firebaseConfig.firestoreDatabaseId || undefined;

function createFirestoreLiteDb(): FirestoreLite {
  try {
    return initializeFirestoreLite(
      app,
      {
        ignoreUndefinedProperties: true,
      },
      databaseId
    );
  } catch {
    return databaseId ? getFirestoreLite(app, databaseId) : getFirestoreLite(app);
  }
}

function createFirestoreRealtimeDb(): Firestore {
  try {
    const settings: FirestoreSettings & { useFetchStreams?: boolean } = {
      experimentalForceLongPolling: true,
      experimentalLongPollingOptions: { timeoutSeconds: 8 },
      useFetchStreams: true,
      ignoreUndefinedProperties: true,
    };
    return initializeFirestoreFull(app, settings, databaseId);
  } catch {
    return databaseId ? getFirestoreFull(app, databaseId) : getFirestoreFull(app);
  }
}

// REST-backed Firestore Lite instance (native fetch(), never opens Listen/channel streams)
export const dbLite = createFirestoreLiteDb();

// Full Firestore instance used exclusively for gated real-time onSnapshot listeners
export const db = createFirestoreRealtimeDb();

let inFlightConnTest: Promise<boolean> | null = null;
let watchProbeCache: { ok: boolean; checkedAt: number } | null = null;
let inFlightWatchProbe: Promise<boolean> | null = null;

export function resetWatchProbeCache(): void {
  watchProbeCache = null;
}

export async function testFirestoreConnection(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  if (inFlightConnTest) return inFlightConnTest;

  inFlightConnTest = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Firestore REST health check timed out')), 6000);
      });
      await Promise.race([liteGetDoc(liteDoc(dbLite, 'test', 'connection')), timeoutPromise]);
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error || '');
      if (
        /offline|unavailable|could not reach|timed out|failed to fetch|networkerror|load failed|request failed with error/i.test(
          msg
        )
      ) {
        console.warn('[Firestore] Backend temporarily unreachable — operating from local cache.');
        return false;
      }
      return true;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      inFlightConnTest = null;
    }
  })();

  return inFlightConnTest;
}

/**
 * Verifies in <= 3.5s whether WebChannel Listen/channel (POST + GET) responds cleanly
 * before attaching full-SDK onSnapshot listeners, preventing @firebase/firestore's
 * 10-second OnlineStateTracker timeout error in blocked/proxied networks.
 */
export async function probeWatchStreamSupport(timeoutMs = 3500): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }

  const now = Date.now();
  if (watchProbeCache && now - watchProbeCache.checkedAt < 60_000) {
    return watchProbeCache.ok;
  }
  if (inFlightWatchProbe) return inFlightWatchProbe;

  inFlightWatchProbe = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const dbSegment = databaseId || '(default)';
      const dbPath = `projects/${firebaseConfig.projectId}/databases/${dbSegment}`;
      const baseUrl = 'https://firestore.googleapis.com/google.firestore.v1.Firestore/Listen/channel';

      const hsUrl = `${baseUrl}?database=${encodeURIComponent(
        dbPath
      )}&VER=8&RID=1&CVER=22&X-HTTP-Session-Id=gsessionid&t=1`;
      const r1 = await fetch(hsUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-goog-api-key': firebaseConfig.apiKey,
        },
        body: 'count=0',
        signal: controller.signal,
      });

      const gsessionid = r1.headers.get('x-http-session-id') || '';
      const text1 = await r1.text();
      const sid = text1.match(/\["c","([^"]+)"/)?.[1] || '';
      if (!r1.ok || !sid) {
        watchProbeCache = { ok: false, checkedAt: Date.now() };
        return false;
      }

      const addReq = JSON.stringify({
        database: dbPath,
        addTarget: {
          documents: { documents: [`${dbPath}/documents/test/connection`] },
          targetId: 2,
        },
      });
      const postUrl = `${baseUrl}?database=${encodeURIComponent(
        dbPath
      )}&gsessionid=${encodeURIComponent(gsessionid)}&VER=8&SID=${encodeURIComponent(
        sid
      )}&RID=2&AID=0&t=1`;
      const getUrl = `${baseUrl}?database=${encodeURIComponent(
        dbPath
      )}&gsessionid=${encodeURIComponent(gsessionid)}&VER=8&SID=${encodeURIComponent(
        sid
      )}&RID=rpc&CI=1&AID=0&TYPE=xmlhttp&t=1`;

      const [rPost, rGet] = await Promise.all([
        fetch(postUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-goog-api-key': firebaseConfig.apiKey,
          },
          body: `count=1&ofs=0&req0___data__=${encodeURIComponent(addReq)}`,
          signal: controller.signal,
        }),
        fetch(getUrl, {
          method: 'GET',
          headers: { 'x-goog-api-key': firebaseConfig.apiKey },
          signal: controller.signal,
        }),
      ]);
      await Promise.all([rPost.text(), rGet.text()]);

      const termUrl = `${baseUrl}?database=${encodeURIComponent(
        dbPath
      )}&gsessionid=${encodeURIComponent(gsessionid)}&VER=8&SID=${encodeURIComponent(
        sid
      )}&RID=3&TYPE=terminate`;
      fetch(termUrl, {
        method: 'POST',
        headers: { 'x-goog-api-key': firebaseConfig.apiKey },
      }).catch(() => {});

      const ok = rPost.ok && rGet.ok;
      watchProbeCache = { ok, checkedAt: Date.now() };
      return ok;
    } catch {
      watchProbeCache = { ok: false, checkedAt: Date.now() };
      return false;
    } finally {
      clearTimeout(timer);
      inFlightWatchProbe = null;
    }
  })();

  return inFlightWatchProbe;
}

if (typeof window !== 'undefined') {
  void testFirestoreConnection();
  window.addEventListener('online', () => {
    resetWatchProbeCache();
    enableNetwork(db).catch(() => {});
  });
}
