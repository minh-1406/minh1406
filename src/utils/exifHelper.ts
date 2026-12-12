import { format24hDateTime, fmtDateVN, localDateKey, getDayData, haversine } from './storage';
import { PhotoExifMetadata } from '../types';

const EDITING_SOFTWARE_KEYWORDS = [
  'photoshop',
  'lightroom',
  'snapseed',
  'picsart',
  'canva',
  'meitu',
  'gimp',
  'pixlr',
  'fotor',
  'facetune',
  'remini',
  'capcut',
  'vsco',
  'polarr',
  'b612',
  'ulike',
  'beautyplus',
  'adobe',
  'pixelmator',
  'affinity',
];

interface ParsedTiffExif {
  hasExif: boolean;
  dateTimeOriginalRaw?: string | null;
  dateTimeDigitizedRaw?: string | null;
  dateTimeModifiedRaw?: string | null;
  cameraMake?: string | null;
  cameraModel?: string | null;
  lensModel?: string | null;
  software?: string | null;
  pixelX?: number | null;
  pixelY?: number | null;
  exifLat?: number | null;
  exifLng?: number | null;
  exifAltitude?: number | null;
  exifGpsTimestamp?: string | null;
}

/**
 * Pure TypeScript binary JPEG/TIFF EXIF parser (zero external strict-mode bugs).
 * Extracts DateTimeOriginal, DateTime, Camera Make/Model/Lens, Software, Dimensions,
 * and embedded GPSLatitude/GPSLongitude/GPSAltitude/GPSTimeStamp directly from the photo file.
 */
async function parseJpegExifFromBlob(file: Blob | File): Promise<ParsedTiffExif> {
  const empty: ParsedTiffExif = { hasExif: false };
  try {
    // Read first 256KB to handle large ICC/XMP headers before APP1 EXIF on modern phones
    const arrayBuffer = await file.slice(0, 262144).arrayBuffer();
    const view = new DataView(arrayBuffer);

    // Verify JPEG SOI (0xFFD8)
    if (view.byteLength < 4 || view.getUint16(0, false) !== 0xffd8) {
      return empty;
    }

    let offset = 2;
    const length = view.byteLength;

    while (offset < length - 4) {
      const marker = view.getUint16(offset, false);
      offset += 2;

      // APP1 marker (0xFFE1) contains EXIF
      if (marker === 0xffe1) {
        const segLength = view.getUint16(offset, false);
        const segPayloadStart = offset + 2;

        if (
          segPayloadStart + 6 <= length &&
          view.getUint32(segPayloadStart, false) === 0x45786966 &&
          view.getUint16(segPayloadStart + 4, false) === 0x0000
        ) {
          const tiffStart = segPayloadStart + 6;
          return parseTiffFullExif(view, tiffStart);
        }
        offset += segLength;
      } else if ((marker & 0xff00) === 0xff00 && marker !== 0xff00 && marker !== 0xffd9 && marker !== 0xffda) {
        const segLength = view.getUint16(offset, false);
        if (segLength < 2) break;
        offset += segLength;
      } else {
        break;
      }
    }
  } catch (e) {
    console.warn('Error reading EXIF binary:', e);
  }
  return empty;
}

