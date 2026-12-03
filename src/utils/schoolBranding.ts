/**
 * Dynamic per-school home screen branding (favicon, iOS apple-touch-icon, Android Web App Manifest).
 * Ensures that when each school uploads its own logo, sharing / adding the app to a phone's
 * home screen displays that specific school's logo icon and short name.
 */

let currentManifestBlobUrl: string | null = null;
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
 * Render logo centered on a solid white square PNG canvas so iOS Safari and Android launchers
 * never clip emblems or render transparent regions as black.
 */
function renderLogoToSquarePng(
  img: HTMLImageElement,
  size: number,
  paddingRatio: number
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

  return canvas.toDataURL('image/png');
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
  const hasSchool = Boolean(schoolName && schoolName !== 'DEFAULT');
  const fullTitle = hasSchool ? `Điểm Danh GPS — ${schoolName}` : 'Điểm Danh GPS';
  const shortName = buildShortSchoolName(schoolName);
  const currentUrl = window.location.href;
  const origin = window.location.origin;

  const signature = `${schoolId}|${schoolName}|${schoolLogo ? schoolLogo.slice(0, 64) + schoolLogo.length : 'default'}|${currentUrl}`;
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
  let maskable512Href = `${origin}/pwa-maskable-512x512.png`;

  if (schoolLogo && schoolLogo.startsWith('data:image/')) {
    try {
      const img = await loadImage(schoolLogo);
      const renderedFavicon = renderLogoToSquarePng(img, 64, 0.05);
      const renderedApple = renderLogoToSquarePng(img, 180, 0.07);
      const rendered192 = renderLogoToSquarePng(img, 192, 0.07);
      const rendered512 = renderLogoToSquarePng(img, 512, 0.07);
      // 15% safe-zone margin on all sides for Android maskable icons
      const renderedMaskable = renderLogoToSquarePng(img, 512, 0.16);

      if (renderedFavicon) faviconHref = renderedFavicon;
      if (renderedApple) appleTouchHref = renderedApple;
      if (rendered192) icon192Href = rendered192;
      if (rendered512) icon512Href = rendered512;
      if (renderedMaskable) maskable512Href = renderedMaskable;
    } catch (err) {
      console.error('Failed to render custom school logo icon:', err);
    }
  }

  // 3. Apply favicon & iOS apple-touch-icon
  upsertHeadLink('icon', faviconHref, { type: 'image/png' });
  upsertHeadLink('apple-touch-icon', appleTouchHref, { sizes: '180x180' });

  // 4. Generate dynamic per-school Web App Manifest so Android Chrome installs with THIS school's logo & URL
  const manifestObj = {
    id: schoolId && schoolId !== 'default' ? `/?school=${encodeURIComponent(schoolId)}` : '/',
    name: fullTitle,
    short_name: shortName,
    description: hasSchool
      ? `Hệ thống điểm danh GPS của ${schoolName}`
      : 'Ứng dụng điểm danh lớp học hàng ngày theo định vị GPS.',
    start_url: currentUrl,
    scope: `${origin}/`,
    display: 'standalone',
    theme_color: '#1F3B32',
    background_color: '#EEF1E7',
    icons: [
      {
        src: icon192Href,
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: icon512Href,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: maskable512Href,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };

  try {
    const blob = new Blob([JSON.stringify(manifestObj)], {
      type: 'application/manifest+json',
    });
    const nextBlobUrl = URL.createObjectURL(blob);
    upsertHeadLink('manifest', nextBlobUrl);
    if (currentManifestBlobUrl) {
      URL.revokeObjectURL(currentManifestBlobUrl);
    }
    currentManifestBlobUrl = nextBlobUrl;
  } catch (err) {
    console.error('Failed to update dynamic web app manifest:', err);
  }
}

export function getShortSchoolHomeLabel(schoolName: string): string {
  return buildShortSchoolName(schoolName);
}
