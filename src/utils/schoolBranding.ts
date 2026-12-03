/**
 * Dynamic per-school home screen branding (favicon, iOS apple-touch-icon, Web App Manifest).
 * Uses a self-contained data: URI manifest (instead of ephemeral blob: URLs) so both
 * Android Chrome and iOS Safari 17+ reliably preserve the school's ?school=... start_url
 * and custom school logo icon when added to the phone's Home Screen.
 */

let lastAppliedSignature = '';

function buildShortSchoolName(schoolName: string): string {
  const clean = (schoolName || '').trim();
  if (!clean || clean === 'DEFAULT') return 'Điểm Danh';
  // Strip common prefix "Trường " to keep home screen label concise
  const stripped = clean.replace(/^trường\s+/i, '').trim() || clean;
  if (stripped.length <= 12) return stripped;
  return stripped.slice(0, 12).trim();
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Render logo centered on a solid white square canvas so iOS Safari and Android launchers
 * never clip emblems or render transparent regions as black.
 */
function renderLogoToSquareImage(
  img: HTMLImageElement,
  size: number,
  paddingRatio: number,
  mimeType: 'image/png' | 'image/jpeg' = 'image/png',
  quality = 0.9
): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Solid white background for clean app icon appearance on iOS & Android
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, size, size);

  const maxDraw = Math.round(size * (1 - paddingRatio * 2));
  const natW = img.naturalWidth || img.width || maxDraw;
  const natH = img.naturalHeight || img.height || maxDraw;
  const scale = Math.min(maxDraw / natW, maxDraw / natH);
  const drawW = Math.round(natW * scale);
  const drawH = Math.round(natH * scale);
  const offsetX = Math.round((size - drawW) / 2);
  const offsetY = Math.round((size - drawH) / 2);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, offsetX, offsetY, drawW, drawH);

  return mimeType === 'image/jpeg'
    ? canvas.toDataURL('image/jpeg', quality)
    : canvas.toDataURL('image/png');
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

/**
 * Build a clean canonical start_url that explicitly preserves ?school=... (and optional ?role= & ?lop=).
 */
function buildCanonicalStartUrl(schoolId: string): { startUrl: string; manifestId: string } {
  const origin = window.location.origin;
  const currentParams = new URLSearchParams(window.location.search);
  const cleanParams = new URLSearchParams();

  if (schoolId && schoolId !== 'default') {
    cleanParams.set('school', schoolId);
  }

  const roleParam = currentParams.get('role')?.trim().toLowerCase();
  if (roleParam && ['student', 'teacher', 'admin', 'union'].includes(roleParam)) {
    cleanParams.set('role', roleParam);
  }

  const lopParam = currentParams.get('lop')?.trim();
  if (lopParam) {
    cleanParams.set('lop', lopParam);
  }

  const qs = cleanParams.toString();
  const relativePath = qs ? `/?${qs}` : '/';
  return {
    startUrl: `${origin}${relativePath}`,
    manifestId: relativePath,
  };
}