function parseTiffFullExif(view: DataView, tiffStart: number): ParsedTiffExif {
  const result: ParsedTiffExif = { hasExif: false };
  try {
    if (tiffStart + 8 > view.byteLength) return result;

    // 'II' (0x4949) = Little Endian, 'MM' (0x4D4D) = Big Endian
    const endianTag = view.getUint16(tiffStart, false);
    const littleEndian = endianTag === 0x4949;
    if (!littleEndian && endianTag !== 0x4d4d) return result;

    // Check 42 magic number
    if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) return result;

    result.hasExif = true;

    const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);
    if (ifd0Offset < 8 || tiffStart + ifd0Offset + 2 > view.byteLength) {
      return result;
    }

    let exifSubIfdOffset: number | null = null;
    let gpsSubIfdOffset: number | null = null;

    // 1. Parse IFD0
    const ifd0Entries = view.getUint16(tiffStart + ifd0Offset, littleEndian);
    let entryPtr = tiffStart + ifd0Offset + 2;

    for (let i = 0; i < ifd0Entries; i++) {
      if (entryPtr + 12 > view.byteLength) break;
      const tag = view.getUint16(entryPtr, littleEndian);

      switch (tag) {
        case 0x010f: // Make
          result.cameraMake = readAsciiTag(view, entryPtr, tiffStart, littleEndian);
          break;
        case 0x0110: // Model
          result.cameraModel = readAsciiTag(view, entryPtr, tiffStart, littleEndian);
          break;
        case 0x0131: // Software
          result.software = readAsciiTag(view, entryPtr, tiffStart, littleEndian);
          break;
        case 0x0132: // DateTime
          result.dateTimeModifiedRaw = readAsciiTag(view, entryPtr, tiffStart, littleEndian);
          break;
        case 0x8769: // ExifIFDPointer
          exifSubIfdOffset = view.getUint32(entryPtr + 8, littleEndian);
          break;
        case 0x8825: // GPSInfoIFDPointer
          gpsSubIfdOffset = view.getUint32(entryPtr + 8, littleEndian);
          break;
      }
      entryPtr += 12;
    }

    // 2. Parse Exif SubIFD
    if (exifSubIfdOffset && tiffStart + exifSubIfdOffset + 2 <= view.byteLength) {
      const subEntries = view.getUint16(tiffStart + exifSubIfdOffset, littleEndian);
      let subPtr = tiffStart + exifSubIfdOffset + 2;

      for (let i = 0; i < subEntries; i++) {
        if (subPtr + 12 > view.byteLength) break;
        const tag = view.getUint16(subPtr, littleEndian);

        switch (tag) {
          case 0x9003: // DateTimeOriginal
            result.dateTimeOriginalRaw = readAsciiTag(view, subPtr, tiffStart, littleEndian);
            break;
          case 0x9004: // DateTimeDigitized
            result.dateTimeDigitizedRaw = readAsciiTag(view, subPtr, tiffStart, littleEndian);
            break;
          case 0xa002: // PixelXDimension
            result.pixelX = readShortOrLongTag(view, subPtr, littleEndian);
            break;
          case 0xa003: // PixelYDimension
            result.pixelY = readShortOrLongTag(view, subPtr, littleEndian);
            break;
          case 0xa434: // LensModel
            result.lensModel = readAsciiTag(view, subPtr, tiffStart, littleEndian);
            break;
        }
        subPtr += 12;
      }
    }

    // 3. Parse GPS SubIFD
    if (gpsSubIfdOffset && tiffStart + gpsSubIfdOffset + 2 <= view.byteLength) {
      const gpsEntries = view.getUint16(tiffStart + gpsSubIfdOffset, littleEndian);
      let gpsPtr = tiffStart + gpsSubIfdOffset + 2;

      let latRef: string | null = null;
      let latDms: number[] | null = null;
      let lngRef: string | null = null;
      let lngDms: number[] | null = null;
      let altRef = 0;
      let altVals: number[] | null = null;
      let gpsTimeVals: number[] | null = null;
      let gpsDateStr: string | null = null;

      for (let i = 0; i < gpsEntries; i++) {
        if (gpsPtr + 12 > view.byteLength) break;
        const tag = view.getUint16(gpsPtr, littleEndian);

        switch (tag) {
          case 0x0001: // GPSLatitudeRef
            latRef = readAsciiTag(view, gpsPtr, tiffStart, littleEndian);
            break;
          case 0x0002: // GPSLatitude
            latDms = readRationalArrayTag(view, gpsPtr, tiffStart, littleEndian);
            break;
          case 0x0003: // GPSLongitudeRef
            lngRef = readAsciiTag(view, gpsPtr, tiffStart, littleEndian);
            break;
          case 0x0004: // GPSLongitude
            lngDms = readRationalArrayTag(view, gpsPtr, tiffStart, littleEndian);
            break;
          case 0x0005: // GPSAltitudeRef
            altRef = view.getUint8(gpsPtr + 8);
            break;
          case 0x0006: // GPSAltitude
            altVals = readRationalArrayTag(view, gpsPtr, tiffStart, littleEndian);
            break;
          case 0x0007: // GPSTimeStamp
            gpsTimeVals = readRationalArrayTag(view, gpsPtr, tiffStart, littleEndian);
            break;
          case 0x001d: // GPSDateStamp
            gpsDateStr = readAsciiTag(view, gpsPtr, tiffStart, littleEndian);
            break;
        }
        gpsPtr += 12;
      }

      if (latDms && latDms.length >= 3 && lngDms && lngDms.length >= 3) {
        let decLat = latDms[0] + latDms[1] / 60 + latDms[2] / 3600;
        let decLng = lngDms[0] + lngDms[1] / 60 + lngDms[2] / 3600;
        if (latRef?.toUpperCase() === 'S') decLat = -Math.abs(decLat);
        if (lngRef?.toUpperCase() === 'W') decLng = -Math.abs(decLng);

        if (
          isFinite(decLat) &&
          isFinite(decLng) &&
          Math.abs(decLat) <= 90 &&
          Math.abs(decLng) <= 180 &&
          (decLat !== 0 || decLng !== 0)
        ) {
          result.exifLat = Number(decLat.toFixed(6));
          result.exifLng = Number(decLng.toFixed(6));
        }
      }

      if (altVals && altVals.length >= 1 && isFinite(altVals[0])) {
        const alt = altRef === 1 ? -Math.abs(altVals[0]) : altVals[0];
        result.exifAltitude = Math.round(alt * 10) / 10;
      }

      if (gpsDateStr || (gpsTimeVals && gpsTimeVals.length >= 3)) {
        const pad2 = (n: number) => String(Math.floor(n)).padStart(2, '0');
        const tStr =
          gpsTimeVals && gpsTimeVals.length >= 3
            ? `${pad2(gpsTimeVals[0])}:${pad2(gpsTimeVals[1])}:${pad2(gpsTimeVals[2])} UTC`
            : '';
        const dStr = gpsDateStr ? gpsDateStr.replace(/:/g, '-') : '';
        result.exifGpsTimestamp = [dStr, tStr].filter(Boolean).join(' ').trim() || null;
      }
    }

    return result;
  } catch (err) {
    console.warn('parseTiffFullExif error:', err);
    return result;
  }
}

