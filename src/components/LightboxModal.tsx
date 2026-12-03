import React, { useState, useEffect } from 'react';
import {
  X,
  Clock,
  Upload,
  ShieldCheck,
  MapPin,
  Image as ImageIcon,
  SplitSquareHorizontal,
  Info,
} from 'lucide-react';
import { format24hDateTime } from '../utils/storage';
import { PhotoLocationMap } from './PhotoLocationMap';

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
}

interface LightboxModalProps {
  src: string | LightboxData | null;
  onClose: () => void;
}

export const LightboxModal: React.FC<LightboxModalProps> = ({ src, onClose }) => {
  const [viewMode, setViewMode] = useState<'split' | 'photo' | 'map'>('split');

  useEffect(() => {
    setViewMode('split');
  }, [src]);

  if (!src) return null;

  let imageSrc = '';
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
  }

  if (!imageSrc) return null;

  const hasLocation =
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    !isNaN(lat) &&
    !isNaN(lng) &&
    (lat !== 0 || lng !== 0);

  return (
    <div
      id="lightboxOverlay"
      className="fixed inset-0 bg-black/90 backdrop-blur-md flex items-center justify-center z-50 p-3 sm:p-4 cursor-zoom-out animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className={`relative w-full ${
          hasLocation ? 'max-w-6xl' : 'max-w-4xl'
        } max-h-[94vh] flex flex-col bg-[#1B241F] border border-white/20 rounded-2xl p-3.5 sm:p-4 shadow-2xl cursor-default overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="w-full flex items-center justify-between gap-2 pb-3 mb-3 border-b border-white/10 text-white shrink-0 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
            <h4 className="text-xs sm:text-sm font-bold text-emerald-300 truncate">
              {titleStr || 'Minh Chứng Ảnh & Trích Xuất Ngày Giờ Xác Thực'}
            </h4>
            {hasLocation && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-500/20 border border-red-400/40 text-red-200 text-[10px] font-bold shrink-0">
                <MapPin className="w-3 h-3" />
                Có định vị GPS
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 ml-auto">
            {hasLocation && (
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
          {hasLocation ? (
            <div
              className={`grid gap-3.5 items-start ${
                viewMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'
              }`}
            >
              {viewMode !== 'map' && (
                <div className="flex flex-col gap-2">
                  <div className="relative flex items-center justify-center overflow-hidden rounded-xl bg-black/50 border border-white/10 min-h-[240px] max-h-[60vh]">
                    <img
                      src={imageSrc}
                      alt="Minh chứng"
                      className="max-w-full max-h-[58vh] object-contain rounded-lg shadow-2xl"
                    />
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
                    lat={lat!}
                    lng={lng!}
                    accuracy={accuracy}
                    distance={distance}
                    classLat={classLat}
                    classLng={classLng}
                    classRadius={classRadius}
                    captureTime={captureTimeStr ? format24hDateTime(captureTimeStr) : undefined}
                    submitTime={submitTimeStr}
                    heightClass={
                      viewMode === 'map'
                        ? 'h-[380px] sm:h-[460px]'
                        : 'h-[260px] sm:h-[320px]'
                    }
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2.5">
              <div className="relative flex items-center justify-center overflow-hidden max-h-[66vh] rounded-xl bg-black/50 border border-white/10">
                <img
                  src={imageSrc}
                  alt="Minh chứng"
                  className="max-w-[85vw] max-h-[64vh] object-contain rounded-lg shadow-2xl"
                />
              </div>

              {isProxyPhoto && (
                <div className="w-full p-2.5 rounded-xl bg-slate-800/80 border border-white/15 text-slate-200 text-xs flex items-start gap-2">
                  <Info className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold text-sky-200">
                      Ảnh điểm danh hộ cũ chưa lưu tọa độ GPS chi tiết.
                    </span>
                    {distance != null && (
                      <span className="ml-1.5 font-mono text-emerald-300 font-bold">
                        (Khoảng cách ghi nhận: ~{Math.round(distance)}m)
                      </span>
                    )}
                    <p className="text-[11px] text-slate-300/80 mt-0.5">
                      Các ảnh BCS điểm danh hộ gửi mới từ bây giờ sẽ tự động lưu tọa độ GPS & hiển thị bản đồ vị trí chính xác ngay tại đây khi bấm vào ảnh.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Dual Timestamp Verification Overlay (Mục 1 & Mục 2) */}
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
        </div>

        <p className="text-white/60 text-[11px] mt-2 text-center font-medium shrink-0">
          Bấm bất kỳ đâu bên ngoài hoặc dấu X để đóng
        </p>
      </div>
    </div>
  );
};