export async function applySchoolBrandingToDocument(params: {
  schoolId: string;
  schoolName: string;
  schoolLogo: string;
}): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const { schoolId, schoolName, schoolLogo } = params;
  const hasSchool = Boolean(schoolName && schoolName !== 'DEFAULT');
  const fullTitle = hasSchool ? `Điểm Danh GPS — ${schoolName}` : 'Điểm Danh GPS';
  const shortName = buildShortSchoolName(schoolName);
  const origin = window.location.origin;
  const { startUrl, manifestId } = buildCanonicalStartUrl(schoolId);

  const signature = `${schoolId}|${schoolName}|${
    schoolLogo ? schoolLogo.slice(0, 64) + schoolLogo.length : 'default'
  }|${startUrl}`;
  if (signature === lastAppliedSignature) return;
  lastAppliedSignature = signature;

  // 1. Update page title and app title meta tags
  document.title = fullTitle;
  upsertMetaTag('name', 'apple-mobile-web-app-title', shortName);
  upsertMetaTag('name', 'application-name', shortName);
  upsertMetaTag('property', 'og:title', fullTitle);

  // 2. Render PNG icons from the active school's custom logo (or use crisp default PNG assets)
  let faviconHref = `${origin}/pwa-192x192.png`;
  let appleTouchHref = `${origin}/apple-touch-icon.png`;
  let icon192Href = `${origin}/pwa-192x192.png`;
  let icon512Href = `${origin}/pwa-512x512.png`;
  let maskableHref = `${origin}/pwa-maskable-512x512.png`;
  let hasCustomRenderedIcons = false;
  let customIcon192Jpeg = '';
  let customMaskable192Png = '';

  if (schoolLogo && schoolLogo.startsWith('data:image/')) {
    try {
      const img = await loadImage(schoolLogo);
      const renderedFavicon = renderLogoToSquareImage(img, 64, 0.05, 'image/png');
      const renderedApple = renderLogoToSquareImage(img, 180, 0.07, 'image/png');
      const rendered192 = renderLogoToSquareImage(img, 192, 0.07, 'image/png');
      const rendered512 = renderLogoToSquareImage(img, 512, 0.07, 'image/png');
      const renderedMaskable192 = renderLogoToSquareImage(img, 192, 0.16, 'image/png');
      const renderedMaskable512 = renderLogoToSquareImage(img, 512, 0.16, 'image/png');
      customIcon192Jpeg = renderLogoToSquareImage(img, 192, 0.07, 'image/jpeg', 0.85);

      if (renderedFavicon) faviconHref = renderedFavicon;
      if (renderedApple) appleTouchHref = renderedApple;
      if (rendered192) {
        icon192Href = rendered192;
        hasCustomRenderedIcons = true;
      }
      if (rendered512) icon512Href = rendered512;
      if (renderedMaskable192) customMaskable192Png = renderedMaskable192;
      if (renderedMaskable512) maskableHref = renderedMaskable512;
    } catch (err) {
      console.error('Failed to render custom school logo icon:', err);
    }
  }

  // 3. Apply favicon & iOS apple-touch-icon
  upsertHeadLink('icon', faviconHref, { type: 'image/png' });
  upsertHeadLink('apple-touch-icon', appleTouchHref, { sizes: '180x180' });

  // 4. Generate self-contained data: URI Web App Manifest so both iOS Safari 17+ and Android Chrome
  //    preserve THIS school's ?school=... start_url and school logo on Home Screen launch.
  const buildManifestDataUri = (
    icons: Array<{ src: string; sizes: string; type: string; purpose: string }>
  ) => {
    const manifestObj = {
      id: manifestId,
      name: fullTitle,
      short_name: shortName,
      description: hasSchool
        ? `Hệ thống điểm danh GPS của ${schoolName}`
        : 'Ứng dụng điểm danh lớp học hàng ngày theo định vị GPS.',
      start_url: startUrl,
      scope: `${origin}/`,
      display: 'standalone',
      theme_color: '#1F3B32',
      background_color: '#EEF1E7',
      icons,
    };
    return `data:application/manifest+json;charset=utf-8,${encodeURIComponent(
      JSON.stringify(manifestObj)
    )}`;
  };

  try {
    let manifestHref = buildManifestDataUri([
      { src: icon192Href, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: icon512Href, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: maskableHref, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ]);

    // Keep data: URI well within mobile browser URL length limits (~75KB) so Safari/Chrome never drop it
    if (hasCustomRenderedIcons && manifestHref.length > 75000) {
      manifestHref = buildManifestDataUri([
        { src: icon192Href, sizes: '192x192', type: 'image/png', purpose: 'any' },
        {
          src: customMaskable192Png || icon192Href,
          sizes: '192x192',
          type: 'image/png',
          purpose: 'maskable',
        },
      ]);
    }

    if (hasCustomRenderedIcons && manifestHref.length > 75000 && customIcon192Jpeg) {
      manifestHref = buildManifestDataUri([
        { src: customIcon192Jpeg, sizes: '192x192', type: 'image/jpeg', purpose: 'any' },
        { src: customIcon192Jpeg, sizes: '192x192', type: 'image/jpeg', purpose: 'maskable' },
      ]);
    }

    replaceManifestLink(manifestHref);
  } catch (err) {
    console.error('Failed to update dynamic web app manifest:', err);
  }
}

export function getShortSchoolHomeLabel(schoolName: string): string {
  return buildShortSchoolName(schoolName);
}