function readAsciiTag(
  view: DataView,
  entryPtr: number,
  tiffStart: number,
  littleEndian: boolean
): string | null {
  try {
    const type = view.getUint16(entryPtr + 2, littleEndian);
    const count = view.getUint32(entryPtr + 4, littleEndian);

    if (type !== 2 || count < 1 || count > 256) return null;

    const valOffset =
      count <= 4 ? entryPtr + 8 : tiffStart + view.getUint32(entryPtr + 8, littleEndian);

    if (valOffset + count > view.byteLength) return null;

    let res = '';
    for (let c = 0; c < count; c++) {
      const charCode = view.getUint8(valOffset + c);
      if (charCode === 0) break;
      res += String.fromCharCode(charCode);
    }
    return res.trim() || null;
  } catch {
    return null;
  }
}

function readShortOrLongTag(
  view: DataView,
  entryPtr: number,
  littleEndian: boolean
): number | null {
  try {
    const type = view.getUint16(entryPtr + 2, littleEndian);
    if (type === 3) {
      return view.getUint16(entryPtr + 8, littleEndian);
    }
    if (type === 4) {
      return view.getUint32(entryPtr + 8, littleEndian);
    }
    return null;
  } catch {
    return null;
  }
}

function readRationalArrayTag(
  view: DataView,
  entryPtr: number,
  tiffStart: number,
  littleEndian: boolean
): number[] | null {
  try {
    const type = view.getUint16(entryPtr + 2, littleEndian);
    const count = view.getUint32(entryPtr + 4, littleEndian);
    // Type 5 = RATIONAL (2x uint32), Type 10 = SRATIONAL (2x int32)
    if ((type !== 5 && type !== 10) || count < 1 || count > 8) return null;

    const valOffset = tiffStart + view.getUint32(entryPtr + 8, littleEndian);
    if (valOffset + count * 8 > view.byteLength) return null;

    const values: number[] = [];
    for (let i = 0; i < count; i++) {
      const ptr = valOffset + i * 8;
      const num =
        type === 10 ? view.getInt32(ptr, littleEndian) : view.getUint32(ptr, littleEndian);
      const den =
        type === 10
          ? view.getInt32(ptr + 4, littleEndian)
          : view.getUint32(ptr + 4, littleEndian);
      values.push(den !== 0 ? num / den : 0);
    }
    return values;
  } catch {
    return null;
  }
}

function getImageNaturalDimensions(file: File): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    if (typeof URL === 'undefined' || typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const objUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const dims = {
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
      };
      URL.revokeObjectURL(objUrl);
      resolve(dims);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve(null);
    };
    img.src = objUrl;
  });
}

