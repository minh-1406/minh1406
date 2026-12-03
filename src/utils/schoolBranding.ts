/**
 * Dynamic per-school home screen branding (favicon, iOS apple-touch-icon, Web App Manifest).
 * Points <link rel="manifest"> and <link rel="apple-touch-icon"> to real HTTPS server endpoints
 * (/api/school-manifest.webmanifest and /api/school-icon/:schoolId/:variant.png) so BOTH
 * Android Chrome WebAPK and iOS Safari 16/17/18 preserve the exact school launch path (/s/<schoolId>)
 * and the school's custom PNG logo when added to the Home Screen.
 */

let lastAppliedSignature = '';

function buildShortSchoolName(schoolName: string): string {
  const clean = (schoolName || '').trim();
  if (!clean || clean === 'DEFAULT') return 'Điểm Danh';
  // Strip common prefix "Trường " to keep home screen label concise without cutting mid-word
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

function quickHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function upsertHeadLink(rel: string, href: string, extraAttrs?: Record<string, string>) {
  if (typeof document === 'undefined') return;
  let link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!link) {
    link = document.createElement('link');
    link.rel = rel;
    document.head.appendChild(link);
  }
  link.href = href;
  if (extraAttrs) {
    Object.entries(extraAttrs).forEach(([k, v]) => {
      link!.setAttribute(k, v);
    });
  }
}

function replaceManifestLink(href: string) {
  if (typeof document === 'undefined') return;
  const existing = document.querySelectorAll<HTMLLinkElement>('link[rel="manifest"]');
  existing.forEach((node) => node.remove());
  const link = document.createElement('link');
  link.rel = 'manifest';
  link.href = href;
  document.head.appendChild(link);
}

function upsertMetaTag(attrName: 'name' | 'property', key: string, content: string) {
  if (typeof document === 'undefined') return;
  let meta = document.querySelector<HTMLMetaElement>(`meta[${attrName}="${key}"]`);
  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute(attrName, key);
    document.head.appendChild(meta);
  }
  meta.content = content;
}

export async function applySchoolBrandingToDocument(params: {
  schoolId: string;
  schoolName: string;
  schoolLogo: string;
}): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const { schoolId, schoolName, schoolLogo } = params;
  const hasSchool = Boolean(schoolId && schoolId !== 'default');
  const hasCustomLogo = Boolean(schoolLogo && schoolLogo.trim());
  const displaySchoolName =
    schoolName && schoolName !== 'DEFAULT' ? schoolName : schoolId.replace(/_/g, ' ').toUpperCase();
  const fullTitle = hasSchool ? `Điểm Danh GPS — ${displaySchoolName}` : 'Điểm Danh GPS';
  const shortName = buildShortSchoolName(hasSchool ? displaySchoolName : '');

  const currentParams = new URLSearchParams(window.location.search);
  const roleParam = currentParams.get('role')?.trim().toLowerCase() || '';
  const lopParam = currentParams.get('lop')?.trim() || '';

  const versionTag = quickHash(
    `${schoolId}|${displaySchoolName}|${hasCustomLogo ? schoolLogo.length + ':' + schoolLogo.slice(0, 64) : 'system-default'}`
  );
  const signature = `${schoolId}|${displaySchoolName}|${versionTag}|${roleParam}|${lopParam}`;
  if (signature === lastAppliedSignature) return;
  lastAppliedSignature = signature;

  // 1. Update page title and app title meta tags
  document.title = fullTitle;
  upsertMetaTag('name', 'apple-mobile-web-app-title', shortName);
  upsertMetaTag('name', 'application-name', shortName);
  upsertMetaTag('property', 'og:title', fullTitle);

  // 2. Point icons and Web App Manifest to genuine HTTPS root endpoints
  if (hasSchool) {
    const encodedSchool = encodeURIComponent(schoolId);
    const vQs = `?v=${encodeURIComponent(versionTag)}`;
    const faviconHref = hasCustomLogo
      ? `/api/school-icon/${encodedSchool}/192.png${vQs}`
      : '/pwa-192x192.png';
    const appleTouchHref = hasCustomLogo
      ? `/api/school-icon/${encodedSchool}/180.png${vQs}`
      : '/apple-touch-icon.png';
    const ogImageHref = hasCustomLogo
      ? `/api/school-icon/${encodedSchool}/512.png${vQs}`
      : '/pwa-512x512.png';

    upsertHeadLink('icon', faviconHref, { type: 'image/png', sizes: '192x192' });
    upsertHeadLink('apple-touch-icon', appleTouchHref, { sizes: '180x180' });
    upsertMetaTag('property', 'og:image', `${window.location.origin}${ogImageHref}`);

    const manifestParams = new URLSearchParams();
    manifestParams.set('school', schoolId);
    if (roleParam && ['student', 'teacher', 'admin', 'union'].includes(roleParam)) {
      manifestParams.set('role', roleParam);
    }
    if (lopParam) {
      manifestParams.set('lop', lopParam);
    }
    manifestParams.set('v', versionTag);

    replaceManifestLink(`/manifest.webmanifest?${manifestParams.toString()}`);
  } else {
    upsertHeadLink('icon', '/pwa-192x192.png', { type: 'image/png', sizes: '192x192' });
    upsertHeadLink('apple-touch-icon', '/apple-touch-icon.png', { sizes: '180x180' });
    replaceManifestLink('/manifest.webmanifest');
  }
}

export function getShortSchoolHomeLabel(schoolName: string): string {
  return buildShortSchoolName(schoolName);
}
