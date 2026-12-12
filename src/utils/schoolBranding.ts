/**
 * Dynamic per-school home screen branding (favicon, iOS apple-touch-icon, Web App Manifest).
 * Points <link rel="manifest"> and <link rel="apple-touch-icon"> to real HTTPS server endpoints
 * (/school-manifest.webmanifest and /api/school-icon/:schoolId/:variant.png) so BOTH
 * Android Chrome WebAPK and iOS Safari 16/17/18 preserve the exact school launch path (/s/<schoolId>)
 * and the school's custom PNG logo when added to the Home Screen.
 */

interface InitialSchoolBrandingGlobal {
  schoolId?: string;
  displayName?: string;
  hasCustomLogo?: boolean;
  logoUrl?: string;
  logoHash?: string;
  version?: string;
}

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
  const selector =
    rel === 'icon'
      ? 'link[rel="icon"], link[rel="shortcut icon"]'
      : `link[rel="${rel}"]`;
  const existing = Array.from(document.querySelectorAll<HTMLLinkElement>(selector));

  if (existing.length === 1) {
    const cur = existing[0];
    const currentHref = cur.getAttribute('href') || '';
    if (cur.rel === rel && currentHref === href) {
      if (extraAttrs) {
        Object.entries(extraAttrs).forEach(([k, v]) => {
          if (cur.getAttribute(k) !== v) {
            cur.setAttribute(k, v);
          }
        });
      }
      return;
    }
  }

  // Replace existing icon links cleanly so browsers repaint tab favicons immediately
  existing.forEach((node) => node.remove());

  const link = document.createElement('link');
  link.rel = rel;
  link.href = href;
  if (extraAttrs) {
    Object.entries(extraAttrs).forEach(([k, v]) => {
      link.setAttribute(k, v);
    });
  }
  document.head.appendChild(link);
}

function inferImageMimeType(src: string): string {
  const match = src.match(/^data:(image\/[a-z0-9.+-]+);/i);
  if (match && match[1]) return match[1].toLowerCase();
  if (/\.svg(\?|$)/i.test(src)) return 'image/svg+xml';
  if (/\.jpe?g(\?|$)/i.test(src)) return 'image/jpeg';
  if (/\.webp(\?|$)/i.test(src)) return 'image/webp';
  return 'image/png';
}

function upsertManifestLink(href: string) {
  if (typeof document === 'undefined') return;
  const existing = document.querySelectorAll<HTMLLinkElement>('link[rel="manifest"]');
  if (existing.length === 1) {
    const currentHref = existing[0].getAttribute('href') || '';
    if (currentHref !== href) {
      existing[0].href = href;
    }
    return;
  }
  existing.forEach((node, idx) => {
    if (idx > 0) node.remove();
  });
  if (existing.length === 1) {
    if ((existing[0].getAttribute('href') || '') !== href) {
      existing[0].href = href;
    }
    return;
  }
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
  if (meta.content !== content) {
    meta.content = content;
  }
}