export function parseExifDateToMs(rawExif: string | null | undefined): number | null {
  if (!rawExif) return null;
  const m = rawExif.trim().match(/^(\d{4})[:/-](\d{2})[:/-](\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss] = m;
  const dt = new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(hh),
    Number(mm),
    Number(ss || 0)
  );
  const ms = dt.getTime();
  return isNaN(ms) ? null : ms;
}

/**
 * Extracts COMPLETE forensic metadata from an uploaded photo File:
 * EXIF timestamps, embedded EXIF GPS coordinates/altitude, Camera Make/Model/Lens,
 * Software editing detection, original pixel dimensions, and file info.
 */
export async function extractFullPhotoMetadata(file: File): Promise<PhotoExifMetadata> {
  const [parsed, dims] = await Promise.all([
    parseJpegExifFromBlob(file),
    getImageNaturalDimensions(file),
  ]);

  const rawCapture =
    parsed.dateTimeOriginalRaw || parsed.dateTimeDigitizedRaw || parsed.dateTimeModifiedRaw || null;
  const softwareStr = parsed.software || null;
  const isEditedSoftware = softwareStr
    ? EDITING_SOFTWARE_KEYWORDS.some((kw) => softwareStr.toLowerCase().includes(kw))
    : false;

  return {
    hasExif: parsed.hasExif,
    dateTimeOriginal: rawCapture ? format24hDateTime(rawCapture) : null,
    dateTimeOriginalRaw: rawCapture,
    dateTimeModified: parsed.dateTimeModifiedRaw
      ? format24hDateTime(parsed.dateTimeModifiedRaw)
      : null,
    fileLastModified: file.lastModified || null,
    exifLat: parsed.exifLat ?? null,
    exifLng: parsed.exifLng ?? null,
    exifAltitude: parsed.exifAltitude ?? null,
    exifGpsTimestamp: parsed.exifGpsTimestamp ?? null,
    cameraMake: parsed.cameraMake ?? null,
    cameraModel: parsed.cameraModel ?? null,
    lensModel: parsed.lensModel ?? null,
    software: softwareStr,
    isEditedSoftware,
    imageWidth: dims?.width ?? parsed.pixelX ?? null,
    imageHeight: dims?.height ?? parsed.pixelY ?? null,
    fileName: file.name || null,
    fileSizeKB: file.size ? Math.round((file.size / 1024) * 10) / 10 : null,
    fileType: file.type || null,
  };
}

/**
 * Cross-verifies photo EXIF metadata against submission time, BCS device GPS, and class geofence
 * so teachers / principals can immediately judge whether the proxy photo is genuine.
 */
