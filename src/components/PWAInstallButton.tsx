import React, { useState } from 'react';
import { Smartphone, X, Share, MoreVertical, Download, CheckCircle2, RefreshCw, ExternalLink } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { getShortSchoolHomeLabel } from '../utils/schoolBranding';
import { getSchoolId, buildSchoolUrl, getSchoolFallbackLogoUrl } from '../utils/storage';
import { UserRole } from '../types';
import defaultLogoImg from '../assets/images/app-logo.jpg';

interface PWAInstallButtonProps {
  schoolName: string;
  schoolLogo: string;
  lockedRole?: UserRole | null;
  currentRole?: UserRole;
  currentLop?: string;
}

function getPinnedPortalLabel(lockedRole?: UserRole | null): string {
  switch (lockedRole) {
    case 'student':
      return 'Cổng Học Sinh (giữ nguyên đúng lớp & chức năng điểm danh)';
    case 'teacher':
      return 'Cổng Giáo Viên Chủ Nhiệm (giữ nguyên đúng trường & lớp)';
    case 'union':
      return 'Cổng Đoàn Trường (giữ nguyên toàn bộ chức năng giám sát)';
    case 'admin':
      return 'Cổng Quản Trị BGH (giữ nguyên toàn bộ chức năng quản trị)';
    default:
      return 'Toàn bộ cổng truy cập & chức năng của địa chỉ trường hiện tại';
  }
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  schoolName,
  schoolLogo,
  lockedRole,
  currentRole,
  currentLop,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showModal, setShowModal] = useState<boolean>(false);
  const [installSuccess, setInstallSuccess] = useState<boolean>(false);

  // Hide when already launched from home screen (standalone mode)
  if (isInstalled) {
    return null;
  }

  const hasCustomSchool = Boolean(schoolName && schoolName !== 'DEFAULT');
  const currentSchoolIdForFallback = typeof window !== 'undefined' ? getSchoolId() : 'default';
  const fallbackSchoolLogo = getSchoolFallbackLogoUrl(currentSchoolIdForFallback);
  const effectiveSchoolLogo = (schoolLogo && schoolLogo.trim()) || fallbackSchoolLogo;
  const hasCustomSchoolLogo = Boolean(effectiveSchoolLogo);
  const iconPreviewSrc = hasCustomSchoolLogo ? effectiveSchoolLogo : defaultLogoImg;
  const shortLabel = getShortSchoolHomeLabel(schoolName);
  const currentAddressPath =
    typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}`
      : '/';

  const ssrBranding =
    typeof window !== 'undefined'
      ? (
          window as unknown as {
            __INITIAL_SCHOOL_BRANDING__?: {
              schoolId?: string;
              hasCustomLogo?: boolean;
            };
          }
        ).__INITIAL_SCHOOL_BRANDING__
      : undefined;
  const currentSchoolId = typeof window !== 'undefined' ? getSchoolId() : 'default';
  const needsSsrRefreshForIcon =
    hasCustomSchool &&
    hasCustomSchoolLogo &&
    (ssrBranding?.schoolId !== currentSchoolId || !ssrBranding?.hasCustomLogo);

  const urlParams =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const urlRole = urlParams?.get('role')?.trim().toLowerCase() || '';
  const urlLop = urlParams?.get('lop')?.trim() || '';

  const effectiveRole = lockedRole || currentRole || 'student';
  const shouldPinSpecificClass =
    (effectiveRole === 'student' || effectiveRole === 'teacher') &&
    Boolean(currentLop && currentLop.trim()) &&
    urlLop !== currentLop.trim();
  const shouldPinRolePortal =
    !lockedRole && Boolean(currentRole && currentRole !== 'student');

  const canSwitchToExactPortalUrl =
    currentSchoolId !== 'default' &&
    (shouldPinRolePortal || (Boolean(urlRole) && shouldPinSpecificClass));

  const pinnedPortalTargetUrl = canSwitchToExactPortalUrl
    ? buildSchoolUrl(currentSchoolId, {
        role: effectiveRole,
        lop:
          effectiveRole === 'student' || effectiveRole === 'teacher'
            ? currentLop?.trim() || undefined
            : undefined,
      })
    : '';

  const pinnedPortalActionLabel =
    effectiveRole === 'admin'
      ? 'Mở riêng Cổng Quản Trị (BGH) để ghim thẳng khi cài'
      : effectiveRole === 'union'
      ? 'Mở riêng Cổng Đoàn Trường để ghim thẳng khi cài'
      : effectiveRole === 'teacher'
      ? currentLop
        ? `Ghim thẳng Cổng GVCN Lớp ${currentLop}`
        : 'Mở riêng Cổng Giáo Viên để ghim thẳng khi cài'
      : currentLop
      ? `Ghim thẳng Cổng Học Sinh Lớp ${currentLop}`
      : 'Ghim riêng cổng này';

  const handleNativeInstall = async () => {
    const accepted = await install();
    if (accepted) {
      setInstallSuccess(true);
      setTimeout(() => setShowModal(false), 1800);
    }
  };

  return (
    <>
      <button
        id="btnAddToHomeScreen"
        type="button"
        onClick={() => {
          setInstallSuccess(false);
          setShowModal(true);
        }}
        className="flex items-center gap-1.5 px-3.5 py-2 bg-[#E1EEE8] hover:bg-[#d2e6dc] text-[#1F3B32] border border-[#3E7C6B]/40 rounded-full font-bold text-xs sm:text-sm transition-colors cursor-pointer shadow-xs"
        title="Thêm ứng dụng ra màn hình chính điện thoại với biểu tượng Logo riêng của trường"
      >
        <Smartphone className="w-3.5 h-3.5 text-[#245346]" />
        <span className="hidden sm:inline">Lưu ra màn hình</span>
        <span className="sm:hidden">Cài app</span>
      </button>

      {showModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 z-[130]">
          <div className="bg-[#FBFAF5] border-[1.5px] border-[#1F3B32] rounded-2xl max-w-md w-full p-5 sm:p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#D7DCCB]">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#E1EEE8] text-[#1F3B32] flex items-center justify-center shrink-0">
                  <Smartphone className="w-4 h-4 text-[#3E7C6B]" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-extrabold text-[#1B241F]">
                    Thêm ra màn hình chính điện thoại
                  </h3>
                  <p className="text-[11px] text-[#5B6A61]">
                    Giữ nguyên toàn bộ giao diện, chức năng và Logo của địa chỉ này
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1.5 text-[#5B6A61] hover:text-[#1B241F] rounded-lg hover:bg-[#EEF1EC] cursor-pointer"
                title="Đóng"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Live Home Screen Icon Preview */}
            <div className="bg-[#1F3B32] rounded-2xl p-4 flex flex-col items-center justify-center gap-2 text-center shadow-inner">
              <span className="text-[10px] uppercase tracking-wider font-bold text-emerald-200/80">
                Biểu tượng hiển thị trên màn hình điện thoại
              </span>
              <div className="flex items-center justify-center py-1">
                <img
                  src={iconPreviewSrc}
                  alt={hasCustomSchoolLogo ? `Logo ${schoolName}` : 'Logo Hệ Thống'}
                  className={`h-16 w-auto max-w-[140px] object-contain drop-shadow-md ${
                    hasCustomSchoolLogo ? '' : 'rounded-xl'
                  }`}
                  onError={(e) => {
                    const el = e.currentTarget;
                    if (fallbackSchoolLogo && !el.dataset.fb) {
                      el.dataset.fb = '1';
                      el.src = fallbackSchoolLogo;
                    } else if (!el.dataset.sysFb) {
                      el.dataset.sysFb = '1';
                      el.src = defaultLogoImg;
                    }
                  }}
                />
              </div>
              <div className="text-xs font-bold text-white tracking-tight">
                {shortLabel}
              </div>
              <div
                className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                  hasCustomSchoolLogo
                    ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30'
                    : 'bg-amber-400/20 text-amber-200 border border-amber-300/30'
                }`}
              >
                {hasCustomSchoolLogo
                  ? `Logo riêng của ${schoolName}`
                  : hasCustomSchool
                  ? 'Đang dùng Logo Hệ Thống (Trường chưa tải Logo riêng)'
                  : 'Logo Hệ Thống (Mặc định)'}
              </div>
              <div className="text-[10px] text-white/80 leading-relaxed max-w-xs">
                {getPinnedPortalLabel(lockedRole)}
                <div className="font-mono text-[9px] text-emerald-200/80 mt-0.5 truncate">
                  {currentAddressPath}
                </div>
              </div>
            </div>

            {installSuccess ? (
              <div className="p-3 bg-[#E1EEE8] border border-[#3E7C6B]/40 rounded-xl text-xs font-bold text-[#245346] flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-[#3E7C6B]" />
                <span>Đã thêm ứng dụng ra màn hình chính thành công!</span>
              </div>
            ) : (
              <>
                {needsSsrRefreshForIcon && (
                  <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="w-full py-2.5 px-4 bg-[#3E7C6B] hover:bg-[#316456] text-white rounded-xl text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer shadow-xs transition-colors"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>Tải lại trang để nạp Logo trường trước khi cài</span>
                  </button>
                )}

                {canSwitchToExactPortalUrl && pinnedPortalTargetUrl && (
                  <button
                    type="button"
                    onClick={() => window.location.assign(pinnedPortalTargetUrl)}
                    className="w-full py-2.5 px-4 bg-[#E1EEE8] hover:bg-[#d2e6dc] text-[#1F3B32] border border-[#3E7C6B]/40 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-[#245346] shrink-0" />
                    <span>{pinnedPortalActionLabel}</span>
                  </button>
                )}

                {isInstallable && (
                  <button
                    type="button"
                    onClick={handleNativeInstall}
                    className="w-full py-2.5 px-4 bg-[#1F3B32] hover:bg-[#274A3E] text-[#F4F0E4] rounded-xl text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer shadow-xs transition-colors"
                  >
                    <Download className="w-4 h-4 text-emerald-300" />
                    <span>Cài ngay ra màn hình chính</span>
                  </button>
                )}

                <div className="space-y-2.5 text-xs text-[#1B241F]">
                  <div
                    className={`p-3 rounded-xl border space-y-1 ${
                      isIOS
                        ? 'bg-[#E1EEE8] border-[#3E7C6B]/40'
                        : 'bg-white border-[#D7DCCB]'
                    }`}
                  >
                    <div className="font-extrabold text-[#1F3B32] flex items-center gap-1.5">
                      <Share className="w-3.5 h-3.5 text-[#3E7C6B]" />
                      <span>Trên iPhone / iPad (Safari):</span>
                    </div>
                    <p className="text-[#5B6A61] leading-relaxed">
                      1. Mở link trường bằng <b>Safari</b> → Bấm nút <b>Chia sẻ</b> (biểu tượng ô vuông có mũi tên lên).
                      <br />
                      2. Kéo xuống chọn <b>&quot;Thêm vào Màn hình chính&quot;</b> → Bấm <b>Thêm</b>.
                    </p>
                  </div>

                  <div
                    className={`p-3 rounded-xl border space-y-1 ${
                      !isIOS && !isInstallable
                        ? 'bg-[#E1EEE8] border-[#3E7C6B]/40'
                        : 'bg-white border-[#D7DCCB]'
                    }`}
                  >
                    <div className="font-extrabold text-[#1F3B32] flex items-center gap-1.5">
                      <MoreVertical className="w-3.5 h-3.5 text-[#3E7C6B]" />
                      <span>Trên Android (Chrome):</span>
                    </div>
                    <p className="text-[#5B6A61] leading-relaxed">
                      1. Mở link trường bằng <b>Chrome</b> → Bấm dấu <b>3 chấm (⋮)</b> ở góc trên bên phải.
                      <br />
                      2. Chọn <b>&quot;Thêm vào màn hình chính&quot;</b> hoặc <b>&quot;Cài đặt ứng dụng&quot;</b> → Bấm <b>Thêm</b>.
                    </p>
                  </div>

                  <p className="text-[11px] text-[#5B6A61] bg-[#EEF1E7] border border-[#D7DCCB] rounded-xl px-3 py-2 leading-relaxed">
                    <b>Lưu ý:</b> Nếu trước đây đã lưu biểu tượng cũ từ bản trước, hãy xóa biểu tượng cũ rồi thêm lại từ Link/Mã QR hiện tại để nhận đúng Logo trường và vào thẳng trường không cần nhập lại link.
                  </p>
                </div>
              </>
            )}

            <button
              type="button"
              onClick={() => setShowModal(false)}
              className="w-full py-2 bg-[#EEF1EC] hover:bg-[#DCE1D8] text-[#1B241F] font-bold rounded-xl text-xs cursor-pointer transition-colors"
            >
              Đóng
            </button>
          </div>
        </div>
      )}
    </>
  );
};