export async function applySchoolBrandingToDocument(params: {
  schoolId: string;
  schoolName: string;
  schoolLogo: string;
}): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const { schoolId, schoolName, schoolLogo } = params;
  const hasSchool = Boolean(schoolId && schoolId !== 'default');
  const trimmedLogo = (schoolLogo || '').trim();
  const hasCustomLogo = Boolean(trimmedLogo);
  const isDirectLocalLogo =
    hasCustomLogo &&
    (trimmedLogo.startsWith('data:image/') ||
      (trimmedLogo.startsWith('/') && !trimmedLogo.startsWith('/api/school-icon/')));
  const displaySchoolName =
    schoolName && schoolName !== 'DEFAULT' ? schoolName : schoolId.replace(/_/g, ' ').toUpperCase();
  const fullTitle = hasSchool ? `Điểm Danh GPS — ${displaySchoolName}` : 'Điểm Danh GPS';
  const shortName = buildShortSchoolName(hasSchool ? displaySchoolName : '');

  const currentParams = new URLSearchParams(window.location.search);
  const roleParam = currentParams.get('role')?.trim().toLowerCase() || '';
  const lopParam = currentParams.get('lop')?.trim() || '';

  const serverBranding = (
    window as unknown as { __INITIAL_SCHOOL_BRANDING__?: InitialSchoolBrandingGlobal }
  ).__INITIAL_SCHOOL_BRANDING__;

  const incomingLogoHash = hasCustomLogo
    ? trimmedLogo.startsWith('/api/school-icon/')
      ? serverBranding?.logoHash || ''
      : quickHash(trimmedLogo)
    : '';

  const ssrMatchesActiveSchool =
    hasSchool &&
    serverBranding?.schoolId === schoolId &&
    Boolean(serverBranding.version && serverBranding.version !== 'fallback');

  // When SSR already injected this school's custom logo & manifest, keep apple-touch-icon & manifest intact
  // while still upgrading the browser-tab favicon directly to the crisp local data URL once synced.
  const ssrLogoStillValid =
    Boolean(ssrMatchesActiveSchool) &&
    Boolean(serverBranding?.hasCustomLogo) &&
    (!hasCustomLogo ||
      trimmedLogo === serverBranding?.logoUrl ||
      trimmedLogo === '/pdl-logo.png' ||
      (Boolean(incomingLogoHash) && incomingLogoHash === serverBranding?.logoHash));

  const versionTag = ssrLogoStillValid
    ? serverBranding!.version!
    : quickHash(
        `${schoolId}|${displaySchoolName}|${
          hasCustomLogo ? `${trimmedLogo.length}:${quickHash(trimmedLogo)}` : 'system-default'
        }`
      );

  const serverExplicitlyNoLogo =
    Boolean(ssrMatchesActiveSchool && serverBranding?.hasCustomLogo === false) && !hasCustomLogo;
  const shouldUseSchoolIconEndpoint = hasSchool && !serverExplicitlyNoLogo;

  const signature = `${schoolId}|${displaySchoolName}|${versionTag}|${roleParam}|${lopParam}|${
    isDirectLocalLogo ? 'local-fav' : ssrLogoStillValid ? 'ssr' : shouldUseSchoolIconEndpoint ? 'dyn-school' : 'dyn'
  }`;
  if (signature === lastAppliedSignature) return;
  lastAppliedSignature = signature;

  // 1. Update page title and app title meta tags
  document.title = fullTitle;
  upsertMetaTag('name', 'apple-mobile-web-app-title', shortName);
  upsertMetaTag('name', 'application-name', shortName);
  upsertMetaTag('property', 'og:title', fullTitle);

  if (hasSchool) {
    const encodedSchool = encodeURIComponent(schoolId);
    const vQs = `?v=${encodeURIComponent(versionTag)}`;

    // Always prefer the direct local/data-URL school logo for the browser tab favicon
    // so tab icon updates immediately without waiting for or depending on server icon caching.
    if (isDirectLocalLogo) {
      upsertHeadLink('icon', trimmedLogo, { type: inferImageMimeType(trimmedLogo) });
    } else if (!ssrLogoStillValid) {
      const faviconHref = shouldUseSchoolIconEndpoint
        ? `/api/school-icon/${encodedSchool}/192.png${vQs}`
        : '/pwa-192x192.png';
      upsertHeadLink('icon', faviconHref, { type: 'image/png', sizes: '192x192' });
    }

    if (ssrLogoStillValid) {
      // SSR HTML already placed exact /api/school-icon/... apple-touch-icon and /school-manifest.webmanifest tags
      return;
    }

    const appleTouchHref = shouldUseSchoolIconEndpoint
      ? `/api/school-icon/${encodedSchool}/180.png${vQs}`
      : '/apple-touch-icon.png';
    const ogImageHref = shouldUseSchoolIconEndpoint
      ? `/api/school-icon/${encodedSchool}/512.png${vQs}`
      : '/pwa-512x512.png';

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

    upsertManifestLink(`/school-manifest.webmanifest?${manifestParams.toString()}`);
  } else {
    upsertHeadLink('icon', '/pwa-192x192.png', { type: 'image/png', sizes: '192x192' });
    upsertHeadLink('apple-touch-icon', '/apple-touch-icon.png', { sizes: '180x180' });
    upsertMetaTag('property', 'og:image', `${window.location.origin}/pwa-512x512.png`);
    upsertManifestLink('/manifest.webmanifest');
  }
}

export function getShortSchoolHomeLabel(schoolName: string): string {
  return buildShortSchoolName(schoolName);
}