export function evaluatePhotoValidity(
  baseMeta: PhotoExifMetadata,
  ctx: {
    submitTimeMs: number;
    deviceLat: number;
    deviceLng: number;
    deviceDistance: number;
    classLat: number;
    classLng: number;
    classRadius: number;
  }
): PhotoExifMetadata {
  const notes: string[] = [];
  let level: 'verified' | 'warning' | 'suspicious' = 'verified';

  const upgrade = (next: 'warning' | 'suspicious') => {
    if (next === 'suspicious') level = 'suspicious';
    else if (level === 'verified') level = 'warning';
  };

  // 1. Time comparison: EXIF capture vs submit time
  const captureMs =
    parseExifDateToMs(baseMeta.dateTimeOriginalRaw) ?? baseMeta.fileLastModified ?? null;
  let captureToSubmitDiffMin: number | null = null;
  if (captureMs != null) {
    captureToSubmitDiffMin = Math.round((ctx.submitTimeMs - captureMs) / 60000);
    if (captureToSubmitDiffMin < -10) {
      upgrade('suspicious');
      notes.push(
        `Giờ chụp trong ảnh sớm hơn giờ hệ thống ${Math.abs(captureToSubmitDiffMin)} phút (nghi vấn chỉnh đồng hồ máy).`
      );
    } else if (captureToSubmitDiffMin > 120) {
      upgrade('suspicious');
      notes.push(
        `Ảnh được chụp trước lúc gửi tới ${captureToSubmitDiffMin} phút (> 2 giờ) — cần kiểm tra kỹ tính thực tế.`
      );
    } else if (captureToSubmitDiffMin > 20) {
      upgrade('warning');
      notes.push(
        `Ảnh chụp cách lúc gửi ${captureToSubmitDiffMin} phút — GVCN lưu ý đối chiếu thời điểm có mặt.`
      );
    } else {
      notes.push(
        `Thời gian chụp khớp sát giờ gửi hệ thống (chênh ${Math.max(0, captureToSubmitDiffMin)} phút).`
      );
    }
  }

  // 2. EXIF presence & editing software check
  if (!baseMeta.hasExif) {
    upgrade('warning');
    notes.push(
      'Tệp ảnh không chứa tiêu đề EXIF gốc (thường gặp nếu ảnh tải qua Zalo/Messenger, ảnh chụp màn hình hoặc trình duyệt tự nén).'
    );
  } else {
    if (baseMeta.cameraMake || baseMeta.cameraModel) {
      const devName = [baseMeta.cameraMake, baseMeta.cameraModel].filter(Boolean).join(' ');
      notes.push(`Nhận diện thiết bị chụp gốc trong EXIF: ${devName}.`);
    } else {
      upgrade('warning');
      notes.push('Không tìm thấy tên hãng/dòng điện thoại chụp trong EXIF.');
    }
  }

  if (baseMeta.isEditedSoftware && baseMeta.software) {
    upgrade('suspicious');
    notes.push(`Phát hiện dấu hiệu phần mềm chỉnh sửa ảnh trong EXIF: "${baseMeta.software}".`);
  }

  // 3. Embedded EXIF GPS cross-verification vs Class Center & BCS Device GPS
  let exifDistanceToClass: number | null = null;
  let exifVsDeviceDistance: number | null = null;

  if (baseMeta.exifLat != null && baseMeta.exifLng != null) {
    if (ctx.classLat !== 0 || ctx.classLng !== 0) {
      exifDistanceToClass = Math.round(
        haversine(baseMeta.exifLat, baseMeta.exifLng, ctx.classLat, ctx.classLng)
      );
    }
    exifVsDeviceDistance = Math.round(
      haversine(baseMeta.exifLat, baseMeta.exifLng, ctx.deviceLat, ctx.deviceLng)
    );

    const allowedClassTol = (ctx.classRadius || 100) + 35;
    if (exifDistanceToClass != null && exifDistanceToClass > allowedClassTol) {
      upgrade('suspicious');
      notes.push(
        `Tọa độ GPS nhúng trong ảnh cách tâm lớp ~${exifDistanceToClass}m, VƯỢT phạm vi lớp (${ctx.classRadius}m)!`
      );
    } else if (exifDistanceToClass != null) {
      notes.push(
        `Tọa độ GPS nhúng trong ảnh hợp lệ (cách tâm lớp ~${exifDistanceToClass}m / cho phép ${ctx.classRadius}m).`
      );
    }

    const maxDeviceDrift = Math.max((ctx.classRadius || 100) + 50, 200);
    if (exifVsDeviceDistance > maxDeviceDrift) {
      upgrade('suspicious');
      notes.push(
        `Vị trí chụp trong EXIF ảnh lệch ~${exifVsDeviceDistance}m so với vị trí máy BCS lúc gửi (nghi vấn chụp ở nơi khác)!`
      );
    } else {
      notes.push(
        `Vị trí GPS trong ảnh khớp với GPS thiết bị BCS lúc gửi (lệch ~${exifVsDeviceDistance}m).`
      );
    }
  } else {
    upgrade('warning');
    notes.push(
      `Ảnh không nhúng tọa độ GPS trong EXIF (do máy ảnh tắt quyền Vị trí hoặc bị xóa khi gửi qua ứng dụng chat) — đang xác thực qua GPS trực tiếp của máy BCS (cách lớp ~${Math.round(
        ctx.deviceDistance
      )}m).`
    );
  }

  return {
    ...baseMeta,
    captureToSubmitDiffMin,
    exifDistanceToClass,
    exifVsDeviceDistance,
    validityLevel: level,
    validityNotes: notes,
  };
}

/**
 * Pure TypeScript helper to safely parse EXIF DateTimeOriginal / DateTime / DateTimeDigitized
 */
export async function getExifDateTimeFromBlob(file: Blob | File): Promise<string | null> {
  const parsed = await parseJpegExifFromBlob(file);
  return parsed.dateTimeOriginalRaw || parsed.dateTimeDigitizedRaw || parsed.dateTimeModifiedRaw || null;
}

/**
 * Safely extract EXIF photo capture time or fall back to file modified time.
 */
