import React, { useState, useEffect } from 'react';
import {
  X,
  Clock,
  Upload,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  MapPin,
  Image as ImageIcon,
  SplitSquareHorizontal,
  Info,
  Smartphone,
  FileSearch,
  Loader2,
} from 'lucide-react';
import { format24hDateTime } from '../utils/storage';
import { PhotoExifMetadata } from '../types';
import { PhotoLocationMap } from './PhotoLocationMap';
import { getCachedPhotoSync, isPhotoRef, resolvePhotoSrc } from '../utils/photoStore';

export interface LightboxData {
  src: string;
  captureTime?: string | null;
  submitTime?: number | string | null;
  title?: string;
  lat?: number | null;
  lng?: number | null;
  accuracy?: number | null;
  distance?: number | null;
  classLat?: number | null;
  classLng?: number | null;
  classRadius?: number | null;
  isProxyPhoto?: boolean;
  photoMetadata?: PhotoExifMetadata | null;
}

interface LightboxModalProps {
  src: string | LightboxData | null;
  onClose: () => void;
}

export const LightboxModal: React.FC<LightboxModalProps> = ({ src, onClose }) => {
  const [viewMode, setViewMode] = useState<'split' | 'photo' | 'map'>('split');

  const rawImageSrc =
    typeof src === 'string'
      ? src
      : src && typeof src === 'object'
      ? src.src || ''
      : '';

  const [resolvedImageSrc, setResolvedImageSrc] = useState<string | null>(() =>
    getCachedPhotoSync(rawImageSrc)
  );
  const [isLoadingPhoto, setIsLoadingPhoto] = useState<boolean>(() =>
    Boolean(rawImageSrc && isPhotoRef(rawImageSrc) && !getCachedPhotoSync(rawImageSrc))
  );

  useEffect(() => {
    setViewMode('split');
  }, [src]);

  useEffect(() => {
    let cancelled = false;
    if (!rawImageSrc) {
      setResolvedImageSrc(null);
      setIsLoadingPhoto(false);
      return;
    }
    const immediate = getCachedPhotoSync(rawImageSrc);
    if (immediate) {
      setResolvedImageSrc(immediate);
      setIsLoadingPhoto(false);
      return;
    }
    if (!isPhotoRef(rawImageSrc)) {
      setResolvedImageSrc(rawImageSrc);
      setIsLoadingPhoto(false);
      return;
    }

    setResolvedImageSrc(null);
    setIsLoadingPhoto(true);
    void resolvePhotoSrc(rawImageSrc).then((url) => {
      if (cancelled) return;
      setResolvedImageSrc(url);
      setIsLoadingPhoto(false);
    });
    return () => {
      cancelled = true;
    };
  }, [rawImageSrc]);

  if (!src) return null;

  let imageSrc = rawImageSrc;
  let captureTimeStr: string | undefined = undefined;
  let submitTimeStr: string | undefined = undefined;
  let titleStr: string | undefined = undefined;
  let lat: number | null | undefined = undefined;
  let lng: number | null | undefined = undefined;
  let accuracy: number | null | undefined = undefined;
  let distance: number | null | undefined = undefined;
  let classLat: number | null | undefined = undefined;
  let classLng: number | null | undefined = undefined;
  let classRadius: number | null | undefined = undefined;
  let isProxyPhoto = false;
  let photoMeta: PhotoExifMetadata | null | undefined = undefined;

  if (typeof src === 'string') {
    imageSrc = src;
  } else if (src && typeof src === 'object') {
    imageSrc = src.src;
    captureTimeStr = src.captureTime || undefined;
    submitTimeStr = src.submitTime ? format24hDateTime(src.submitTime) : undefined;
    titleStr = src.title;
    lat = src.lat;
    lng = src.lng;
    accuracy = src.accuracy;
    distance = src.distance;
    classLat = src.classLat;
    classLng = src.classLng;
    classRadius = src.classRadius;
    isProxyPhoto = Boolean(src.isProxyPhoto);
    photoMeta = src.photoMetadata;
  }

  if (!imageSrc) return null;

  const hasDeviceLocation =
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    !isNaN(lat) &&
    !isNaN(lng) &&
    (lat !== 0 || lng !== 0);

  const hasExifLocation =
    typeof photoMeta?.exifLat === 'number' &&
    typeof photoMeta?.exifLng === 'number' &&
    !isNaN(photoMeta.exifLat) &&
    !isNaN(photoMeta.exifLng) &&
    (photoMeta.exifLat !== 0 || photoMeta.exifLng !== 0);

  const hasAnyLocation = hasDeviceLocation || hasExifLocation;
  const primaryLat = hasDeviceLocation ? lat! : photoMeta!.exifLat!;
  const primaryLng = hasDeviceLocation ? lng! : photoMeta!.exifLng!;

  const validityLevel = photoMeta?.validityLevel;
  const cameraDisplay = [photoMeta?.cameraMake, photoMeta?.cameraModel].filter(Boolean).join(' ');

  return (
    <div
      id="lightboxOverlay"
      className="fixed inset-0 bg-black/90 backdrop-blur-md flex items-center justify-center z-50 p-3 sm:p-4 cursor-zoom-out animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className={`relative w-full ${
          hasAnyLocation || photoMeta ? 'max-w-6xl' : 'max-w-4xl'
        } max-h-[94vh] flex flex-col bg-[#1B241F] border border-white/20 rounded-2xl p-3.5 sm:p-4 shadow-2xl cursor-default overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="w-full flex items-center justify-between gap-2 pb-3 mb-3 border-b border-white/10 text-white shrink-0 flex-wrap">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
            <h4 className="text-xs sm:text-sm font-bold text-emerald-300 truncate">
              {titleStr || 'Minh Chứng Ảnh & Hồ Sơ Trích Xuất EXIF Xác Thực'}
            </h4>
            {validityLevel === 'verified' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/50 text-emerald-200 text-[10px] font-bold shrink-0">
                <ShieldCheck className="w-3 h-3" />
                Ảnh hợp lệ cao
              </span>
            )}
            {validityLevel === 'warning' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/50 text-amber-200 text-[10px] font-bold shrink-0">
                <AlertTriangle className="w-3 h-3" />
                Cần đối chiếu EXIF
              </span>
            )}
            {validityLevel === 'suspicious' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-500/25 border border-red-400/60 text-red-200 text-[10px] font-bold shrink-0">
                <ShieldAlert className="w-3 h-3" />
                Nghi vấn không khớp
              </span>
            )}
            {!validityLevel && hasAnyLocation && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-500/20 border border-red-400/40 text-red-200 text-[10px] font-bold shrink-0">
                <MapPin className="w-3 h-3" />
                Có định vị GPS
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 ml-auto">
            {hasAnyLocation && (
              <div className="flex items-center bg-black/40 p-0.5 rounded-lg border border-white/15 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setViewMode('split')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors cursor-pointer ${
                    viewMode === 'split'
                      ? 'bg-emerald-600 text-white'
                      : 'text-white/70 hover:text-white'
                  }`}
                >
                  <SplitSquareHorizontal className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Ảnh & Bản đồ</span>
                  <span className="sm:hidden">Cả hai</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('photo')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors cursor-pointer ${
                    viewMode === 'photo'
                      ? 'bg-emerald-600 text-white'
                      : 'text-white/70 hover:text-white'
                  }`}
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>Chỉ ảnh</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('map')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md transition-colors cursor-pointer ${
                    viewMode === 'map'
                      ? 'bg-emerald-600 text-white'
                      : 'text-white/70 hover:text-white'
                  }`}
                >
                  <MapPin className="w-3.5 h-3.5" />
                  <span>Bản đồ</span>
                </button>
              </div>
            )}

            <button
              id="btnCloseLightbox"
              type="button"
              onClick={onClose}
              className="text-white/70 hover:text-white p-1 rounded-lg transition-colors cursor-pointer"
              title="Đóng"
            >
              <X className="w-6 h-6" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto pr-0.5 space-y-3">
          {/* Top Visual Area: Photo + Map */}
          {hasAnyLocation ? (
            <div
              className={`grid gap-3.5 items-start ${
                viewMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'
              }`}
            >
              {viewMode !== 'map' && (
                <div className="flex flex-col gap-2">
                  <div className="relative flex items-center justify-center overflow-hidden rounded-xl bg-black/50 border border-white/10 min-h-[240px] max-h-[56vh]">
                    {isLoadingPhoto ? (
                      <div className="flex flex-col items-center gap-2 py-12 text-emerald-200 text-xs font-semibold">
                        <Loader2 className="w-6 h-6 animate-spin" />
                        <span>Đang tải ảnh minh chứng...</span>
                      </div>
                    ) : resolvedImageSrc ? (
                      <img
                        src={resolvedImageSrc}
                        alt="Minh chứng"
                        className="max-w-full max-h-[54vh] object-contain rounded-lg shadow-2xl"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-2 py-12 text-slate-300 text-xs">
                        <ImageIcon className="w-6 h-6 opacity-60" />
                        <span>Không tải được ảnh minh chứng lúc này.</span>
                      </div>
                    )}
                    {viewMode === 'photo' && (
                      <button
                        type="button"
                        onClick={() => setViewMode('map')}
                        className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold shadow-lg cursor-pointer"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        <span>Xem đang ở đâu khi điểm danh</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {viewMode !== 'photo' && (
                <div className="bg-black/35 border border-white/15 rounded-xl p-3">
                  <PhotoLocationMap
                    lat={primaryLat}
                    lng={primaryLng}
                    accuracy={hasDeviceLocation ? accuracy : null}
                    distance={distance}
                    classLat={classLat}
                    classLng={classLng}
                    classRadius={classRadius}
                    exifLat={hasDeviceLocation ? photoMeta?.exifLat : null}
                    exifLng={hasDeviceLocation ? photoMeta?.exifLng : null}
                    exifAltitude={photoMeta?.exifAltitude}
                    exifDistanceToClass={photoMeta?.exifDistanceToClass}
                    exifVsDeviceDistance={photoMeta?.exifVsDeviceDistance}
                    captureTime={captureTimeStr ? format24hDateTime(captureTimeStr) : undefined}
                    submitTime={submitTimeStr}
                    heightClass={
                      viewMode === 'map'
                        ? 'h-[360px] sm:h-[440px]'
                        : 'h-[240px] sm:h-[300px]'
                    }
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2.5">
              <div className="relative flex items-center justify-center overflow-hidden min-h-[220px] min-w-[260px] max-h-[62vh] rounded-xl bg-black/50 border border-white/10">
                {isLoadingPhoto ? (
                  <div className="flex flex-col items-center gap-2 py-12 px-8 text-emerald-200 text-xs font-semibold">
                    <Loader2 className="w-6 h-6 animate-spin" />
                    <span>Đang tải ảnh minh chứng...</span>
                  </div>
                ) : resolvedImageSrc ? (
                  <img
                    src={resolvedImageSrc}
                    alt="Minh chứng"
                    className="max-w-[85vw] max-h-[60vh] object-contain rounded-lg shadow-2xl"
                  />
                ) : (
                  <div className="flex flex-col items-center gap-2 py-12 px-8 text-slate-300 text-xs">
                    <ImageIcon className="w-6 h-6 opacity-60" />
                    <span>Không tải được ảnh minh chứng lúc này.</span>
                  </div>
                )}
              </div>

              {isProxyPhoto && !photoMeta && (
                <div className="w-full p-2.5 rounded-xl bg-slate-800/80 border border-white/15 text-slate-200 text-xs flex items-start gap-2">
                  <Info className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold text-sky-200">
                      Ảnh điểm danh hộ cũ chưa lưu hồ sơ EXIF & tọa độ GPS chi tiết.
                    </span>
                    {distance != null && (
                      <span className="ml-1.5 font-mono text-emerald-300 font-bold">
                        (Khoảng cách ghi nhận: ~{Math.round(distance)}m)
                      </span>
                    )}
                    <p className="text-[11px] text-slate-300/80 mt-0.5">
                      Các ảnh BCS điểm danh hộ gửi mới từ bây giờ sẽ tự động trích xuất đầy đủ thông tin ảnh (thời gian, GPS ảnh, thiết bị, phần mềm) & đối chiếu tính hợp lệ ngay tại đây.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Full EXIF Forensic Audit Panel (khi có photoMetadata) */}
          {photoMeta ? (
            <div className="w-full rounded-xl border border-white/15 bg-black/35 p-3 space-y-2.5 text-xs text-slate-100">
              {/* Verdict Header */}
              <div
                className={`p-2.5 rounded-xl border flex flex-col gap-1.5 ${
                  validityLevel === 'suspicious'
                    ? 'bg-red-500/15 border-red-400/50 text-red-100'
                    : validityLevel === 'warning'
                    ? 'bg-amber-500/15 border-amber-400/45 text-amber-100'
                    : 'bg-emerald-500/15 border-emerald-400/45 text-emerald-100'
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 font-extrabold text-xs">
                    {validityLevel === 'suspicious' ? (
                      <ShieldAlert className="w-4 h-4 text-red-300 shrink-0" />
                    ) : validityLevel === 'warning' ? (
                      <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
                    ) : (
                      <ShieldCheck className="w-4 h-4 text-emerald-300 shrink-0" />
                    )}
                    <span>
                      {validityLevel === 'suspicious'
                        ? 'KẾT LUẬN ĐỐI CHIẾU: NGHI VẤN KHÔNG KHỚP — GVCN CẦN XÁC MINH KỸ'
                        : validityLevel === 'warning'
                        ? 'KẾT LUẬN ĐỐI CHIẾU: CẦN GVCN LƯU Ý & ĐỐI CHIẾU THÊM'
                        : 'KẾT LUẬN ĐỐI CHIẾU: ẢNH HỢP LỆ CAO (KHỚP EXIF, THỜI GIAN & GPS)'}
                    </span>
                  </div>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-black/30 border border-white/15">
                    EXIF gốc: {photoMeta.hasExif ? 'CÓ' : 'KHÔNG CÓ'}
                  </span>
                </div>

                {photoMeta.validityNotes && photoMeta.validityNotes.length > 0 && (
                  <ul className="space-y-0.5 pl-4 list-disc text-[11px] opacity-95">
                    {photoMeta.validityNotes.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                )}
              </div>

              {/* 3-Column Detailed Forensic Breakdown */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {/* Col 1: Thời gian */}
                <div className="p-2.5 rounded-xl bg-white/5 border border-white/10 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-300 uppercase tracking-wider">
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span>1. Thời gian chụp & gửi</span>
                  </div>
                  <div className="space-y-1 text-[11px]">
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">EXIF chụp gốc:</span>
                      <span className="font-mono font-bold text-amber-200 text-right">
                        {photoMeta.dateTimeOriginal || 'Không có trong EXIF'}
                      </span>
                    </div>
                    {photoMeta.dateTimeModified &&
                      photoMeta.dateTimeModified !== photoMeta.dateTimeOriginal && (
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-400">EXIF sửa/lưu:</span>
                          <span className="font-mono text-amber-200 text-right">
                            {photoMeta.dateTimeModified}
                          </span>
                        </div>
                      )}
                    {photoMeta.fileLastModified && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-400">Giờ tệp trên máy:</span>
                        <span className="font-mono text-slate-200 text-right">
                          {format24hDateTime(photoMeta.fileLastModified)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">Giờ gửi hệ thống:</span>
                      <span className="font-mono font-bold text-emerald-300 text-right">
                        {submitTimeStr || '—'}
                      </span>
                    </div>
                    {photoMeta.captureToSubmitDiffMin != null && (
                      <div className="flex justify-between gap-2 pt-1 border-t border-white/10">
                        <span className="text-slate-400">Độ trễ chụp → gửi:</span>
                        <span
                          className={`font-mono font-bold text-right ${
                            photoMeta.captureToSubmitDiffMin > 20 ||
                            photoMeta.captureToSubmitDiffMin < -5
                              ? 'text-amber-300'
                              : 'text-emerald-300'
                          }`}
                        >
                          {photoMeta.captureToSubmitDiffMin < 0
                            ? `Sớm hơn ${Math.abs(photoMeta.captureToSubmitDiffMin)} phút`
                            : `${photoMeta.captureToSubmitDiffMin} phút`}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Col 2: Vị trí GPS (Ảnh EXIF vs Thiết bị BCS) */}
                <div className="p-2.5 rounded-xl bg-white/5 border border-white/10 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-violet-300 uppercase tracking-wider">
                    <MapPin className="w-3.5 h-3.5 shrink-0" />
                    <span>2. Định vị GPS (EXIF ảnh vs Máy)</span>
                  </div>
                  <div className="space-y-1 text-[11px]">
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">GPS trong EXIF ảnh:</span>
                      <span
                        className={`font-mono font-bold text-right ${
                          hasExifLocation ? 'text-violet-200' : 'text-amber-300 font-sans'
                        }`}
                      >
                        {hasExifLocation
                          ? `${photoMeta.exifLat!.toFixed(5)}, ${photoMeta.exifLng!.toFixed(5)}`
                          : 'Không nhúng GPS'}
                      </span>
                    </div>
                    {photoMeta.exifDistanceToClass != null && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-400">Ảnh EXIF → tâm lớp:</span>
                        <span className="font-mono font-bold text-violet-200 text-right">
                          ~{photoMeta.exifDistanceToClass}m
                        </span>
                      </div>
                    )}
                    {photoMeta.exifVsDeviceDistance != null && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-400">Lệch EXIF ↔ máy BCS:</span>
                        <span className="font-mono font-bold text-violet-200 text-right">
                          ~{photoMeta.exifVsDeviceDistance}m
                        </span>
                      </div>
                    )}
                    {photoMeta.exifAltitude != null && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-400">Độ cao (EXIF):</span>
                        <span className="font-mono text-slate-200 text-right">
                          {photoMeta.exifAltitude}m
                        </span>
                      </div>
                    )}
                    {photoMeta.exifGpsTimestamp && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-400">Giờ vệ tinh GPS:</span>
                        <span className="font-mono text-slate-300 text-right">
                          {photoMeta.exifGpsTimestamp}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2 pt-1 border-t border-white/10">
                      <span className="text-slate-400">GPS máy BCS lúc gửi:</span>
                      <span className="font-mono font-bold text-emerald-300 text-right">
                        {hasDeviceLocation
                          ? `${lat!.toFixed(5)}, ${lng!.toFixed(5)}`
                          : '—'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Col 3: Thiết bị & Tệp ảnh gốc */}
                <div className="p-2.5 rounded-xl bg-white/5 border border-white/10 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-sky-300 uppercase tracking-wider">
                    <Smartphone className="w-3.5 h-3.5 shrink-0" />
                    <span>3. Thiết bị & Tệp ảnh gốc</span>
                  </div>
                  <div className="space-y-1 text-[11px]">
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">Thiết bị chụp:</span>
                      <span className="font-bold text-slate-100 text-right truncate max-w-[165px]" title={cameraDisplay || ''}>
                        {cameraDisplay || 'Không có trong EXIF'}
                      </span>
                    </div>
                    {photoMeta.lensModel && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-400">Ống kính:</span>
                        <span className="text-slate-200 text-right truncate max-w-[165px]" title={photoMeta.lensModel}>
                          {photoMeta.lensModel}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">Phần mềm/HĐH:</span>
                      <span
                        className={`text-right truncate max-w-[165px] ${
                          photoMeta.isEditedSoftware
                            ? 'text-red-300 font-extrabold'
                            : 'text-slate-200'
                        }`}
                        title={photoMeta.software || ''}
                      >
                        {photoMeta.software
                          ? `${photoMeta.isEditedSoftware ? '⚠️ ' : ''}${photoMeta.software}`
                          : '—'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-400">Độ phân giải gốc:</span>
                      <span className="font-mono text-slate-200 text-right">
                        {photoMeta.imageWidth && photoMeta.imageHeight
                          ? `${photoMeta.imageWidth}×${photoMeta.imageHeight} px`
                          : '—'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2 pt-1 border-t border-white/10">
                      <span className="text-slate-400 flex items-center gap-1">
                        <FileSearch className="w-3 h-3" />
                        Tệp gốc:
                      </span>
                      <span className="font-mono text-slate-300 text-right truncate max-w-[165px]" title={photoMeta.fileName || ''}>
                        {photoMeta.fileName || '—'}
                        {photoMeta.fileSizeKB ? ` (${photoMeta.fileSizeKB} KB)` : ''}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* Fallback Dual Timestamp Verification Overlay for non-EXIF / excuse photos */
            <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 rounded-xl bg-amber-500/15 border border-amber-400/40 text-amber-200 flex items-start gap-2">
                <Clock className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <div>
                  <span className="block text-[11px] font-bold text-amber-300 uppercase tracking-wider">
                    1. Giờ chụp ảnh (EXIF/Tệp):
                  </span>
                  <span className="font-mono font-extrabold text-sm text-amber-100">
                    {captureTimeStr ? format24hDateTime(captureTimeStr) : 'Chưa trích xuất'}
                  </span>
                  <p className="text-[10px] text-amber-200/70 mt-0.5">
                    Kiểm tra có đúng thời điểm đang có mặt tại lớp hay không.
                  </p>
                </div>
              </div>

              <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-400/40 text-emerald-200 flex items-start gap-2">
                <Upload className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
                <div>
                  <span className="block text-[11px] font-bold text-emerald-300 uppercase tracking-wider">
                    2. Giờ gửi lên hệ thống:
                  </span>
                  <span className="font-mono font-extrabold text-sm text-emerald-100">
                    {submitTimeStr ? format24hDateTime(submitTimeStr) : '—'}
                  </span>
                  <p className="text-[10px] text-emerald-200/70 mt-0.5">
                    Hệ thống đối chiếu khung giờ mở để tính đi muộn & thời hạn BGH.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        <p className="text-white/60 text-[11px] mt-2 text-center font-medium shrink-0">
          Bấm bất kỳ đâu bên ngoài hoặc dấu X để đóng
        </p>
      </div>
    </div>
  );
};