export async function getSafePhotoCaptureTime(file: File): Promise<string> {
  try {
    const rawExif = await getExifDateTimeFromBlob(file);
    if (rawExif) {
      return format24hDateTime(rawExif);
    }
  } catch (e) {
    console.warn('Could not read EXIF date:', e);
  }
  return format24hDateTime(file.lastModified);
}

/**
 * Anti-cheat date verification helper for student uploaded photo
 */
export async function verifyPhotoExifDateSafe(
  file: File
): Promise<{ isValid: boolean; photoDate: string; captureDateTime?: string; errorMsg?: string }> {
  try {
    const rawExif = await getExifDateTimeFromBlob(file);
    const today = localDateKey(); // "YYYY-MM-DD"
    const captureDateTime = rawExif ? format24hDateTime(rawExif) : format24hDateTime(file.lastModified);

    if (rawExif) {
      const parts = rawExif.split(' ')[0].split(':');
      if (parts.length === 3) {
        const photoDate = `${parts[0]}-${parts[1]}-${parts[2]}`;
        if (photoDate !== today) {
          return {
            isValid: false,
            photoDate,
            errorMsg: `Cảnh báo chống ảnh giả: Ảnh này được tạo vào ngày ${fmtDateVN(
              photoDate
            )}, không phải ngày hôm nay (${fmtDateVN(today)}). Hệ thống phát hiện đây là ảnh cũ từ thư viện!`,
          };
        }
        return { isValid: true, photoDate, captureDateTime };
      }
    }

    const fileDate = localDateKey(new Date(file.lastModified));
    if (fileDate !== today) {
      return {
        isValid: false,
        photoDate: fileDate,
        errorMsg: `Cảnh báo: Thời gian sửa file ảnh (${fmtDateVN(
          fileDate
        )}) không khớp với ngày hôm nay (${fmtDateVN(today)}). Vui lòng chụp ảnh mới trực tiếp tại lớp!`,
      };
    }

    return { isValid: true, photoDate: today, captureDateTime };
  } catch (err: any) {
    const today = localDateKey();
    return { isValid: true, photoDate: today, captureDateTime: format24hDateTime(file.lastModified) };
  }
}

/**
 * Generates a unique fingerprint for a base64 image or file content string
 * to detect photo reuse across students.
 */
export function getPhotoFingerprint(base64Str: string | null | undefined): string {
  if (!base64Str) return '';
  if (String(base64Str).startsWith('photo-ref://')) return '';
  const clean = String(base64Str).replace(/^data:image\/\w+;base64,/, '').trim();
  if (!clean) return '';
  const len = clean.length;
  if (len < 100) return clean;
  const s1 = clean.substring(0, 50);
  const s2 = clean.substring(Math.floor(len / 2) - 25, Math.floor(len / 2) + 25);
  const s3 = clean.substring(len - 50);
  return `${len}:${s1}:${s2}:${s3}`;
}

/**
 * Checks if the given photo base64 string has already been used by ANY OTHER student
 * in the same class on the specified date.
 */
export function checkDuplicatePhotoInClass(
  selectedLop: string,
  dateStr: string,
  targetStudentId: string,
  newPhotoBase64: string | null | undefined
): { isDuplicate: boolean; usedByStudentName?: string; usedByStudentId?: string } {
  if (!selectedLop || !newPhotoBase64 || !targetStudentId) return { isDuplicate: false };

  const newFp = getPhotoFingerprint(newPhotoBase64);
  if (!newFp) return { isDuplicate: false };

  const dayData = getDayData(selectedLop, dateStr);
  if (!dayData || !dayData.records) return { isDuplicate: false };

  const cleanTargetId = targetStudentId.trim().toLowerCase();

  for (const [sId, rec] of Object.entries(dayData.records)) {
    if (sId.trim().toLowerCase() === cleanTargetId) continue;

    const proxyFp = rec.proxyPhotoFingerprint || getPhotoFingerprint(rec.proxyPhoto);
    const excuseFp = rec.excusePhotoFingerprint || getPhotoFingerprint(rec.excusePhoto);
    const rawProxyFp = rec.proxyPhotoRawFingerprint || '';

    if (
      (proxyFp && proxyFp === newFp) ||
      (excuseFp && excuseFp === newFp) ||
      (rawProxyFp && rawProxyFp === newFp)
    ) {
      return {
        isDuplicate: true,
        usedByStudentId: sId,
        usedByStudentName: rec.name || sId,
      };
    }
  }

  return { isDuplicate: false };
}
