import React, { useState, useEffect, useRef } from 'react';
import {
  UserCheck,
  MapPin,
  FileText,
  Upload,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Clock,
  Navigation,
  History,
  ShieldAlert,
  Lock,
  RefreshCw,
} from 'lucide-react';
import {
  getLopList,
  getRoster,
  getEffectiveClassConfig,
  normalizeStudentIdInput,
  findExactStudentInRoster,
  getDayData,
  setDayData,
  sGet,
  sSet,
  haversine,
  getDeviceFingerprint,
  fileToCompressedDataURL,
  fmtTime,
  fmtDateVN,
  localDateKey,
  localTimeKey,
  addMinutesToTime,
  lopSlug,
  getMaxLateDays,
  isDateWithinLateWindow,
  calculateSupplementDeadline,
  getSchoolId,
  format24hDateTime,
  detectMockLocation,
  stampGpsWatermarkOnPhoto,
  getSchoolAttendanceStart,
  isBeforeSchoolAttendanceStart,
  getEffectiveLateMinutes,
  acquireConvergedGpsPosition,
  evaluateIndoorFriendlyGeofence,
  buildSessionDateKey,
  getEffectiveSessionConfig,
  isExtraShiftScheduledForDate,
  getExtraShiftSubjectForDate,
  getWeekdayLabel,
  getEffectiveExtraClusterRadius,
  getDeviceLabel,
} from '../utils/storage';
import { Student, DayData, AttendanceStatus, SpecialCheckinRule, PhotoExifMetadata } from '../types';
import {
  syncAtomicAttendanceUpdate,
  syncSaveSingleStudentRecord,
  syncStudentClassData,
  syncSchoolSecuritySettings,
  syncStudentTodayCheckin,
  syncStudentSelfCheckins,
  syncGetDayData,
  syncAppendClassLog,
  syncSavePendingDevice,
  syncVerifyStudentDevice,
  syncCommitStudentDeviceBinding,
  DeviceVerifyResult,
} from '../utils/firestoreSync';
import { ResolvedPhotoImg } from './ResolvedPhotoImg';
import {
  getSafePhotoCaptureTime,
  verifyPhotoExifDateSafe,
  checkDuplicatePhotoInClass,
  getPhotoFingerprint,
  extractFullPhotoMetadata,
  evaluatePhotoValidity,
} from '../utils/exifHelper';

interface StudentViewProps {
  selectedLop: string;
  lockedLop?: string;
  setSelectedLop: (lop: string) => void;
}

export const StudentView: React.FC<StudentViewProps> = ({
  selectedLop,
  lockedLop,
  setSelectedLop,
}) => {
  const [lopList, setLopList] = useState<string[]>([]);
  const [studentId, setStudentId] = useState<string>('');
  const [studentName, setStudentName] = useState<string>('');
  const [studentSessionMode, setStudentSessionMode] = useState<'main' | 'extra'>('main');
  const [excuseSessionMode, setExcuseSessionMode] = useState<'main' | 'extra'>('main');

  // Status message for check-in
  const [checkinStatus, setCheckinStatus] = useState<{
    type: 'wait' | 'ok' | 'flag' | 'err';
    msg: string;
  }>({
    type: 'wait',
    msg: 'Sẵn sàng. Ứng dụng sẽ xin quyền truy cập vị trí khi bạn bấm điểm danh.',
  });
  const [isCheckingIn, setIsCheckingIn] = useState<boolean>(false);
  const [isSyncingClassData, setIsSyncingClassData] = useState<boolean>(false);
  const [deviceChangePrompt, setDeviceChangePrompt] = useState<{
    lop: string;
    studentId: string;
    studentName: string;
    fingerprint: string;
    previousFingerprint: string;
    previousDeviceLabel?: string;
    boundAt?: number;
    sent?: boolean;
  } | null>(null);
  const [deviceChangeReason, setDeviceChangeReason] = useState<string>('');
  const [isSendingDeviceChange, setIsSendingDeviceChange] = useState<boolean>(false);
  const [liveDeviceCheck, setLiveDeviceCheck] = useState<DeviceVerifyResult | null>(null);
  const [isCheckingDevice, setIsCheckingDevice] = useState<boolean>(false);
  const [showDeviceChangeForm, setShowDeviceChangeForm] = useState<boolean>(false);

  // Excuse state
  const [excuseDate, setExcuseDate] = useState<string>(localDateKey());
  const [excuseDebtType, setExcuseDebtType] = useState<'has_paper' | 'owing_paper'>('has_paper');
  const [excuseReason, setExcuseReason] = useState<string>('');
  const [excusePhotoFile, setExcusePhotoFile] = useState<File | null>(null);
  const [excusePhotoPreview, setExcusePhotoPreview] = useState<string>('');
  const [excusePhotoCaptureTime, setExcusePhotoCaptureTime] = useState<string>('');
  const [excusePhotoSubmitTime, setExcusePhotoSubmitTime] = useState<string>('');
  const [isSendingExcuse, setIsSendingExcuse] = useState<boolean>(false);
  const [excuseStatus, setExcuseStatus] = useState<{
    type: 'wait' | 'ok' | 'err';
    msg: string;
  }>({
    type: 'wait',
    msg: 'Chưa gửi đơn nào.',
  });
  const excusePhotoInputRef = useRef<HTMLInputElement>(null);

  // Modal / action state for supplementing debt photo
  const [supplementModalDate, setSupplementModalDate] = useState<string | null>(null);
  const [supplementFile, setSupplementFile] = useState<File | null>(null);
  const [supplementPreview, setSupplementPreview] = useState<string>('');
  const [supplementCaptureTime, setSupplementCaptureTime] = useState<string>('');
  const [isSubmittingSupplement, setIsSubmittingSupplement] = useState<boolean>(false);
  const supplementInputRef = useRef<HTMLInputElement>(null);

  // Excuse History
  const [excuseHistory, setExcuseHistory] = useState<any[]>([]);
  const [isLoadingExcuseHistory, setIsLoadingExcuseHistory] = useState<boolean>(false);

  // EXIF Date Verification Helper for Anti-Cheat Photo
  const verifyPhotoExifDate = verifyPhotoExifDateSafe;

  // Monitor proxy attendance state (1 photo = 1 student)
  const [selectedProxyStudentId, setSelectedProxyStudentId] = useState<string>('');
  const [monitorPhotoFile, setMonitorPhotoFile] = useState<File | null>(null);
  const [monitorPhotoPreview, setMonitorPhotoPreview] = useState<string>('');
  const [monitorPhotoCaptureTime, setMonitorPhotoCaptureTime] = useState<string>('');
  const [monitorPhotoSubmitTime, setMonitorPhotoSubmitTime] = useState<string>('');
  const [monitorPhotoMeta, setMonitorPhotoMeta] = useState<PhotoExifMetadata | null>(null);
  const [monitorStatus, setMonitorStatus] = useState<{ type: 'wait' | 'ok' | 'err'; msg: string }>({
    type: 'wait',
    msg: 'Chưa chọn học sinh điểm danh hộ.',
  });
  const [isSubmittingMonitor, setIsSubmittingMonitor] = useState<boolean>(false);
  const [liveNowTime, setLiveNowTime] = useState<string>(() => localTimeKey());
  const monitorPhotoInputRef = useRef<HTMLInputElement>(null);

  // Tự động cập nhật đồng hồ mỗi 15 giây để khóa giao diện điểm danh hộ ngay khi hết giờ
  useEffect(() => {
    const timer = window.setInterval(() => {
      setLiveNowTime(localTimeKey());
    }, 15000);
    return () => window.clearInterval(timer);
  }, []);

  const checkMonitorAttendanceWindow = (
    lop: string,
    overrideNowTime?: string
  ): {
    allowed: boolean;
    isLateWindow: boolean;
    reason?: string;
    shortReason?: string;
    startTime?: string;
    endTime?: string;
    lateEndTime?: string;
    lateMinutes?: number;
  } => {
    const cfg = lop ? getEffectiveClassConfig(lop) : null;
    const effectiveMode: 'main' | 'extra' = cfg?.enableExtraShift ? studentSessionMode : 'main';
    if (!cfg || (effectiveMode === 'main' && cfg.lat === 0)) {
      return {
        allowed: false,
        isLateWindow: false,
        reason: 'Lớp này chưa được giáo viên cấu hình vị trí GPS. Không thể điểm danh hộ!',
        shortReason: 'Lớp chưa cấu hình GPS điểm danh',
      };
    }

    const sessionWin = getEffectiveSessionConfig(cfg, effectiveMode);
    const { startTime, endTime, lateMinutes, lateEndTime } = sessionWin;

    const today = localDateKey();
    const activeTodayKey = buildSessionDateKey(today, effectiveMode);
    const freshDay = getDayData(lop, activeTodayKey);
    if (freshDay.status === 'closed') {
      return {
        allowed: false,
        isLateWindow: false,
        reason: `Giáo viên đã đóng / khóa sổ điểm danh hôm nay (${sessionWin.sessionLabel}). Ban Cán Sự không thể tiếp tục điểm danh hộ!`,
        shortReason: 'Giáo viên đã đóng sổ điểm danh',
        startTime,
        endTime,
        lateEndTime,
        lateMinutes,
      };
    }

    const nowTime = overrideNowTime || localTimeKey();
    const startCfg = getSchoolAttendanceStart();

    if (isBeforeSchoolAttendanceStart(today, nowTime, startCfg)) {
      return {
        allowed: false,
        isLateWindow: false,
        reason: `Chưa đến ngày giờ BGH bắt đầu tính điểm danh toàn trường (từ ${startCfg.startTime} ngày ${fmtDateVN(startCfg.startDate)}). Ban Cán Sự chưa thể điểm danh hộ!`,
        shortReason: `Bắt đầu từ ${startCfg.startTime} ngày ${fmtDateVN(startCfg.startDate)}`,
        startTime,
        endTime,
        lateEndTime,
        lateMinutes,
      };
    }

    if (nowTime < startTime) {
      return {
        allowed: false,
        isLateWindow: false,
        reason: `Chưa đến giờ điểm danh ${sessionWin.sessionLabel} hôm nay (bắt đầu lúc ${startTime}). Ban Cán Sự chưa thể điểm danh hộ!`,
        shortReason: `Chưa đến giờ điểm danh (Mở lúc ${startTime})`,
        startTime,
        endTime,
        lateEndTime,
        lateMinutes,
      };
    }

    if (nowTime > lateEndTime) {
      const lateDetail =
        lateMinutes > 0
          ? `hạn cuối đi muộn +${lateMinutes} phút: ${lateEndTime}`
          : 'không áp dụng khung đi muộn';
      return {
        allowed: false,
        isLateWindow: false,
        reason: `Đã hết giờ điểm danh ${sessionWin.sessionLabel} hôm nay (kết thúc lúc ${endTime}, ${lateDetail}). Hệ thống đã khóa quyền điểm danh hộ của Ban Cán Sự!`,
        shortReason: `Đã hết giờ điểm danh (Khóa từ sau ${lateEndTime})`,
        startTime,
        endTime,
        lateEndTime,
        lateMinutes,
      };
    }

    return {
      allowed: true,
      isLateWindow: lateMinutes > 0 && nowTime > endTime,
      startTime,
      endTime,
      lateEndTime,
      lateMinutes,
    };
  };

  const rosterForMonitor = selectedLop ? getRoster(selectedLop) : [];
  const currentStudentRecord = findExactStudentInRoster(rosterForMonitor, studentId);
  const resolvedStudentId = currentStudentRecord?.id || normalizeStudentIdInput(studentId);
  const isCurrentStudentMonitor = Boolean(currentStudentRecord?.isMonitor);

  const handleMonitorPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const winCheck = checkMonitorAttendanceWindow(selectedLop);
    if (!winCheck.allowed) {
      setMonitorStatus({ type: 'err', msg: winCheck.reason || 'Đã hết giờ điểm danh!' });
      if (monitorPhotoInputRef.current) monitorPhotoInputRef.current.value = '';
      return;
    }

    setMonitorStatus({ type: 'wait', msg: 'Đang trích xuất đầy đủ thông tin EXIF ảnh (Thời gian, GPS ảnh, thiết bị chụp)...' });

    try {
      const [exifCheck, fullMeta] = await Promise.all([
        verifyPhotoExifDate(file),
        extractFullPhotoMetadata(file),
      ]);
      if (!exifCheck.isValid) {
        setMonitorStatus({ type: 'err', msg: exifCheck.errorMsg || 'Ảnh không hợp lệ!' });
        setMonitorPhotoFile(null);
        setMonitorPhotoPreview('');
        setMonitorPhotoCaptureTime('');
        setMonitorPhotoSubmitTime('');
        setMonitorPhotoMeta(null);
        return;
      }

      const compressed = await fileToCompressedDataURL(file);
      const capTime = fullMeta.dateTimeOriginal || exifCheck.captureDateTime || format24hDateTime(file.lastModified);
      const subTime = format24hDateTime(Date.now());

      setMonitorPhotoFile(file);
      setMonitorPhotoPreview(compressed);
      setMonitorPhotoCaptureTime(capTime);
      setMonitorPhotoSubmitTime(subTime);
      setMonitorPhotoMeta(fullMeta);

      const gpsNote =
        fullMeta.exifLat != null && fullMeta.exifLng != null
          ? ` • Có GPS nhúng trong ảnh (${fullMeta.exifLat.toFixed(5)}, ${fullMeta.exifLng.toFixed(5)})`
          : ' • Chưa có GPS trong EXIF ảnh (sẽ đối chiếu GPS máy BCS lúc gửi)';
      const camNote = [fullMeta.cameraMake, fullMeta.cameraModel].filter(Boolean).join(' ');

      setMonitorStatus({
        type: 'ok',
        msg: `Đã trích xuất thông tin ảnh! Giờ chụp: ${capTime}${camNote ? ` • Máy: ${camNote}` : ''}${gpsNote}`,
      });
    } catch (err: any) {
      setMonitorStatus({ type: 'err', msg: `Lỗi đọc EXIF ảnh: ${err?.message || err}` });
    } finally {
      if (monitorPhotoInputRef.current) monitorPhotoInputRef.current.value = '';
    }
  };

  const handleSubmitMonitorAttendance = async () => {
    if (!selectedLop || !resolvedStudentId) return;

    // Nếu điện thoại chưa kịp đồng bộ cấu hình lớp, thử tải trực tiếp từ máy chủ trước khi từ chối
    let cfg = getEffectiveClassConfig(selectedLop);
    if (!cfg || (!cfg.enableExtraShift && cfg.lat === 0)) {
      setMonitorStatus({ type: 'wait', msg: 'Đang đồng bộ cấu hình điểm danh mới nhất từ giáo viên...' });
      await Promise.all([
        syncStudentClassData(selectedLop, true),
        syncSchoolSecuritySettings(true),
      ]);
      cfg = getEffectiveClassConfig(selectedLop);
    }

    // Kiểm tra khung giờ & trạng thái khóa sổ ngay trước khi thao tác
    const preWinCheck = checkMonitorAttendanceWindow(selectedLop);
    if (!preWinCheck.allowed) {
      setMonitorStatus({ type: 'err', msg: preWinCheck.reason || 'Đã hết giờ điểm danh, không thể điểm danh hộ!' });
      return;
    }

    if (!selectedProxyStudentId) {
      setMonitorStatus({ type: 'err', msg: 'Vui lòng chọn 1 học sinh cần điểm danh hộ trong danh sách.' });
      return;
    }
    if (!monitorPhotoFile || !monitorPhotoPreview) {
      setMonitorStatus({ type: 'err', msg: 'Vui lòng chụp và tải lên ảnh minh chứng thực tế riêng cho học sinh này.' });
      return;
    }

    const effectiveMode: 'main' | 'extra' = cfg?.enableExtraShift ? studentSessionMode : 'main';
    const isExtraMode = effectiveMode === 'extra';
    if (!cfg || (!isExtraMode && cfg.lat === 0)) {
      setMonitorStatus({ type: 'err', msg: 'Lớp này chưa được giáo viên cấu hình vị trí GPS. Không thể điểm danh hộ!' });
      return;
    }

    if (!navigator.geolocation) {
      setMonitorStatus({ type: 'err', msg: 'Trình duyệt của bạn không hỗ trợ định vị GPS.' });
      return;
    }

    const exifCheck = await verifyPhotoExifDate(monitorPhotoFile);
    if (!exifCheck.isValid) {
      setMonitorStatus({ type: 'err', msg: exifCheck.errorMsg || 'Ảnh không hợp lệ để chống điểm danh giả!' });
      return;
    }

    setIsSubmittingMonitor(true);
    setMonitorStatus({
      type: 'wait',
      msg: isExtraMode
        ? 'Đang đo đa điểm GPS/Wi-Fi của Ban Cán Sự tại điểm học trái buổi (tự động đối chiếu cụm lớp)...'
        : 'Đang đo đa điểm GPS/Wi-Fi của Ban Cán Sự để xác thực phạm vi lớp học (khử nhiễu tường chắn & thời tiết)...',
    });

    try {
      const fix = await acquireConvergedGpsPosition({
        targetAccuracyMeters: 20,
        maxSamples: 5,
        maxWaitMs: 6500,
        ...(isExtraMode ? {} : { targetCenter: { lat: cfg.lat, lng: cfg.lng, radius: cfg.radius } }),
        onSample: (info) => {
          setMonitorStatus({
            type: 'wait',
            msg: `Đang hội tụ tín hiệu GPS của BCS (mẫu #${info.sampleIndex}/5 • sai số tốt nhất ±${info.bestAccuracy}m)...`,
          });
        },
      });

      const mockCheck = detectMockLocation(fix.rawPos);
      if (mockCheck.isMock) {
        setMonitorStatus({
          type: 'err',
          msg: `⚠️ Phát hiện giả lập GPS / Fake GPS (BCS): ${mockCheck.reason}. Điểm danh hộ bị từ chối!`,
        });
        setIsSubmittingMonitor(false);
        return;
      }

      const lat = fix.lat;
      const lng = fix.lng;
      const accuracy = fix.accuracy;
      const extraClusterRadius = getEffectiveExtraClusterRadius(cfg.radius);
      let distance: number | undefined = undefined;

      if (!isExtraMode) {
        const geofence = evaluateIndoorFriendlyGeofence({
          lat,
          lng,
          accuracy,
          classLat: cfg.lat,
          classLng: cfg.lng,
          classRadius: cfg.radius,
        });
        distance = geofence.rawDistance;

        if (!geofence.withinRadius) {
          setMonitorStatus({
            type: 'err',
            msg: `BCS đang ở cách vị trí lớp ${Math.round(distance)}m (sai số sóng ±${accuracy}m), nằm ngoài phạm vi cho phép (${cfg.radius}m). Điểm danh hộ bị từ chối!`,
          });
          setIsSubmittingMonitor(false);
          return;
        }
      }

      // Kiểm tra lại khung giờ & khóa sổ sau khi lấy xong GPS (tránh gửi vượt quá phút khóa)
      const postWinCheck = checkMonitorAttendanceWindow(selectedLop);
      if (!postWinCheck.allowed) {
        setMonitorStatus({
          type: 'err',
          msg: postWinCheck.reason || 'Đã hết giờ điểm danh hôm nay. Ban Cán Sự không thể tiếp tục điểm danh hộ!',
        });
        setIsSubmittingMonitor(false);
        return;
      }

      const today = localDateKey();
      const activeTodayKey = buildSessionDateKey(today, effectiveMode);
      const freshDay = getDayData(selectedLop, activeTodayKey);
      const targetStudent = rosterForMonitor.find(s => s.id === selectedProxyStudentId);
      const currentRec = freshDay.records[selectedProxyStudentId];

      if (currentRec && (currentRec.checkinSource === 'manual' || currentRec.lastUpdatedAction?.includes('GVCN'))) {
        setMonitorStatus({
          type: 'err',
          msg: `Giáo viên chủ nhiệm (GVCN) đã điểm danh cho học sinh ${targetStudent?.name} rồi. Ban Cán Sự không thể gửi ảnh điểm danh hộ nữa!`,
        });
        setIsSubmittingMonitor(false);
        return;
      }

      if (currentRec?.status === 'present' || currentRec?.status === 'late') {
        if (currentRec.checkinSource === 'gps') {
          setMonitorStatus({ type: 'err', msg: `Học sinh ${targetStudent?.name} đã tự điểm danh GPS có mặt ở buổi học này!` });
          setIsSubmittingMonitor(false);
          return;
        }
        setMonitorStatus({
          type: 'err',
          msg: `Học sinh ${targetStudent?.name} đã được điểm danh rồi. Ban Cán Sự không thể gửi thêm ảnh điểm danh hộ!`,
        });
        setIsSubmittingMonitor(false);
        return;
      }

      if (
        currentRec &&
        (currentRec.status === 'excused_pending' ||
          currentRec.status === 'excused_approved' ||
          currentRec.status === 'excused_rejected' ||
          currentRec.excuseReason)
      ) {
        setMonitorStatus({
          type: 'err',
          msg: `Học sinh ${targetStudent?.name} đã xin phép nghỉ ở buổi học này. Chỉ có trạng thái Vắng có phép hoặc Vắng không phép theo duyệt của GVCN, không thể điểm danh có mặt!`,
        });
        setIsSubmittingMonitor(false);
        return;
      }

      const dupCheck = checkDuplicatePhotoInClass(selectedLop, activeTodayKey, selectedProxyStudentId, monitorPhotoPreview);
      if (dupCheck.isDuplicate) {
        setMonitorStatus({
          type: 'err',
          msg: `Cảnh báo gian lận ảnh: Ảnh này đã được sử dụng cho học sinh ${dupCheck.usedByStudentName} (${dupCheck.usedByStudentId})! Mỗi ảnh chụp chỉ được dùng cho 1 học sinh duy nhất. Vui lòng chụp ảnh mới riêng cho học sinh này!`,
        });
        setIsSubmittingMonitor(false);
        return;
      }

      const submitNow = Date.now();
      const baseMeta = monitorPhotoMeta || (await extractFullPhotoMetadata(monitorPhotoFile));
      const capTime =
        monitorPhotoCaptureTime ||
        baseMeta.dateTimeOriginal ||
        format24hDateTime(exifCheck.captureDateTime || monitorPhotoFile.lastModified);
      const rawPhotoFp = getPhotoFingerprint(monitorPhotoPreview);

      // Đối chiếu chéo toàn bộ thông tin EXIF ảnh (thời gian, GPS trong ảnh, thiết bị, phần mềm) với GPS BCS & lớp
      const auditedPhotoMeta = evaluatePhotoValidity(baseMeta, {
        submitTimeMs: submitNow,
        deviceLat: lat,
        deviceLng: lng,
        deviceDistance: distance !== undefined ? Math.round(distance) : 0,
        classLat: isExtraMode ? lat : cfg.lat,
        classLng: isExtraMode ? lng : cfg.lng,
        classRadius: isExtraMode ? extraClusterRadius : cfg.radius,
      });

      // Đóng dấu tọa độ GPS + thời gian lên ảnh điểm danh hộ để xuất kèm định vị
      const stampedProxyPhoto = await stampGpsWatermarkOnPhoto(monitorPhotoPreview, {
        lat,
        lng,
        accuracy,
        ...(distance !== undefined ? { distance: Math.round(distance) } : {}),
        lop: selectedLop,
        timeText: format24hDateTime(submitNow),
      });

      const auditTag =
        auditedPhotoMeta.validityLevel === 'suspicious'
          ? ' ⚠️ NGHI VẤN EXIF/GPS ẢNH'
          : auditedPhotoMeta.validityLevel === 'verified'
          ? ' ✓ EXIF & GPS khớp'
          : ' • Lưu hồ sơ EXIF';

      const finalProxyStatus: AttendanceStatus = postWinCheck.isLateWindow ? 'late' : 'present';
      const statusLabel = finalProxyStatus === 'late' ? 'Đi muộn' : 'Có mặt';
      const distanceActionNote =
        isExtraMode || distance === undefined
          ? `Tự đối chiếu cụm lớp trái buổi (±${accuracy}m)`
          : `Cách lớp ~${Math.round(distance)}m`;

      const proxyRecord = {
        name: targetStudent?.name || selectedProxyStudentId,
        status: finalProxyStatus,
        checkinSource: 'monitor_proxy' as const,
        checkinTime: submitNow,
        ...(distance !== undefined ? { distance: Math.round(distance) } : {}),
        checkinLat: lat,
        checkinLng: lng,
        checkinAccuracy: accuracy,
        proxyLat: lat,
        proxyLng: lng,
        proxyAccuracy: accuracy,
        proxyClassLat: isExtraMode ? lat : cfg.lat,
        proxyClassLng: isExtraMode ? lng : cfg.lng,
        proxyClassRadius: isExtraMode ? extraClusterRadius : cfg.radius,
        proxyPhotoRawFingerprint: rawPhotoFp,
        proxyPhotoMetadata: auditedPhotoMeta,
        proxyPhoto: stampedProxyPhoto,
        proxyPhotoCaptureTime: capTime,
        excusePhoto: stampedProxyPhoto,
        excusePhotoCaptureTime: capTime,
        excuseSubmittedAt: submitNow,
        lastUpdatedByTeacherAt: submitNow,
        lastUpdatedAction: `BCS điểm danh hộ (${targetStudent?.name}) - Hệ thống ghi nhận ${statusLabel} (GPS: ${lat.toFixed(5)}, ${lng.toFixed(5)} • ${distanceActionNote}${auditTag})`,
      };

      const txRes = await syncAtomicAttendanceUpdate({
        lop: selectedLop,
        date: activeTodayKey,
        studentId: selectedProxyStudentId,
        mode: 'monitor_proxy',
        record: proxyRecord,
      });

      if (!txRes.ok) {
        setMonitorStatus({
          type: 'err',
          msg: txRes.message || `Không thể gửi điểm danh hộ cho ${targetStudent?.name}.`,
        });
        setIsSubmittingMonitor(false);
        return;
      }

      setMonitorStatus({
        type: 'ok',
        msg: `Đã điểm danh hộ thành công cho ${targetStudent?.name} (${selectedProxyStudentId})! Hệ thống đã ghi nhận ngay trạng thái ${statusLabel.toUpperCase()} kèm thông tin EXIF & định vị GPS (${lat.toFixed(5)}, ${lng.toFixed(5)} • ${distanceActionNote}).`,
      });

      setMonitorPhotoFile(null);
      setMonitorPhotoPreview('');
      setMonitorPhotoCaptureTime('');
      setMonitorPhotoSubmitTime('');
      setMonitorPhotoMeta(null);
      setSelectedProxyStudentId('');
    } catch (err: any) {
      setMonitorStatus({
        type: 'err',
        msg: `Không lấy được vị trí GPS của BCS: ${err?.message || err}. Hãy cấp quyền vị trí cho trình duyệt và thử lại.`,
      });
    } finally {
      setIsSubmittingMonitor(false);
    }
  };

  // Class window info
  const [windowInfo, setWindowInfo] = useState<string>(
    'Chọn lớp và mã số học sinh ở trên để xem khung giờ điểm danh.'
  );

  // Tự động chọn ca Trái buổi / Học thêm nếu ca chính khóa đã kết thúc và hôm nay lớp có lịch học trái buổi
  useEffect(() => {
    if (!selectedLop) return;
    const cfg = getEffectiveClassConfig(selectedLop);
    if (!cfg || !cfg.enableExtraShift) {
      setStudentSessionMode('main');
      setExcuseSessionMode('main');
      return;
    }
    const today = localDateKey();
    const nowTime = localTimeKey();
    const mainWin = getEffectiveSessionConfig(cfg, 'main');
    if (isExtraShiftScheduledForDate(cfg, today) && nowTime > mainWin.lateEndTime) {
      setStudentSessionMode('extra');
      setExcuseSessionMode('extra');
    } else {
      setStudentSessionMode('main');
      setExcuseSessionMode('main');
    }
  }, [selectedLop]);

  useEffect(() => {
    const list = getLopList();
    setLopList(list);
    if (!lockedLop && list.length > 0 && (!selectedLop || !list.includes(selectedLop))) {
      setSelectedLop(list[0]);
    }

    const handleStorageUpdate = () => {
      const freshList = getLopList();
      setLopList(freshList);
      if (!lockedLop && freshList.length > 0 && (!selectedLop || !freshList.includes(selectedLop))) {
        setSelectedLop(freshList[0]);
      }
      updateInfoAndMatchStudent();
    };

    window.addEventListener('app_storage_updated', handleStorageUpdate);
    window.addEventListener('storage', handleStorageUpdate);
    return () => {
      window.removeEventListener('app_storage_updated', handleStorageUpdate);
      window.removeEventListener('storage', handleStorageUpdate);
    };
  }, [selectedLop, lockedLop, studentId, studentSessionMode]);

  // Update window info & auto-match student name strictly
  const updateInfoAndMatchStudent = (syncingOverride?: boolean) => {
    const syncing = syncingOverride ?? isSyncingClassData;
    if (!selectedLop) {
      setWindowInfo(
        'Chọn lớp và mã số học sinh ở trên để xem khung giờ điểm danh.'
      );
      setStudentName('');
      setExcuseHistory([]);
      return;
    }

    const cfg = getEffectiveClassConfig(selectedLop);
    const startCfg = getSchoolAttendanceStart();
    const startNotice =
      startCfg.enabled && startCfg.startDate
        ? ` Toàn trường bắt đầu tính điểm danh từ ${startCfg.startTime} ngày ${fmtDateVN(startCfg.startDate)}.`
        : '';

    if (!cfg) {
      setWindowInfo(
        syncing
          ? `Đang tải cấu hình điểm danh mới nhất của lớp ${selectedLop} từ giáo viên...`
          : 'Lớp này chưa được giáo viên cấu hình vị trí & khung giờ điểm danh.' + startNotice
      );
    } else {
      const effectiveMode: 'main' | 'extra' = cfg.enableExtraShift ? studentSessionMode : 'main';
      const sessionWin = getEffectiveSessionConfig(cfg, effectiveMode);
      const today = localDateKey();
      const subjectToday = effectiveMode === 'extra' ? getExtraShiftSubjectForDate(cfg, today) : '';
      const modeTitle =
        effectiveMode === 'extra'
          ? ` [Trái buổi / Học thêm: ${subjectToday}]`
          : cfg.shift === 'afternoon'
          ? ' (Chính khóa - Ca chiều)'
          : cfg.shift === 'morning'
          ? ' (Chính khóa - Ca sáng)'
          : ' (Chính khóa)';

      const lateSegment =
        sessionWin.lateMinutes > 0
          ? `Điểm danh muộn: ${sessionWin.endTime} – ${sessionWin.lateEndTime} (+${sessionWin.lateMinutes} phút). Quá ${sessionWin.lateEndTime}`
          : `Không áp dụng khung đi muộn. Quá ${sessionWin.endTime}`;

      if (effectiveMode === 'extra') {
        const extraClusterRadius = getEffectiveExtraClusterRadius(cfg.radius);
        setWindowInfo(
          `Khung giờ điểm danh đúng giờ${modeTitle}: ${sessionWin.startTime} – ${sessionWin.endTime}. ${lateSegment} tự động xác nhận Vắng không phép. Học xa trường vẫn bấm 1 chạm bình thường — hệ thống tự động đối chiếu GPS theo cụm vị trí cả lớp (bán kính ${extraClusterRadius}m) và báo động nếu đứng từ xa.${startNotice}`
        );
      } else if (cfg.lat === 0) {
        setWindowInfo(
          syncing
            ? `Đang đồng bộ vị trí GPS phòng học của lớp ${selectedLop} từ giáo viên...`
            : `Khung giờ điểm danh${modeTitle}: ${sessionWin.startTime} – ${sessionWin.endTime}. Giáo viên chủ nhiệm chưa thiết lập vị trí GPS phòng học nên chưa thể tự điểm danh GPS.${startNotice}`
        );
      } else {
        setWindowInfo(
          `Khung giờ điểm danh đúng giờ${modeTitle}: ${sessionWin.startTime} – ${sessionWin.endTime}. ${lateSegment} tự động xác nhận Vắng không phép. Bán kính GPS ${cfg.radius}m áp dụng khi Học sinh tự điểm danh.${startNotice}`
        );
      }
    }

    const cleanInputId = normalizeStudentIdInput(studentId);
    if (cleanInputId) {
      const roster = getRoster(selectedLop);
      const match = findExactStudentInRoster(roster, cleanInputId);
      if (match) {
        setStudentName(match.name);
        loadExcuseHistory(match.id);
      } else {
        // Quan trọng: Xóa ngay họ tên cũ nếu mã số không khớp chính xác (tránh nhảy nhầm hoặc giữ tên bạn khác)
        if (roster.length > 0) {
          setStudentName('');
        }
        loadExcuseHistory(cleanInputId);
      }
    } else {
      setStudentName('');
      setExcuseHistory([]);
    }
  };

  const loadExcuseHistory = (overrideId?: string) => {
    const cleanId = normalizeStudentIdInput(overrideId ?? resolvedStudentId);
    if (!selectedLop || !cleanId) {
      setExcuseHistory([]);
      return;
    }
    
    const slug = lopSlug(selectedLop);
    const prefix = `sc_${getSchoolId()}:day:${slug}:`;
    const history: any[] = [];
    
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        const dateStr = k.replace(prefix, '');
        const raw = localStorage.getItem(k);
        if (raw) {
          try {
            const dayData = JSON.parse(raw);
            const record = dayData.records[cleanId];
            if (record && ['excused_pending', 'excused_approved', 'excused_rejected'].includes(record.status)) {
              history.push({
                date: dateStr,
                status: record.status,
                reason: record.excuseReason || '',
                submittedAt: record.excuseSubmittedAt || 0,
                excuseDebtType: record.excuseDebtType || (record.excusePhoto ? 'has_paper' : 'owing_paper'),
                debtSupplementDeadline: record.debtSupplementDeadline || calculateSupplementDeadline(dateStr, getMaxLateDays()),
                excusePhoto: record.excusePhoto || null,
                excusePhotoCaptureTime: record.excusePhotoCaptureTime || null,
                lastUpdatedAction: record.lastUpdatedAction || '',
              });
            }
          } catch (e) {}
        }
      }
    }
    
    history.sort((a, b) => b.date.localeCompare(a.date));
    setExcuseHistory(history);
  };

  useEffect(() => {
    updateInfoAndMatchStudent();
    setDeviceChangePrompt(null);
    setDeviceChangeReason('');
  }, [selectedLop, studentId, studentSessionMode, isSyncingClassData]);

  useEffect(() => {
    if (!selectedLop) return;
    // Khi đổi lớp, xóa ngay họ tên cũ để tránh mang tên học sinh lớp trước sang lớp mới
    setStudentName('');
    let cancelled = false;
    setIsSyncingClassData(true);
    syncStudentClassData(selectedLop).finally(() => {
      if (!cancelled) {
        setIsSyncingClassData(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedLop]);

  useEffect(() => {
    const cleanId = resolvedStudentId;
    if (!selectedLop || !cleanId || (rosterForMonitor.length > 0 && !currentStudentRecord)) {
      setLiveDeviceCheck(null);
      setShowDeviceChangeForm(false);
      return;
    }
    let cancelled = false;
    setIsCheckingDevice(true);
    const timer = setTimeout(async () => {
      void syncStudentTodayCheckin(selectedLop, cleanId).then(() => {
        if (!cancelled) updateInfoAndMatchStudent();
      });
      if (isCurrentStudentMonitor) {
        const cfg = getEffectiveClassConfig(selectedLop);
        const today = localDateKey();
        syncGetDayData(selectedLop, today);
        if (cfg?.enableExtraShift) {
          syncGetDayData(selectedLop, buildSessionDateKey(today, 'extra'));
        }
      }
      try {
        const fp = getDeviceFingerprint();
        const res = await syncVerifyStudentDevice({
          lop: selectedLop,
          studentId: cleanId,
          fingerprint: fp,
        });
        if (cancelled) return;
        setLiveDeviceCheck(res);
        if (res.status === 'student_bound_other_device') {
          const roster = getRoster(selectedLop);
          const match = findExactStudentInRoster(roster, cleanId);
          const resolvedName = match?.name || studentName.trim() || cleanId;
          setDeviceChangePrompt((prev) =>
            prev &&
            prev.lop === selectedLop &&
            prev.studentId.toLowerCase() === cleanId.toLowerCase() &&
            prev.fingerprint === fp
              ? prev
              : {
                  lop: selectedLop,
                  studentId: cleanId,
                  studentName: resolvedName,
                  fingerprint: fp,
                  previousFingerprint: res.existingBinding.fingerprint,
                  previousDeviceLabel:
                    res.existingBinding.deviceLabel || 'Thiết bị gốc đã đăng ký',
                  boundAt: res.existingBinding.boundAt,
                  sent: false,
                }
          );
        }
      } finally {
        if (!cancelled) setIsCheckingDevice(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selectedLop, resolvedStudentId, isCurrentStudentMonitor, rosterForMonitor.length, Boolean(currentStudentRecord)]);

  const handleRequestDeviceChange = async () => {
    const roster = selectedLop ? getRoster(selectedLop) : [];
    const matched = findExactStudentInRoster(roster, studentId);
    const cleanId = matched?.id || normalizeStudentIdInput(studentId);
    if (!selectedLop || !cleanId || isSendingDeviceChange) return;
    if (roster.length > 0 && !matched) {
      setCheckinStatus({
        type: 'err',
        msg: `Mã số "${normalizeStudentIdInput(studentId)}" không có trong danh sách lớp ${selectedLop}. Vui lòng kiểm tra lại đúng mã số của bạn.`,
      });
      return;
    }
    const fp = getDeviceFingerprint();
    const targetPrompt = deviceChangePrompt || {
      lop: selectedLop,
      studentId: cleanId,
      studentName: matched?.name || studentName.trim() || cleanId,
      fingerprint: fp,
      previousFingerprint:
        liveDeviceCheck?.status === 'student_bound_other_device'
          ? liveDeviceCheck.existingBinding.fingerprint
          : '',
      previousDeviceLabel:
        liveDeviceCheck?.status === 'student_bound_other_device'
          ? liveDeviceCheck.existingBinding.deviceLabel
          : undefined,
      boundAt:
        liveDeviceCheck?.status === 'student_bound_other_device'
          ? liveDeviceCheck.existingBinding.boundAt
          : undefined,
      sent: false,
    };
    if (targetPrompt.sent) return;
    setIsSendingDeviceChange(true);
    try {
      const reqId = `${lopSlug(targetPrompt.lop)}_${targetPrompt.studentId
        .trim()
        .toLowerCase()}_${targetPrompt.fingerprint}`;
      await syncSavePendingDevice({
        id: reqId,
        lop: targetPrompt.lop,
        studentId: targetPrompt.studentId,
        studentName: targetPrompt.studentName,
        fingerprint: targetPrompt.fingerprint,
        deviceLabel: getDeviceLabel(),
        previousFingerprint: targetPrompt.previousFingerprint,
        reason: deviceChangeReason.trim() || 'Đổi điện thoại / Lỡ xóa dữ liệu trình duyệt',
        requestedAt: Date.now(),
      });
      setDeviceChangePrompt({ ...targetPrompt, sent: true });
      setCheckinStatus({
        type: 'flag',
        msg: `Đã gửi yêu cầu đổi thiết bị cho GVCN lớp ${targetPrompt.lop}. Sau khi GVCN bấm "Duyệt đổi máy", máy cũ sẽ tự hủy và bạn chỉ cần bấm Điểm danh lại.`,
      });
    } finally {
      setIsSendingDeviceChange(false);
    }
  };

    // Handle Check-in
  const handleCheckin = async () => {
    setDeviceChangePrompt(null);
    const rawInputId = normalizeStudentIdInput(studentId);

    if (!selectedLop || !rawInputId) {
      setCheckinStatus({
        type: 'err',
        msg: 'Vui lòng chọn lớp và nhập mã số học sinh.',
      });
      return;
    }

    // Nếu điện thoại chưa kịp đồng bộ cấu hình lớp hoặc danh sách HS, tự động tải trực tiếp từ máy chủ trước khi báo lỗi
    let cfg = getEffectiveClassConfig(selectedLop);
    let roster = getRoster(selectedLop);
    const needsLiveConfigFetch =
      !cfg || (!cfg.enableExtraShift && cfg.lat === 0) || roster.length === 0;
    if (needsLiveConfigFetch) {
      setIsCheckingIn(true);
      setCheckinStatus({
        type: 'wait',
        msg: `Đang tải cấu hình & danh sách mới nhất của lớp ${selectedLop} từ giáo viên...`,
      });
      try {
        await Promise.all([
          syncStudentClassData(selectedLop, true),
          syncSchoolSecuritySettings(true),
        ]);
      } finally {
        setIsCheckingIn(false);
      }
      cfg = getEffectiveClassConfig(selectedLop);
      roster = getRoster(selectedLop);
    }

    const matchedStudent = findExactStudentInRoster(roster, rawInputId);
    if (roster.length > 0 && !matchedStudent) {
      setStudentName('');
      setCheckinStatus({
        type: 'err',
        msg: `Mã số học sinh "${rawInputId}" không có trong danh sách lớp ${selectedLop}. Vui lòng kiểm tra lại đúng lớp và mã số (MSHS) của bạn!`,
      });
      return;
    }

    const cleanId = matchedStudent?.id || rawInputId;
    const cleanName = matchedStudent?.name || studentName.trim();
    if (matchedStudent && studentName !== matchedStudent.name) {
      setStudentName(matchedStudent.name);
    }

    const effectiveMode: 'main' | 'extra' = cfg?.enableExtraShift ? studentSessionMode : 'main';
    const isExtraMode = effectiveMode === 'extra';
    if (!cfg || (!isExtraMode && cfg.lat === 0)) {
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      setCheckinStatus({
        type: 'err',
        msg: isOffline
          ? 'Điện thoại đang mất kết nối mạng nên chưa tải được cấu hình lớp. Hãy bật 4G/Wi-Fi rồi bấm Điểm danh lại.'
          : `Chưa nhận được cấu hình GPS của lớp ${selectedLop} trên máy chủ. Nếu giáo viên vừa lưu, hãy đợi vài giây rồi bấm lại (hoặc nhờ GVCN bấm "Lưu cấu hình lớp" lại khi mạng ổn định).`,
      });
      return;
    }

    const sessionWin = getEffectiveSessionConfig(cfg, effectiveMode);
    const { startTime, endTime, lateMinutes, lateEndTime } = sessionWin;

    const today = localDateKey();
    const activeTodayKey = buildSessionDateKey(today, effectiveMode);
    const nowTime = localTimeKey();
    const startCfg = getSchoolAttendanceStart();

    if (isBeforeSchoolAttendanceStart(today, nowTime, startCfg)) {
      setCheckinStatus({
        type: 'err',
        msg: `Chưa đến ngày giờ BGH bắt đầu tính điểm danh toàn trường (bắt đầu từ ${startCfg.startTime} ngày ${fmtDateVN(startCfg.startDate)}).`,
      });
      return;
    }

    if (nowTime < startTime) {
      setCheckinStatus({
        type: 'err',
        msg: `Chưa đến giờ điểm danh ${sessionWin.sessionLabel} — bắt đầu lúc ${startTime}.`,
      });
      return;
    }

    if (nowTime > lateEndTime) {
      const lateDetailMsg =
        lateMinutes > 0
          ? `Đã quá ${lateMinutes} phút sau giờ kết thúc điểm danh ${sessionWin.sessionLabel} (${endTime}, hạn cuối điểm danh muộn: ${lateEndTime}).`
          : `Đã hết giờ điểm danh ${sessionWin.sessionLabel} (${endTime}, ca này không áp dụng khung đi muộn).`;
      setCheckinStatus({
        type: 'err',
        msg: `${lateDetailMsg} Hệ thống tự động xác nhận Vắng không phép. Học sinh không thể điểm danh tự động được nữa.`,
      });
      return;
    }

    const day = getDayData(selectedLop, activeTodayKey);
    if (day.status === 'closed') {
      setCheckinStatus({
        type: 'err',
        msg: `Giáo viên đã đóng điểm danh cho ${sessionWin.sessionLabel} hôm nay.`,
      });
      return;
    }

    if (day.records[cleanId]?.isLockedAbsent) {
      setCheckinStatus({
        type: 'err',
        msg: 'Bạn đã bị hệ thống KHÓA CỨNG VẮNG KHÔNG PHÉP do vi phạm gian lận điểm danh hộ! Trạng thái này là vĩnh viễn, không ai (kể cả GVCN hay BGH) có thể thay đổi được.',
      });
      return;
    }

    if (day.records[cleanId] && (day.records[cleanId].status === 'present' || day.records[cleanId].status === 'late')) {
      setCheckinStatus({
        type: 'err',
        msg: `Bạn đã điểm danh thành công cho ${sessionWin.sessionLabel} hôm nay rồi.`,
      });
      return;
    }

    if (
      day.records[cleanId] &&
      (day.records[cleanId].status === 'excused_pending' ||
        day.records[cleanId].status === 'excused_approved' ||
        day.records[cleanId].status === 'excused_rejected' ||
        day.records[cleanId].excuseReason)
    ) {
      setCheckinStatus({
        type: 'err',
        msg: `Bạn đã xin phép nghỉ học ở ${sessionWin.sessionLabel} hôm nay. Trạng thái của bạn là Vắng (có phép hoặc không phép) do GVCN duyệt, không thể điểm danh có mặt.`,
      });
      return;
    }

    if (!navigator.geolocation) {
      setCheckinStatus({
        type: 'err',
        msg: 'Trình duyệt của bạn không hỗ trợ định vị GPS.',
      });
      return;
    }

    setIsCheckingIn(true);
    setCheckinStatus({
      type: 'wait',
      msg: isExtraMode
        ? 'Đang đo đa điểm GPS/Wi-Fi tại điểm học trái buổi (hệ thống tự đối chiếu theo cụm vị trí cả lớp)...'
        : 'Đang đo đa điểm GPS/Wi-Fi để xác định vị trí chính xác (khử nhiễu tường chắn & thời tiết)...',
    });

    try {
      const fix = await acquireConvergedGpsPosition({
        targetAccuracyMeters: 20,
        maxSamples: 5,
        maxWaitMs: 6500,
        ...(isExtraMode ? {} : { targetCenter: { lat: cfg.lat, lng: cfg.lng, radius: cfg.radius } }),
        onSample: (info) => {
          setCheckinStatus({
            type: 'wait',
            msg: `Đang hội tụ tín hiệu GPS (mẫu #${info.sampleIndex}/5 • sai số tốt nhất ±${info.bestAccuracy}m)...`,
          });
        },
      });

      const mockCheck = detectMockLocation(fix.rawPos);
      if (mockCheck.isMock) {
        setCheckinStatus({
          type: 'err',
          msg: `⚠️ Phát hiện giả lập GPS / Fake GPS: ${mockCheck.reason}. Điểm danh GPS bị từ chối!`,
        });
        setIsCheckingIn(false);
        return;
      }

      const lat = fix.lat;
      const lng = fix.lng;
      const accuracy = fix.accuracy;
      const extraClusterRadius = getEffectiveExtraClusterRadius(cfg.radius);
      let distance: number | undefined = undefined;
      let usedIndoorCompensation = false;

      if (!isExtraMode) {
        const geofence = evaluateIndoorFriendlyGeofence({
          lat,
          lng,
          accuracy,
          classLat: cfg.lat,
          classLng: cfg.lng,
          classRadius: cfg.radius,
        });
        distance = geofence.rawDistance;
        usedIndoorCompensation = geofence.usedIndoorCompensation;

        if (!geofence.withinRadius) {
          setCheckinStatus({
            type: 'err',
            msg: `Bạn đang cách vị trí lớp ${Math.round(
              distance
            )}m (sai số sóng ±${accuracy}m), ngoài phạm vi cho phép (${cfg.radius}m).`,
          });
          setIsCheckingIn(false);
          return;
        }
      }

      // Device fingerprint detection (tách riêng theo từng buổi học: chính khóa vs trái buổi)
      const fp = getDeviceFingerprint();
      const deviceUsageKey = `deviceUsage:${lopSlug(selectedLop)}:${activeTodayKey}`;
      const deviceUsage = sGet<Record<string, string>>(deviceUsageKey, {});

      // SEVERE FRAUD PENALTY: 1 device checking in for multiple students in the same session
      const prevStudentId = deviceUsage[fp];
      if (prevStudentId && prevStudentId.trim().toLowerCase() !== cleanId.toLowerCase()) {
        const freshDay = getDayData(selectedLop, activeTodayKey);
        const penaltyMsg = `Vi phạm nghiêm trọng: Dùng thiết bị vừa điểm danh cho học sinh ${prevStudentId} để điểm danh hộ gian lận`;

        const fraudRecord = {
          name: cleanName || cleanId,
          status: 'absent' as AttendanceStatus,
          checkinSource: 'gps' as const,
          checkinTime: Date.now(),
          ...(distance !== undefined ? { distance } : {}),
          checkinLat: lat,
          checkinLng: lng,
          checkinAccuracy: accuracy,
          flagged: true,
          flagReason: `Thiết bị này vừa dùng để điểm danh cho học sinh ${prevStudentId} hôm nay — Gian lận điểm danh hộ`,
          isLockedAbsent: true,
          lockedPenaltyReason: penaltyMsg,
          lastUpdatedByTeacherAt: Date.now(),
          lastUpdatedAction: 'Hệ thống tự động KHÓA VẮNG KHÔNG PHÉP (Vi phạm: Trùng thiết bị điểm danh hộ)',
        };
        freshDay.records[cleanId] = fraudRecord;
        setDayData(selectedLop, activeTodayKey, freshDay);
        syncSaveSingleStudentRecord(selectedLop, activeTodayKey, cleanId, fraudRecord);
        syncAppendClassLog(selectedLop, {
          actorRole: 'student',
          actorName: cleanName || cleanId,
          actorId: cleanId,
          actionTitle: `HỆ THỐNG KHÓA VẮNG KHÔNG PHÉP: ${cleanName} (${cleanId})`,
          details: `Phát hiện dùng 1 máy điểm danh nhiều bạn (máy vừa điểm danh cho ${prevStudentId}). Khóa cứng VẮNG KHÔNG PHÉP theo quy chế răn đe, không ai có thể thay đổi.`,
        });

        setCheckinStatus({
          type: 'err',
          msg: `CẢNH BÁO VI PHẠM GIAN LẬN: Thiết bị này vừa dùng để điểm danh cho học sinh ${prevStudentId} ở buổi học này! Theo quy chế răn đe gian lận điểm danh, hệ thống tự động xử phạt VẮNG KHÔNG PHÉP và KHÓA CỨNG. Không ai (kể cả GVCN hay BGH) có thể thay đổi trạng thái này!`,
        });
        setIsCheckingIn(false);
        return;
      }

      // Kiểm tra khóa cố định 2 chiều 1 máy ↔ 1 học sinh trên máy chủ (thay thế hoàn toàn cơ chế 5 thiết bị cũ)
      setCheckinStatus({
        type: 'wait',
        msg: 'Đang xác thực khóa thiết bị cố định (1 máy – 1 học sinh)...',
      });
      const deviceCheck = await syncVerifyStudentDevice({
        lop: selectedLop,
        studentId: cleanId,
        fingerprint: fp,
      });

      if (deviceCheck.status === 'device_owned_by_other') {
        const otherLopNote =
          deviceCheck.ownerLop && deviceCheck.ownerLop !== selectedLop
            ? ` - Lớp ${deviceCheck.ownerLop}`
            : '';
        syncAppendClassLog(selectedLop, {
          actorRole: 'student',
          actorName: cleanName || cleanId,
          actorId: cleanId,
          actionTitle: `CHẶN DÙNG MÁY HỌC SINH KHÁC: ${cleanName || cleanId} (${cleanId})`,
          details: `Thiết bị này đã khóa cố định cho học sinh ${deviceCheck.ownerStudentName} (${deviceCheck.ownerStudentId}${otherLopNote}). Hệ thống đã từ chối điểm danh theo quy định 1 máy – 1 học sinh.`,
        });
        setCheckinStatus({
          type: 'err',
          msg: `⛔ THIẾT BỊ ĐÃ KHÓA CHO HỌC SINH KHÁC: Điện thoại này đã được khóa cố định cho học sinh ${deviceCheck.ownerStudentName} (${deviceCheck.ownerStudentId}${otherLopNote}). Theo quy định 1 máy – 1 học sinh, không thể dùng máy này để điểm danh cho ${cleanName || cleanId} (kể cả sang ngày hôm sau). Nếu cần đổi máy, hãy nhờ GVCN gỡ khóa trước!`,
        });
        setIsCheckingIn(false);
        return;
      }

      if (deviceCheck.status === 'student_bound_other_device') {
        const prevLabel = deviceCheck.existingBinding.deviceLabel || 'Thiết bị gốc đã đăng ký';
        const boundAtText = deviceCheck.existingBinding.boundAt
          ? format24hDateTime(deviceCheck.existingBinding.boundAt)
          : '';
        setDeviceChangePrompt({
          lop: selectedLop,
          studentId: cleanId,
          studentName: cleanName || cleanId,
          fingerprint: fp,
          previousFingerprint: deviceCheck.existingBinding.fingerprint,
          previousDeviceLabel: prevLabel,
          boundAt: deviceCheck.existingBinding.boundAt,
          sent: false,
        });
        setCheckinStatus({
          type: 'err',
          msg: `🔒 TÀI KHOẢN ĐÃ KHÓA VỚI MÁY GỐC: Học sinh ${cleanName || cleanId} (${cleanId}) đã khóa điểm danh trên thiết bị "${prevLabel}"${boundAtText ? ` từ ${boundAtText}` : ''}. Không thể điểm danh bằng điện thoại khác, trình duyệt khác hoặc tab ẩn danh! Nếu bạn thực sự đổi máy hoặc lỡ xóa trình duyệt, hãy bấm nút "Gửi yêu cầu đổi máy cho GVCN" bên dưới.`,
        });
        setIsCheckingIn(false);
        return;
      }

      const freshNowTime = localTimeKey();
      const isLate = freshNowTime > endTime;
      const attStatus: AttendanceStatus = isLate ? 'late' : 'present';
      const checkinTs = Date.now();

      const txRes = await syncAtomicAttendanceUpdate({
        lop: selectedLop,
        date: activeTodayKey,
        studentId: cleanId,
        mode: 'student_gps',
        record: {
          name: cleanName || cleanId,
          status: attStatus,
          checkinSource: 'gps',
          checkinTime: checkinTs,
          ...(distance !== undefined ? { distance } : {}),
          checkinLat: lat,
          checkinLng: lng,
          checkinAccuracy: accuracy,
          flagged: false,
          flagReason: '',
        },
      });

      if (!txRes.ok) {
        setCheckinStatus({
          type: 'err',
          msg: txRes.message || 'Không thể ghi nhận điểm danh lúc này.',
        });
        setIsCheckingIn(false);
        return;
      }

      // Tự động khóa cố định 1 máy ↔ 1 học sinh ngay ở lần điểm danh hợp lệ đầu tiên
      let firstBindNote = '';
      if (deviceCheck.status === 'first_bind') {
        const label = getDeviceLabel();
        await syncCommitStudentDeviceBinding({
          lop: selectedLop,
          studentId: cleanId,
          studentName: cleanName || cleanId,
          fingerprint: fp,
          deviceLabel: label,
        });
        setLiveDeviceCheck({
          ok: true,
          status: 'matched',
          binding: {
            lop: selectedLop,
            studentId: cleanId,
            studentName: cleanName || cleanId,
            fingerprint: fp,
            deviceLabel: label,
            boundAt: checkinTs,
            lastSeenAt: checkinTs,
            changeCount: 0,
            approvedByTeacher: false,
          },
        });
        firstBindNote =
          ' 🔒 Đã tự động khóa cố định thiết bị này với tài khoản của bạn (1 máy – 1 học sinh).';
      }

      deviceUsage[fp] = cleanId;
      sSet(deviceUsageKey, deviceUsage);

      const supersedeNote = txRes.supersededProxy
        ? ' (Hệ thống đã tự động ưu tiên lượt tự điểm danh GPS của bạn thay cho lượt BCS điểm danh hộ gửi cùng lúc.)'
        : '';
      const indoorCompensationNote = usedIndoorCompensation
        ? ` (Đã tự động bù sai số sóng trong nhà ±${accuracy}m)`
        : '';
      const locationNote =
        isExtraMode || distance === undefined
          ? `Đã lưu tọa độ GPS (±${accuracy}m) để tự động đối chiếu theo cụm vị trí cả lớp (ngưỡng ${extraClusterRadius}m).`
          : `Cách lớp ${Math.round(distance)}m${indoorCompensationNote}.`;

      setCheckinStatus({
        type: 'ok',
        msg:
          (isLate
            ? `Điểm danh ${sessionWin.sessionLabel} thành công lúc ${fmtTime(checkinTs)}. Do quá giờ kết thúc (${endTime}), bạn bị ghi nhận ĐI MUỘN (khung giờ cho phép +${lateMinutes} phút đến ${lateEndTime}). ${locationNote}`
            : `Điểm danh CÓ MẶT ĐÚNG GIỜ (${sessionWin.sessionLabel}) thành công lúc ${fmtTime(checkinTs)}. ${locationNote}`) +
          firstBindNote +
          supersedeNote,
      });
    } catch (e: any) {
      setCheckinStatus({
        type: 'err',
        msg: `Không lấy được vị trí GPS: ${e?.message || e}. Hãy cấp quyền vị trí cho trình duyệt và thử lại.`,
      });
    } finally {
      setIsCheckingIn(false);
    }
  };

  // Handle Sending Excuse
  const handleSendExcuse = async () => {
    const rawInputId = normalizeStudentIdInput(studentId);
    const cleanReason = excuseReason.trim();

    if (!selectedLop || !rawInputId || !excuseDate || !cleanReason) {
      setExcuseStatus({
        type: 'err',
        msg: 'Vui lòng điền đủ thông tin: Lớp, Mã số học sinh, Ngày nghỉ và Lý do.',
      });
      return;
    }

    let roster = getRoster(selectedLop);
    if (roster.length === 0) {
      await syncStudentClassData(selectedLop, true);
      roster = getRoster(selectedLop);
    }
    const matchedStudent = findExactStudentInRoster(roster, rawInputId);
    if (roster.length > 0 && !matchedStudent) {
      setStudentName('');
      setExcuseStatus({
        type: 'err',
        msg: `Mã số học sinh "${rawInputId}" không có trong danh sách lớp ${selectedLop}. Vui lòng kiểm tra lại đúng lớp và mã số (MSHS) của bạn!`,
      });
      return;
    }
    const cleanId = matchedStudent?.id || rawInputId;
    const cleanName = matchedStudent?.name || studentName.trim();

    if (excuseDebtType === 'has_paper' && !excusePhotoFile) {
      setExcuseStatus({
        type: 'err',
        msg: 'Bạn đang chọn diện "Có đơn". Vui lòng chụp hoặc tải ảnh minh chứng đơn xin phép!',
      });
      return;
    }

    // Check if excuse date is before school start, in the past, or if today's attendance window has passed
    const today = localDateKey();
    const nowTime = localTimeKey();
    const cfg = getEffectiveClassConfig(selectedLop);
    const effectiveExcuseMode: 'main' | 'extra' = cfg?.enableExtraShift ? excuseSessionMode : 'main';
    const excuseWin = getEffectiveSessionConfig(cfg, effectiveExcuseMode);
    const targetExcuseDateKey = buildSessionDateKey(excuseDate, effectiveExcuseMode);
    const startCfg = getSchoolAttendanceStart();

    if (startCfg.enabled && startCfg.startDate && excuseDate < startCfg.startDate) {
      setExcuseStatus({
        type: 'err',
        msg: `Ngày ${fmtDateVN(excuseDate)} nằm trước ngày BGH bắt đầu tính điểm danh toàn trường (từ ${startCfg.startTime} ngày ${fmtDateVN(startCfg.startDate)}). Học sinh không cần gửi đơn cho ngày này.`,
      });
      return;
    }

    if (excuseDate < today) {
      setExcuseStatus({
        type: 'err',
        msg: `Ngày ${fmtDateVN(excuseDate)} đã qua. Hệ thống đã tự động chốt Vắng không phép. Học sinh không thể tự gửi đơn hoặc nợ đơn sau ngày nghỉ để tránh ngụy tạo chuyển từ Vắng không phép sang Có phép.`,
      });
      return;
    }

    if (
      excuseDate === today &&
      !isBeforeSchoolAttendanceStart(today, nowTime, startCfg) &&
      excuseWin.endTime &&
      nowTime > excuseWin.endTime
    ) {
      setExcuseStatus({
        type: 'err',
        msg: `Đã hết khung giờ điểm danh ${excuseWin.sessionLabel} hôm nay (kết thúc lúc ${excuseWin.endTime}). Hệ thống đã tự động chuyển trạng thái sang Vắng không phép. Học sinh không thể tự gửi đơn hoặc nợ đơn sau giờ điểm danh để tránh ngụy tạo chuyển từ Vắng không phép sang Có phép.`,
      });
      return;
    }

    const day = getDayData(selectedLop, targetExcuseDateKey);
    if (day.records[cleanId]?.isLockedAbsent) {
      setExcuseStatus({
        type: 'err',
        msg: 'Bạn đã bị hệ thống KHÓA CỨNG VẮNG KHÔNG PHÉP do vi phạm gian lận điểm danh! Không thể nộp đơn xin phép để thay đổi trạng thái này.',
      });
      return;
    }

    if (day.records[cleanId] && day.records[cleanId].status === 'present') {
      setExcuseStatus({
        type: 'err',
        msg: `Bạn đã có mặt vào ${fmtDateVN(targetExcuseDateKey)}, không cần gửi đơn xin phép.`,
      });
      return;
    }

    setIsSendingExcuse(true);
    setExcuseStatus({
      type: 'wait',
      msg: 'Đang xử lý và gửi đơn...',
    });

    try {
      let photoDataUrl: string | null = null;
      let photoCaptureTime: string | null = null;
      if (excusePhotoFile) {
        photoDataUrl = excusePhotoPreview || (await fileToCompressedDataURL(excusePhotoFile, 'excuse'));
        photoCaptureTime = await getSafePhotoCaptureTime(excusePhotoFile);

        const dupCheck = checkDuplicatePhotoInClass(selectedLop, targetExcuseDateKey, cleanId, photoDataUrl);
        if (dupCheck.isDuplicate) {
          setExcuseStatus({
            type: 'err',
            msg: `Cảnh báo gian lận ảnh: Ảnh xin phép này đã được sử dụng cho học sinh ${dupCheck.usedByStudentName} (${dupCheck.usedByStudentId})! Mỗi ảnh chụp chỉ được dùng cho 1 học sinh duy nhất. Vui lòng chụp/tải ảnh đơn riêng của bạn!`,
          });
          setIsSendingExcuse(false);
          return;
        }
      }

      const maxDays = getMaxLateDays();
      const supplementDeadline = calculateSupplementDeadline(excuseDate, maxDays);
      const freshDay = getDayData(selectedLop, targetExcuseDateKey);
      const excuseRecord = {
        name: cleanName || cleanId,
        status: 'excused_pending' as AttendanceStatus,
        excuseReason: cleanReason,
        excusePhoto: photoDataUrl,
        excusePhotoCaptureTime: photoCaptureTime,
        excuseSubmittedAt: Date.now(),
        isLateExcuse: false,
        excuseDebtType: excuseDebtType,
        debtSupplementDeadline: supplementDeadline,
        lastUpdatedAction: excuseDebtType === 'owing_paper'
          ? `Học sinh gửi đơn diện Nợ đơn (Hạn BGH: ${supplementDeadline})`
          : `Học sinh gửi đơn kèm ảnh minh chứng`,
      };
      const synced = await syncSaveSingleStudentRecord(
        selectedLop,
        targetExcuseDateKey,
        cleanId,
        excuseRecord
      );
      if (!synced) {
        setExcuseStatus({
          type: 'err',
          msg: 'Không thể gửi đơn lên máy chủ (mạng yếu hoặc mất kết nối). Vui lòng kiểm tra Wi-Fi/4G và bấm gửi lại để giáo viên nhận được đơn!',
        });
        setIsSendingExcuse(false);
        return;
      }

      setExcuseStatus({
        type: 'ok',
        msg: excuseDebtType === 'owing_paper'
          ? `Đã gửi đơn xin nghỉ theo diện [NỢ ĐƠN] thành công cho ngày ${fmtDateVN(targetExcuseDateKey)}. Hạn chót bổ sung ảnh đơn theo quy định BGH: ${supplementDeadline}. Bạn có thể bổ sung ảnh sau ở mục Lịch sử đơn.`
          : `Đã gửi đơn xin phép nghỉ (${fmtDateVN(targetExcuseDateKey)}) thành công kèm ảnh minh chứng. Vui lòng chờ giáo viên xem và duyệt.`,
      });
      setExcuseReason('');
      setExcusePhotoFile(null);
      setExcusePhotoPreview('');
      setExcusePhotoCaptureTime('');
      setExcusePhotoSubmitTime('');
      if (excusePhotoInputRef.current) excusePhotoInputRef.current.value = '';
      loadExcuseHistory();
    } catch (e: any) {
      setExcuseStatus({
        type: 'err',
        msg: `Không gửi được đơn: ${e?.message || e}`,
      });
    } finally {
      setIsSendingExcuse(false);
    }
  };

  // Open supplement modal or trigger upload for specific date
  const handleOpenSupplementModal = (targetDate: string) => {
    setSupplementModalDate(targetDate);
    setSupplementFile(null);
    setSupplementPreview('');
    setSupplementCaptureTime('');
  };

  const handleSupplementFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSupplementFile(file);
    try {
      const compressed = await fileToCompressedDataURL(file, 'excuse');
      setSupplementPreview(compressed);
      const cap = await getSafePhotoCaptureTime(file);
      setSupplementCaptureTime(cap);
    } catch (err) {
      setSupplementCaptureTime(format24hDateTime(file.lastModified));
    }
  };

  const handleConfirmSupplementPhoto = async () => {
    if (!supplementModalDate || !selectedLop || !resolvedStudentId || !supplementFile) {
      alert('Vui lòng chọn ảnh đơn minh chứng để tải lên!');
      return;
    }
    const cleanId = resolvedStudentId;
    setIsSubmittingSupplement(true);

    try {
      const captureTime = supplementCaptureTime || format24hDateTime(supplementFile.lastModified);
      const compressedDataUrl = supplementPreview || (await fileToCompressedDataURL(supplementFile, 'excuse'));

      const dupCheck = checkDuplicatePhotoInClass(selectedLop, supplementModalDate, cleanId, compressedDataUrl);
      if (dupCheck.isDuplicate) {
        alert(`Cảnh báo gian lận ảnh: Ảnh này đã được sử dụng cho học sinh ${dupCheck.usedByStudentName} (${dupCheck.usedByStudentId})! Mỗi ảnh chụp chỉ được dùng cho 1 học sinh duy nhất. Vui lòng tải ảnh chụp đơn riêng!`);
        setIsSubmittingSupplement(false);
        return;
      }

      const freshDay = getDayData(selectedLop, supplementModalDate);
      const rec = freshDay.records[cleanId];
      if (rec?.isLockedAbsent) {
        alert('Học sinh đang bị kỷ luật Khóa Vắng không phép do gian lận điểm danh thiết bị. Không thể gửi hoặc bổ sung đơn nghỉ!');
        setIsSubmittingSupplement(false);
        return;
      }
      if (rec) {
        const nextRec = {
          ...rec,
          excusePhoto: compressedDataUrl,
          excusePhotoCaptureTime: captureTime,
          excuseDebtType: 'has_paper' as const,
          lastUpdatedByTeacherAt: Date.now(),
          lastUpdatedAction: `Học sinh đã bổ sung ảnh đơn nợ cho ngày ${fmtDateVN(supplementModalDate)} (Chụp: ${captureTime})`,
        };

        const synced = await syncSaveSingleStudentRecord(
          selectedLop,
          supplementModalDate,
          cleanId,
          nextRec
        );
        if (!synced) {
          setExcuseStatus({
            type: 'err',
            msg: 'Không thể đồng bộ ảnh đơn bổ sung lên máy chủ (mạng yếu hoặc mất kết nối). Vui lòng thử lại!',
          });
          setIsSubmittingSupplement(false);
          return;
        }
        syncAppendClassLog(selectedLop, {
          actorRole: 'student',
          actorName: nextRec.name,
          actorId: cleanId,
          actionTitle: `Bổ sung ảnh đơn nợ: ${nextRec.name} (${fmtDateVN(supplementModalDate)})`,
          details: `Học sinh đã tải ảnh chụp đơn lên hệ thống hoàn tất nợ đơn (Giờ chụp EXIF 24h: ${captureTime})`,
          photo: compressedDataUrl,
          photoCaptureTime: captureTime,
        });
      }

      const completedDate = supplementModalDate;
      setSupplementModalDate(null);
      setSupplementFile(null);
      setSupplementPreview('');
      setSupplementCaptureTime('');
      loadExcuseHistory();
      setExcuseStatus({
        type: 'ok',
        msg: `Đã bổ sung ảnh đơn thành công cho ngày ${fmtDateVN(completedDate)}! Hệ thống đã ghi nhận đầy đủ minh chứng.`,
      });
    } catch (err: any) {
      alert(`Lỗi khi tải ảnh bổ sung: ${err?.message || err}`);
    } finally {
      setIsSubmittingSupplement(false);
    }
  };

  // Handle student directly supplementing debt photo
  const handleStudentSupplementDebtPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedLop || !resolvedStudentId) return;
    const cleanId = resolvedStudentId;
    const cfg = getEffectiveClassConfig(selectedLop);
    const effectiveMode: 'main' | 'extra' = cfg?.enableExtraShift ? studentSessionMode : 'main';
    const activeTodayKey = buildSessionDateKey(localDateKey(), effectiveMode);

    try {
      setCheckinStatus({ type: 'wait', msg: 'Đang xử lý và trích xuất EXIF ảnh đơn bổ sung...' });
      const captureTime = await getSafePhotoCaptureTime(file);

      const compressedDataUrl = await fileToCompressedDataURL(file, 'excuse');

      const dupCheck = checkDuplicatePhotoInClass(selectedLop, activeTodayKey, cleanId, compressedDataUrl);
      if (dupCheck.isDuplicate) {
        setCheckinStatus({
          type: 'err',
          msg: `Cảnh báo gian lận ảnh: Ảnh này đã được sử dụng cho học sinh ${dupCheck.usedByStudentName} (${dupCheck.usedByStudentId})! Mỗi ảnh chụp chỉ được dùng cho 1 học sinh duy nhất. Vui lòng chụp/tải ảnh đơn riêng của bạn!`,
        });
        return;
      }

      const freshDay = getDayData(selectedLop, activeTodayKey);
      const rec = freshDay.records[cleanId];
      if (!rec) return;
      if (rec.isLockedAbsent) {
        setCheckinStatus({
          type: 'err',
          msg: 'Bạn đang bị kỷ luật Khóa Vắng không phép do gian lận thiết bị điểm danh. Không thể bổ sung đơn hoặc thay đổi trạng thái!',
        });
        return;
      }

      const nextRec = {
        ...rec,
        excusePhoto: compressedDataUrl,
        excusePhotoCaptureTime: captureTime,
        excuseDebtType: 'has_paper' as const,
        status: 'excused_approved' as AttendanceStatus,
        lastUpdatedByTeacherAt: Date.now(),
        lastUpdatedAction: 'Học sinh đã tự tải ảnh bổ sung đơn xin nghỉ (Hoàn tất nợ đơn)',
      };

      const synced = await syncSaveSingleStudentRecord(selectedLop, activeTodayKey, cleanId, nextRec);
      if (!synced) {
        setCheckinStatus({
          type: 'err',
          msg: 'Không thể đồng bộ ảnh đơn bổ sung lên máy chủ (mạng yếu hoặc mất kết nối). Vui lòng kiểm tra mạng và thử lại!',
        });
        return;
      }
      syncAppendClassLog(selectedLop, {
        actorRole: 'student',
        actorName: nextRec.name,
        actorId: cleanId,
        actionTitle: `Bổ sung ảnh đơn xin nghỉ: Đã có đơn (${nextRec.name})`,
        details: `Học sinh đã tải ảnh chụp đơn lên hệ thống hoàn thành nợ đơn (Giờ chụp EXIF: ${captureTime})`,
      });

      setCheckinStatus({
        type: 'ok',
        msg: `Đã bổ sung ảnh đơn thành công! Hệ thống xác nhận bạn "Vắng có phép (Đã có đơn)".`
      });
      loadExcuseHistory();
    } catch (err: any) {
      setCheckinStatus({ type: 'err', msg: 'Lỗi tải ảnh đơn bổ sung: ' + (err?.message || err) });
    }
  };

  return (
    <div className="max-w-xl mx-auto space-y-5">
      {/* Card 1: Thông tin học sinh */}
      <div className="bg-[#FBFAF5] border-[1.5px] border-[#D7DCCB] rounded-2xl p-5 sm:p-6 shadow-xs">
        <h2 className="text-base font-bold text-[#1B241F] mb-4 flex items-center gap-2">
          <UserCheck className="w-4 h-4 text-[#3E7C6B]" />
          Thông tin của bạn
        </h2>

        <div className="space-y-3.5">
          <div>
            <label
              htmlFor={lockedLop ? 'studentLopLocked' : 'studentLopSelect'}
              className="block text-xs font-semibold text-[#1B241F] uppercase tracking-wider mb-1"
            >
              Lớp của bạn
            </label>
            {lockedLop ? (
              <div
                id="studentLopLocked"
                className="w-full bg-[#EEF1E7] border-[1.5px] border-[#3E7C6B]/40 rounded-lg px-3 py-2 text-sm text-[#1F3B32] font-bold flex items-center justify-between gap-2"
              >
                <span>Lớp {selectedLop || lockedLop}</span>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#245346] bg-white/80 px-2 py-0.5 rounded-md border border-[#3E7C6B]/30 shrink-0">
                  <Lock className="w-3 h-3" />
                  <span>Cố định theo Link/QR</span>
                </span>
              </div>
            ) : (
              <select
                id="studentLopSelect"
                value={selectedLop}
                onChange={(e) => setSelectedLop(e.target.value)}
                className="w-full bg-white border-[1.5px] border-[#D7DCCB] rounded-lg px-3 py-2 text-sm text-[#1B241F] font-medium focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
              >
                {lopList.length === 0 ? (
                  <option value="">-- Chưa có lớp nào --</option>
                ) : (
                  lopList.map((l) => (
                    <option key={l} value={l}>
                      Lớp {l}
                    </option>
                  ))
                )}
              </select>
            )}
          </div>

          <div>
            <label
              htmlFor="studentIdInput"
              className="block text-xs font-semibold text-[#1B241F] uppercase tracking-wider mb-1"
            >
              Mã số học sinh (MSHS)
            </label>
            <input
              id="studentIdInput"
              name="student_mshs_code"
              type="text"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="Vd: 1001"
              value={studentId}
              onChange={(e) => {
                const val = e.target.value;
                setStudentId(val);
                if (rosterForMonitor.length > 0) {
                  const exactMatch = findExactStudentInRoster(rosterForMonitor, val);
                  setStudentName(exactMatch ? exactMatch.name : '');
                } else if (!normalizeStudentIdInput(val)) {
                  setStudentName('');
                }
              }}
              className="w-full bg-white border-[1.5px] border-[#D7DCCB] rounded-lg px-3 py-2 text-sm text-[#1B241F] font-medium focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
            />
            {selectedLop && normalizeStudentIdInput(studentId) && rosterForMonitor.length > 0 && (
              currentStudentRecord ? (
                <p className="mt-1 text-[11px] font-semibold text-[#245346] flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#3E7C6B] shrink-0" />
                  <span>
                    Khớp đúng danh sách lớp {selectedLop}: <b>{currentStudentRecord.id} — {currentStudentRecord.name}</b>
                  </span>
                </p>
              ) : (
                <p className="mt-1 text-[11px] font-semibold text-[#B3492F] flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Không tìm thấy mã số &quot;{normalizeStudentIdInput(studentId)}&quot; trong danh sách lớp {selectedLop}. Vui lòng kiểm tra lại đúng lớp và mã số của bạn.
                  </span>
                </p>
              )
            )}
          </div>

          <div>
            <label
              htmlFor="studentNameInput"
              className="block text-xs font-semibold text-[#1B241F] uppercase tracking-wider mb-1"
            >
              Họ tên học sinh
            </label>
            <input
              id="studentNameInput"
              name="student_full_name_locked"
              type="text"
              autoComplete="off"
              readOnly={rosterForMonitor.length > 0}
              placeholder={
                rosterForMonitor.length > 0
                  ? 'Tự động điền chính xác theo danh sách lớp khi nhập đúng MSHS'
                  : 'Họ và tên (sẽ tự điền khi nhập MSHS đúng)'
              }
              value={rosterForMonitor.length > 0 ? (currentStudentRecord?.name || '') : studentName}
              onChange={(e) => {
                if (rosterForMonitor.length === 0) {
                  setStudentName(e.target.value);
                }
              }}
              className={`w-full border-[1.5px] border-[#D7DCCB] rounded-lg px-3 py-2 text-sm text-[#1B241F] font-medium focus:outline-none focus:ring-2 focus:ring-[#3E7C6B] ${
                rosterForMonitor.length > 0 ? 'bg-[#F3F5EE] cursor-default' : 'bg-white'
              }`}
            />
          </div>
        </div>

        {/* Trạng thái khóa thiết bị 1 máy – 1 học sinh & nút Xin đổi thiết bị điểm danh mọi lúc */}
        {selectedLop && resolvedStudentId && (rosterForMonitor.length === 0 || Boolean(currentStudentRecord)) && (
          <div className="mt-4 pt-3.5 border-t border-[#D7DCCB]">
            {isCheckingDevice ? (
              <div className="text-xs text-[#5B6A61] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 animate-spin" />
                <span>Đang kiểm tra trạng thái khóa thiết bị (1 máy – 1 học sinh)...</span>
              </div>
            ) : liveDeviceCheck?.status === 'matched' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#E1EEE8]/80 border border-[#3E7C6B]/30 rounded-xl px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2 text-[#1F3B32]">
                  <Lock className="w-4 h-4 text-[#245346] shrink-0" />
                  <span>
                    <b>Thiết bị chính chủ:</b> Đã khóa cố định trên{' '}
                    <b>{liveDeviceCheck.binding.deviceLabel || getDeviceLabel()}</b> (từ{' '}
                    {format24hDateTime(liveDeviceCheck.binding.boundAt)}).
                  </span>
                </div>
                <span className="text-[11px] font-bold text-[#245346] bg-white/80 px-2 py-0.5 rounded border border-[#3E7C6B]/30">
                  ✓ 1 máy – 1 học sinh
                </span>
              </div>
            ) : liveDeviceCheck?.status === 'student_bound_other_device' ? (
              <div className="p-3.5 rounded-xl bg-amber-50 border-2 border-amber-300 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-extrabold text-amber-950 flex items-center gap-1.5">
                    <Lock className="w-4 h-4 text-amber-700 shrink-0" />
                    <span>
                      Mã học sinh này đang khóa trên máy gốc:{' '}
                      <span className="underline">
                        {liveDeviceCheck.existingBinding.deviceLabel || 'Thiết bị đã đăng ký'}
                      </span>
                    </span>
                  </div>
                  {!showDeviceChangeForm && !deviceChangePrompt?.sent && (
                    <button
                      type="button"
                      onClick={() => setShowDeviceChangeForm(true)}
                      className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#1F3B32] hover:bg-[#274A3E] text-[#F4F0E4] transition-colors cursor-pointer shrink-0 shadow-2xs"
                    >
                      📲 Xin đổi sang thiết bị này
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-amber-900 leading-relaxed">
                  Bạn đang mở trên thiết bị/trình duyệt mới (<b>{getDeviceLabel()}</b>). Nếu bạn mới đổi điện thoại, hỏng máy hoặc lỡ xóa dữ liệu trình duyệt, hãy gửi yêu cầu bên dưới (kể cả khi chưa đến giờ điểm danh) để GVCN bấm duyệt đổi máy:
                </p>
                {(showDeviceChangeForm || deviceChangePrompt) && (
                  <div className="flex flex-col sm:flex-row gap-2 pt-0.5">
                    <input
                      type="text"
                      disabled={Boolean(deviceChangePrompt?.sent) || isSendingDeviceChange}
                      value={deviceChangeReason}
                      onChange={(e) => setDeviceChangeReason(e.target.value)}
                      placeholder="Nhập lý do (VD: Em mới đổi điện thoại / Lỡ xóa trình duyệt...)"
                      className="flex-1 bg-white border border-amber-300 rounded-lg px-3 py-2 text-xs text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      disabled={Boolean(deviceChangePrompt?.sent) || isSendingDeviceChange}
                      onClick={handleRequestDeviceChange}
                      className="px-4 py-2 rounded-lg text-xs font-bold bg-[#1F3B32] hover:bg-[#274A3E] text-[#F4F0E4] transition-colors cursor-pointer disabled:opacity-60 shrink-0"
                    >
                      {deviceChangePrompt?.sent
                        ? '✓ Đã gửi yêu cầu cho GVCN'
                        : isSendingDeviceChange
                        ? 'Đang gửi...'
                        : '📲 Gửi yêu cầu đổi máy cho GVCN'}
                    </button>
                  </div>
                )}
              </div>
            ) : liveDeviceCheck?.status === 'device_owned_by_other' ? (
              <div className="p-3.5 rounded-xl bg-red-50 border-2 border-red-300 text-xs text-red-900 space-y-1">
                <div className="font-extrabold flex items-center gap-1.5 text-red-950">
                  <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
                  <span>
                    ⛔ Thiết bị này đã khóa cố định cho học sinh {liveDeviceCheck.ownerStudentName}{' '}
                    ({liveDeviceCheck.ownerStudentId}
                    {liveDeviceCheck.ownerLop !== selectedLop
                      ? ` - Lớp ${liveDeviceCheck.ownerLop}`
                      : ''}
                    )
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed">
                  Theo quy định 1 máy – 1 học sinh, không thể dùng điện thoại này để điểm danh cho học sinh khác (kể cả sang ngày hôm sau). Nếu cần chuyển nhượng máy, chủ cũ phải nhờ GVCN bấm <b>Gỡ máy</b> trước.
                </p>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#EEF1E7] border border-[#D7DCCB] rounded-xl px-3.5 py-2.5 text-xs text-[#1B241F]">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-[#3E7C6B] shrink-0" />
                  <span>
                    <b>Chưa khóa thiết bị:</b> Lần bấm điểm danh hợp lệ đầu tiên sẽ tự động khóa cố định máy này (<b>{getDeviceLabel()}</b>) với mã học sinh <b>{resolvedStudentId}</b>.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDeviceChangeForm((v) => !v)}
                  className="text-[11px] font-bold text-[#245346] hover:underline cursor-pointer shrink-0"
                >
                  {showDeviceChangeForm ? 'Ẩn đăng ký máy' : '📲 Gửi đăng ký máy trước cho GVCN'}
                </button>
                {showDeviceChangeForm && (
                  <div className="w-full pt-2 mt-1 border-t border-[#D7DCCB] flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      disabled={Boolean(deviceChangePrompt?.sent) || isSendingDeviceChange}
                      value={deviceChangeReason}
                      onChange={(e) => setDeviceChangeReason(e.target.value)}
                      placeholder="Ghi chú gửi GVCN (VD: Em đăng ký máy mới trước giờ học...)"
                      className="flex-1 bg-white border border-[#D7DCCB] rounded-lg px-3 py-2 text-xs text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#3E7C6B] disabled:opacity-60"
                    />
                    <button
                      type="button"
                      disabled={Boolean(deviceChangePrompt?.sent) || isSendingDeviceChange}
                      onClick={handleRequestDeviceChange}
                      className="px-4 py-2 rounded-lg text-xs font-bold bg-[#1F3B32] hover:bg-[#274A3E] text-[#F4F0E4] transition-colors cursor-pointer disabled:opacity-60 shrink-0"
                    >
                      {deviceChangePrompt?.sent
                        ? '✓ Đã gửi cho GVCN'
                        : isSendingDeviceChange
                        ? 'Đang gửi...'
                        : '📲 Gửi yêu cầu cho GVCN'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Card 2: Điểm danh hôm nay */}
      <div className="bg-[#FBFAF5] border-[1.5px] border-[#D7DCCB] rounded-2xl p-5 sm:p-6 shadow-xs">
        <h2 className="text-base font-bold text-[#1B241F] mb-2 flex items-center gap-2">
          <Navigation className="w-4 h-4 text-[#3E7C6B]" />
          Điểm danh hôm nay
        </h2>

        {/* Bộ chọn buổi học (Chính khóa vs Trái buổi / Học thêm) nếu lớp có bật điểm danh trái buổi */}
        {(() => {
          const cfg = selectedLop ? getEffectiveClassConfig(selectedLop) : null;
          if (!cfg?.enableExtraShift) return null;
          const todayK = localDateKey();
          const hasExtraScheduledToday = isExtraShiftScheduledForDate(cfg, todayK);
          const extraSubjectToday = getExtraShiftSubjectForDate(cfg, todayK);
          const mainWin = getEffectiveSessionConfig(cfg, 'main');
          const extraWin = getEffectiveSessionConfig(cfg, 'extra');

          return (
            <div className="mb-3.5 p-3 rounded-xl bg-[#EEF1E7] border border-[#3E7C6B]/30 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-xs font-extrabold text-[#1B241F] uppercase tracking-wider">
                  Chọn buổi điểm danh hôm nay ({getWeekdayLabel(todayK)}):
                </span>
                {hasExtraScheduledToday ? (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-900 border border-indigo-300">
                    📚 Có lịch học trái buổi: {extraSubjectToday}
                  </span>
                ) : (
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-white/80 text-[#5B6A61] border border-[#D7DCCB]">
                    Hôm nay không có lịch trái buổi cố định
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setStudentSessionMode('main')}
                  className={`py-2 px-3 rounded-lg text-xs font-bold transition-all flex flex-col items-center justify-center gap-0.5 cursor-pointer border ${
                    studentSessionMode === 'main'
                      ? 'bg-[#1F3B32] text-[#F4F0E4] border-[#1F3B32] shadow-xs'
                      : 'bg-white text-[#5B6A61] border-[#D7DCCB] hover:text-[#1B241F]'
                  }`}
                >
                  <span>☀️ Buổi học chính khóa</span>
                  <span className="text-[10px] font-mono opacity-85">
                    {mainWin.startTime} – {mainWin.endTime}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setStudentSessionMode('extra')}
                  className={`py-2 px-3 rounded-lg text-xs font-bold transition-all flex flex-col items-center justify-center gap-0.5 cursor-pointer border ${
                    studentSessionMode === 'extra'
                      ? 'bg-indigo-800 text-white border-indigo-900 shadow-xs'
                      : 'bg-white text-indigo-900 border-indigo-200 hover:bg-indigo-50'
                  }`}
                >
                  <span>📚 Trái buổi / Học thêm ({extraSubjectToday})</span>
                  <span className="text-[10px] font-mono opacity-85">
                    {extraWin.startTime} – {extraWin.endTime}
                  </span>
                </button>
              </div>
            </div>
          );
        })()}

        <div
          id="studentWindowInfo"
          className="text-xs sm:text-sm text-[#5B6A61] mb-4 leading-relaxed"
        >
          {windowInfo}
        </div>

        {/* Kiểm tra các trạng thái đặc biệt: Khóa Vắng KP gian lận / Đã có đơn phép / BCS điểm danh hộ / Nợ đơn */}
        {(() => {
          const todayK = localDateKey();
          const cfg = selectedLop ? getEffectiveClassConfig(selectedLop) : null;
          const effectiveMode: 'main' | 'extra' = cfg?.enableExtraShift ? studentSessionMode : 'main';
          const activeTodayKey = buildSessionDateKey(todayK, effectiveMode);
          const sessionWin = getEffectiveSessionConfig(cfg, effectiveMode);
          const todayD = selectedLop && resolvedStudentId ? getDayData(selectedLop, activeTodayKey) : null;
          const todayR = todayD && resolvedStudentId ? todayD.records[resolvedStudentId] : null;

          // TH0: KỶ LUẬT KHÓA CỨNG VẮNG KHÔNG PHÉP DO DÙNG CHUNG THIẾT BỊ ĐIỂM DANH HỘ
          if (todayR?.isLockedAbsent) {
            return (
              <div className="p-4 bg-red-100 border-2 border-red-600 rounded-xl space-y-3 text-center shadow-xs">
                <div className="flex items-center justify-center gap-2 text-red-950 font-black text-sm">
                  <ShieldAlert className="w-5 h-5 text-red-600 animate-pulse" />
                  <span>KỶ LUẬT: KHÓA VẮNG KHÔNG PHÉP DO GIAN LẬN THIẾT BỊ</span>
                </div>
                <p className="text-xs text-red-900 leading-relaxed font-semibold">
                  Hệ thống phát hiện thiết bị này đã được sử dụng để điểm danh cho học sinh khác hôm nay.
                  <br />
                  Theo quy chế răn đe gian lận điểm danh: <b>Bạn bị mặc định VẮNG KHÔNG PHÉP ở buổi này</b>.
                </p>
                <div className="p-3 bg-red-50 border border-red-300 rounded-lg text-left text-[11px] text-red-900 space-y-1.5">
                  <div><b>• Lý do kỷ luật:</b> {todayR.lockedPenaltyReason || 'Dùng chung thiết bị điểm danh nhiều học sinh (Gian lận điểm danh hộ)'}</div>
                  <div><b>• Mức phạt:</b> Khóa cứng trạng thái Vắng không phép, gửi báo cáo vi phạm trực tiếp lên BGH & GVCN.</div>
                  <div className="pt-1 border-t border-red-200 text-red-700 font-bold">
                    ⚖️ <u>Quy chế răn đe nghiêm ngặt:</u> Trạng thái này <b>KHÔNG AI CÓ THỂ THAY ĐỔI ĐƯỢC</b> (kể cả Ban Giám Hiệu hay Giáo viên chủ nhiệm).
                  </div>
                </div>
              </div>
            );
          }

          // TH1: Ban Cán Sự đã điểm danh xác nhận có mặt hộ kèm ảnh -> Hệ thống ghi nhận Có mặt ngay
          if (
            todayR?.status === 'proxy_pending' ||
            (todayR?.checkinSource === 'monitor_proxy' &&
              (todayR?.status === 'present' || todayR?.status === 'late'))
          ) {
            const isLateProxy = todayR.status === 'late';
            return (
              <div className="p-4 bg-emerald-50 border-2 border-emerald-300 rounded-xl space-y-2 text-center">
                <div className="flex items-center justify-center gap-2 text-emerald-950 font-extrabold text-sm">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  <span>
                    ✓ {isLateProxy ? 'Đi muộn' : 'Có mặt'} (Ban Cán Sự điểm danh hộ • {sessionWin.sessionLabel})
                  </span>
                </div>
                <p className="text-xs text-emerald-900 leading-relaxed font-medium">
                  Bạn đã được Ban Cán Sự lớp điểm danh hộ kèm ảnh chụp trực tiếp tại lớp lúc <b>{fmtTime(todayR.checkinTime || Date.now())}</b> (dành cho học sinh không mang điện thoại).
                  <br />
                  Hệ thống đã tự động ghi nhận trạng thái <b>{isLateProxy ? 'Đi muộn' : 'Có mặt'}</b> chính thức mà không cần chờ GVCN xác nhận.
                </p>
                {todayR.proxyPhoto && (
                  <div className="pt-1 flex flex-wrap items-center justify-center gap-1.5">
                    <span className="text-[11px] font-mono text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded border border-emerald-300">
                      Giờ chụp EXIF: {todayR.proxyPhotoCaptureTime || 'Đã ghi nhận'}
                    </span>
                    {todayR.proxyLat != null && todayR.proxyLng != null && (
                      <span className="text-[11px] font-mono text-indigo-800 bg-indigo-100 px-2 py-0.5 rounded border border-indigo-300">
                        📍 GPS: {todayR.proxyLat.toFixed(5)}, {todayR.proxyLng.toFixed(5)}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          }

          // TH2: Vắng có phép diện NỢ ĐƠN -> Hiện thông báo và nút tải ảnh bổ sung
          if (todayR?.excuseDebtType === 'owing_paper') {
            return (
              <div className="p-4 bg-amber-50 border-2 border-amber-300 rounded-xl space-y-2.5 text-center">
                <div className="flex items-center justify-center gap-2 text-amber-900 font-extrabold text-sm">
                  <FileText className="w-4 h-4 text-amber-700" />
                  <span>Bạn đang trong diện Vắng có phép (NỢ ĐƠN • {sessionWin.sessionLabel})</span>
                </div>
                <p className="text-xs text-amber-800 leading-relaxed font-medium">
                  Hạn chót bổ sung ảnh đơn theo quy định của BGH: <b>{todayR.debtSupplementDeadline || calculateSupplementDeadline(todayK, getMaxLateDays())}</b>.
                  <br />
                  Vui lòng chụp và tải ảnh đơn xin nghỉ phép lên đây để hoàn tất nghĩa vụ nợ đơn:
                </p>
                <div className="pt-1">
                  <label className="inline-flex items-center gap-2 px-4 py-2 bg-amber-700 hover:bg-amber-800 text-white rounded-xl text-xs font-bold shadow-xs cursor-pointer transition-colors">
                    <Upload className="w-4 h-4" />
                    <span>📤 Chụp / Tải ảnh bổ sung đơn ngay</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={handleStudentSupplementDebtPhoto}
                    />
                  </label>
                </div>
              </div>
            );
          }

          // TH3: Đã xin phép nghỉ học
          const hasExcuse = Boolean(
            todayR && (
              todayR.excuseReason ||
              todayR.status === 'excused_pending' ||
              todayR.status === 'excused_approved' ||
              todayR.status === 'excused_rejected'
            )
          );

          if (hasExcuse) {
            return (
              <div className="p-4 bg-[#F5E6D0]/80 border border-[#C98A3B]/40 rounded-xl space-y-1.5 text-center">
                <div className="flex items-center justify-center gap-2 text-[#7A521E] font-extrabold text-sm">
                  <FileText className="w-4 h-4 text-[#7A521E]" />
                  <span>Bạn đã xin phép nghỉ học ở {sessionWin.sessionLabel} hôm nay</span>
                </div>
                <p className="text-xs text-[#5B6A61] leading-relaxed">
                  Hệ thống không mở nút điểm danh có mặt cho bạn ở buổi này nữa. Trạng thái hôm nay được quản lý giữa <b>Vắng có phép</b> hoặc <b>Vắng không phép</b> theo phê duyệt của GVCN.
                </p>
              </div>
            );
          }

          // TH3.5: Chưa đến ngày giờ BGH bắt đầu tính điểm danh toàn trường
          const startCfg = getSchoolAttendanceStart();
          const nowK = localTimeKey();
          if (isBeforeSchoolAttendanceStart(todayK, nowK, startCfg)) {
            return (
              <div className="p-4 bg-[#FEF7EC] border-2 border-[#C98A3B]/50 rounded-xl space-y-1.5 text-center">
                <div className="flex items-center justify-center gap-2 text-[#8C5E14] font-extrabold text-sm">
                  <Clock className="w-4 h-4 text-[#C98A3B]" />
                  <span>Chưa đến ngày giờ bắt đầu tính điểm danh toàn trường</span>
                </div>
                <p className="text-xs text-[#7A521E] leading-relaxed font-medium">
                  Ban Giám Hiệu quy định hệ thống bắt đầu tính điểm danh từ <b className="font-mono">{startCfg.startTime}</b> ngày <b>{fmtDateVN(startCfg.startDate)}</b>. Hiện chưa mở điểm danh và không ghi nhận vắng mặt trước mốc này.
                </p>
              </div>
            );
          }

          // TH4: Đã qua giờ điểm danh hôm nay mà chưa điểm danh và chưa có đơn xin phép
          if (cfg && sessionWin.endTime) {
            const { endTime, lateMinutes, lateEndTime } = sessionWin;
            if (nowK > lateEndTime && (!todayR || todayR.status === 'none' || todayR.status === 'absent')) {
              return (
                <div className="p-4 bg-red-50 border-2 border-red-300 rounded-xl space-y-1.5 text-center">
                  <div className="flex items-center justify-center gap-2 text-red-900 font-extrabold text-sm">
                    <XCircle className="w-4 h-4 text-red-600" />
                    <span>
                      {lateMinutes > 0
                        ? `Vắng không phép — ${sessionWin.sessionLabel} (Tự động xác nhận do quá ${lateMinutes} phút sau khi kết thúc điểm danh)`
                        : `Vắng không phép — ${sessionWin.sessionLabel} (Tự động xác nhận do đã hết giờ điểm danh)`}
                    </span>
                  </div>
                  <p className="text-xs text-red-800 leading-relaxed font-medium">
                    {lateMinutes > 0 ? (
                      <>
                        Khung giờ điểm danh đúng giờ ({sessionWin.sessionLabel}) kết thúc lúc <b>{endTime}</b> và khung đi muộn kết thúc lúc <b>{lateEndTime}</b> (+{lateMinutes} phút).
                      </>
                    ) : (
                      <>
                        Khung giờ điểm danh ({sessionWin.sessionLabel}) kết thúc lúc <b>{endTime}</b> (ca này không áp dụng khung đi muộn).
                      </>
                    )}{' '}
                    Hệ thống đã tự động ghi nhận trạng thái <b>Vắng không phép</b>. Học sinh không thể tự điểm danh hay gửi đơn nữa, nhưng GVCN có thể trực tiếp điều chỉnh sang Vắng có phép / Nợ đơn nếu có lý do chính đáng.
                  </p>
                </div>
              );
            }
          }

          return (
            <button
              id="btnStudentCheckin"
              type="button"
              disabled={isCheckingIn}
              onClick={handleCheckin}
              className={`w-full inline-flex items-center justify-center gap-2 py-3 px-6 rounded-xl font-bold text-sm sm:text-base shadow-sm transition-all duration-150 cursor-pointer disabled:opacity-50 ${
                effectiveMode === 'extra'
                  ? 'bg-indigo-800 text-white hover:bg-indigo-900'
                  : 'bg-[#1F3B32] text-[#F4F0E4] hover:bg-[#274A3E]'
              }`}
            >
              <MapPin
                className={`w-5 h-5 ${isCheckingIn ? 'animate-bounce' : ''}`}
              />
              {isCheckingIn
                ? 'Đang kiểm tra vị trí GPS...'
                : effectiveMode === 'extra'
                ? `Điểm danh Trái buổi / Học thêm ngay (${getExtraShiftSubjectForDate(cfg, todayK)})`
                : 'Điểm danh ngay (Buổi chính khóa)'}
            </button>
          );
        })()}

        <div
          id="studentCheckinStatus"
          className={`mt-4 p-3.5 rounded-xl text-xs sm:text-sm font-semibold leading-relaxed transition-all ${
            checkinStatus.type === 'ok'
              ? 'bg-[#E1EEE8] text-[#245346] border border-[#3E7C6B]/20'
              : checkinStatus.type === 'flag'
              ? 'bg-[#F5E6D0] text-[#7A521E] border border-[#C98A3B]/30'
              : checkinStatus.type === 'err'
              ? 'bg-[#F5DED5] text-[#7A3115] border border-[#B3492F]/30'
              : 'bg-[#EEF1EC] text-[#5B6A61]'
          }`}
        >
          <div className="flex items-start gap-2">
            {checkinStatus.type === 'ok' && (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            {checkinStatus.type === 'flag' && (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            {checkinStatus.type === 'err' && (
              <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            {checkinStatus.type === 'wait' && (
              <Clock className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{checkinStatus.msg}</span>
          </div>
        </div>

        {deviceChangePrompt && (
          <div className="mt-3 p-3.5 rounded-xl bg-amber-50 border-2 border-amber-300 space-y-2.5">
            <div className="text-xs font-extrabold text-amber-950 flex items-center gap-1.5">
              <Lock className="w-4 h-4 text-amber-700 shrink-0" />
              <span>Yêu cầu GVCN duyệt chuyển sang thiết bị mới (hủy khóa máy cũ)</span>
            </div>
            <p className="text-[11px] text-amber-900 leading-relaxed">
              Nếu bạn mới đổi điện thoại, sửa máy hoặc lỡ xóa dữ liệu trình duyệt (không phải mượn máy bạn), hãy nhập lý do ngắn và bấm gửi yêu cầu cho GVCN duyệt:
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                disabled={deviceChangePrompt.sent || isSendingDeviceChange}
                value={deviceChangeReason}
                onChange={(e) => setDeviceChangeReason(e.target.value)}
                placeholder="VD: Em mới đổi điện thoại / Lỡ xóa dữ liệu Safari..."
                className="flex-1 bg-white border border-amber-300 rounded-lg px-3 py-2 text-xs text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-60"
              />
              <button
                type="button"
                disabled={deviceChangePrompt.sent || isSendingDeviceChange}
                onClick={handleRequestDeviceChange}
                className="px-4 py-2 rounded-lg text-xs font-bold bg-[#1F3B32] hover:bg-[#274A3E] text-[#F4F0E4] transition-colors cursor-pointer disabled:opacity-60 shrink-0"
              >
                {deviceChangePrompt.sent
                  ? '✓ Đã gửi yêu cầu cho GVCN'
                  : isSendingDeviceChange
                  ? 'Đang gửi...'
                  : '📲 Gửi yêu cầu đổi máy cho GVCN'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Cảnh báo nợ đơn (nếu học sinh có đơn nợ chưa bổ sung ảnh) */}
      {selectedLop && resolvedStudentId && (() => {
        const owingList = excuseHistory.filter((h) => h.excuseDebtType === 'owing_paper' && !h.excusePhoto);
        if (owingList.length === 0) return null;
        return (
          <div className="bg-amber-50 border-2 border-amber-400 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-600 text-white flex items-center justify-center font-bold text-lg shrink-0 shadow-xs">
                ⏳
              </div>
              <div className="flex-1">
                <h3 className="text-sm font-extrabold text-amber-950 flex items-center gap-2">
                  <span>Thông báo: Bạn đang có {owingList.length} ngày NỢ ĐƠN cần bổ sung ảnh!</span>
                </h3>
                <p className="text-xs text-amber-800 mt-1">
                  Theo quy định của Ban Giám Hiệu, học sinh xin phép diện <b>Nợ đơn</b> cần nộp bổ sung ảnh chụp đơn/giấy khám trong thời hạn cho phép. Vui lòng bấm vào nút dưới đây để tải ảnh bổ sung:
                </p>
              </div>
            </div>
            <div className="space-y-2 pt-1">
              {owingList.map((item) => (
                <div
                  key={item.date}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3 rounded-xl border border-amber-300 shadow-2xs"
                >
                  <div className="space-y-0.5">
                    <div className="text-xs font-bold text-[#1B241F] flex items-center gap-2">
                      <span>📅 Ngày nghỉ: {fmtDateVN(item.date)}</span>
                      <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300">
                        ⏳ Nợ đơn
                      </span>
                    </div>
                    <div className="text-[11px] text-[#5B6A61]">
                      Lý do: <span className="italic">{item.reason}</span>
                    </div>
                    <div className="text-[11px] text-amber-900 font-medium">
                      ⏰ Hạn chót BGH: <b className="text-amber-950 font-bold">{item.debtSupplementDeadline}</b>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleOpenSupplementModal(item.date)}
                    className="px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-xl transition-colors inline-flex items-center gap-1.5 self-start sm:self-auto cursor-pointer shadow-xs"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>📤 Bổ sung ảnh đơn ngay</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Card 3: Xin phép nghỉ */}
      <div className="bg-[#FBFAF5] border-[1.5px] border-[#D7DCCB] rounded-2xl p-5 sm:p-6 shadow-xs">
        <h2 className="text-base font-bold text-[#1B241F] mb-1 flex items-center gap-2">
          <FileText className="w-4 h-4 text-[#3E7C6B]" />
          Xin phép nghỉ
        </h2>
        <p className="text-xs sm:text-sm text-[#5B6A61] mb-2">
          Dùng mục này nếu bạn vắng mặt và có lý do — hỗ trợ gửi kèm ảnh chụp đơn ngay hoặc chọn diện <b>Nợ đơn</b> để bổ sung ảnh sau theo quy định BGH.
        </p>

        {selectedLop && (
          <div className="mb-4 space-y-1.5">
            {getEffectiveClassConfig(selectedLop)?.excuseDeadline && (
              <div className="text-[11px] bg-[#E1EEE8] text-[#245346] px-3 py-1.5 rounded-lg border border-[#3E7C6B]/20 font-medium">
                ⏰ <span className="font-bold">Duyệt trong ngày:</span> Trước {getEffectiveClassConfig(selectedLop)?.excuseDeadline || '17:00'}.
              </div>
            )}
            <div className="text-[11px] bg-[#F7F6F0] text-[#5B6A61] px-3 py-1.5 rounded-lg border border-[#D7DCCB] font-medium">
              ℹ️ <span className="font-bold text-[#1B241F]">Quy định nộp bù của BGH:</span> Cho phép nộp đơn bổ sung trong vòng <b className="text-[#245346]">{getMaxLateDays()} ngày</b> kể từ ngày nghỉ (kèm ảnh minh chứng).
            </div>
          </div>
        )}

        <div className="space-y-3.5">
          {/* Nếu lớp có bật điểm danh Trái buổi, cho phép chọn buổi xin nghỉ */}
          {(() => {
            const cfg = selectedLop ? getEffectiveClassConfig(selectedLop) : null;
            if (!cfg?.enableExtraShift) return null;
            return (
              <div>
                <label className="block text-xs font-bold text-[#1B241F] uppercase tracking-wider mb-1.5">
                  Buổi học xin nghỉ:
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-1.5 bg-[#EEF1EC] rounded-xl border border-[#D7DCCB]">
                  <button
                    type="button"
                    onClick={() => setExcuseSessionMode('main')}
                    className={`py-2 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                      excuseSessionMode === 'main'
                        ? 'bg-[#1F3B32] text-white shadow-xs'
                        : 'text-[#5B6A61] hover:text-[#1B241F]'
                    }`}
                  >
                    <span>☀️ Buổi học chính khóa</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExcuseSessionMode('extra')}
                    className={`py-2 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                      excuseSessionMode === 'extra'
                        ? 'bg-indigo-800 text-white shadow-xs'
                        : 'text-[#5B6A61] hover:text-[#1B241F]'
                    }`}
                  >
                    <span>📚 Buổi trái buổi / Học thêm</span>
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Lựa chọn diện Có đơn vs Nợ đơn */}
          <div>
            <label className="block text-xs font-bold text-[#1B241F] uppercase tracking-wider mb-1.5">
              Hình thức gửi đơn:
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-1.5 bg-[#EEF1EC] rounded-xl border border-[#D7DCCB]">
              <button
                type="button"
                onClick={() => setExcuseDebtType('has_paper')}
                className={`py-2 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-2 cursor-pointer ${
                  excuseDebtType === 'has_paper'
                    ? 'bg-[#1F3B32] text-white shadow-xs'
                    : 'text-[#5B6A61] hover:text-[#1B241F]'
                }`}
              >
                <span>📄 Có đơn</span>
                <span className="text-[10px] font-normal opacity-90">(Tải ảnh minh chứng ngay)</span>
              </button>
              <button
                type="button"
                onClick={() => setExcuseDebtType('owing_paper')}
                className={`py-2 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-2 cursor-pointer ${
                  excuseDebtType === 'owing_paper'
                    ? 'bg-amber-700 text-white shadow-xs'
                    : 'text-[#5B6A61] hover:text-[#1B241F]'
                }`}
              >
                <span>⏳ Nợ đơn</span>
                <span className="text-[10px] font-normal opacity-90">(Bổ sung ảnh đơn sau)</span>
              </button>
            </div>
          </div>

          {excuseDebtType === 'owing_paper' && (
            <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-xl space-y-1.5 text-xs text-amber-950">
              <div className="font-extrabold flex items-center gap-1.5 text-amber-900">
                <span>⏳ Bạn đang chọn diện NỢ ĐƠN XIN NGHỈ:</span>
              </div>
              <p className="text-[11px] text-amber-800 leading-relaxed">
                Ban Giám Hiệu cho phép học sinh nợ đơn và cần bổ sung ảnh chụp minh chứng trong vòng <b>{getMaxLateDays()} ngày</b>.
              </p>
              <div className="bg-amber-100/90 text-amber-950 p-2.5 rounded-lg border border-amber-300 font-semibold text-[11px]">
                📅 Hạn chót bổ sung ảnh đơn cho ngày <b>{fmtDateVN(excuseDate)}</b>: <b className="underline text-amber-900">{calculateSupplementDeadline(excuseDate, getMaxLateDays())}</b>
              </div>
              <p className="text-[10px] text-amber-700 italic">
                * Không bắt buộc phải tải ảnh ngay. Sau khi gửi, bạn có thể tải bổ sung ảnh trong phần "Kết quả duyệt đơn" hoặc khung thông báo nợ đơn.
              </p>
            </div>
          )}

          <div>
            <label
              htmlFor="excuseDateInput"
              className="block text-xs font-semibold text-[#1B241F] uppercase tracking-wider mb-1"
            >
              Ngày xin nghỉ
            </label>
            <input
              id="excuseDateInput"
              type="date"
              value={excuseDate}
              onChange={(e) => setExcuseDate(e.target.value)}
              className="w-full bg-white border-[1.5px] border-[#D7DCCB] rounded-lg px-3 py-2 text-sm text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
            />
          </div>

          {/* Cảnh báo hết giờ điểm danh/khóa gửi đơn sau giờ hoặc trước mốc bắt đầu BGH */}
          {(() => {
            const todayK = localDateKey();
            const nowK = localTimeKey();
            const cfg = selectedLop ? getEffectiveClassConfig(selectedLop) : null;
            const effectiveExcuseMode: 'main' | 'extra' = cfg?.enableExtraShift ? excuseSessionMode : 'main';
            const excuseWin = getEffectiveSessionConfig(cfg, effectiveExcuseMode);
            const startCfg = getSchoolAttendanceStart();
            const isBeforeSchoolStartDate = Boolean(
              startCfg.enabled && startCfg.startDate && excuseDate < startCfg.startDate
            );
            const isExpiredExcuseDate =
              !isBeforeSchoolStartDate &&
              (excuseDate < todayK ||
                (excuseDate === todayK &&
                  !isBeforeSchoolAttendanceStart(todayK, nowK, startCfg) &&
                  excuseWin.endTime &&
                  nowK > excuseWin.endTime));

            if (isBeforeSchoolStartDate) {
              return (
                <div className="p-3.5 bg-[#FEF7EC] border-2 border-[#C98A3B]/50 rounded-xl space-y-1 text-xs text-[#7A521E]">
                  <div className="font-extrabold flex items-center gap-1.5 text-[#8C5E14]">
                    <Clock className="w-4 h-4 shrink-0 text-[#C98A3B]" />
                    <span>Ngày {fmtDateVN(excuseDate)} nằm trước mốc BGH bắt đầu tính điểm danh toàn trường.</span>
                  </div>
                  <p className="text-[11px] text-[#7A521E] leading-relaxed">
                    Hệ thống toàn trường bắt đầu tính điểm danh từ <b className="font-mono">{startCfg.startTime}</b> ngày <b>{fmtDateVN(startCfg.startDate)}</b>. Học sinh không cần gửi đơn xin nghỉ cho những ngày trước mốc này.
                  </p>
                </div>
              );
            }

            if (isExpiredExcuseDate) {
              return (
                <div className="p-3.5 bg-red-50 border-2 border-red-300 rounded-xl space-y-1 text-xs text-red-900">
                  <div className="font-extrabold flex items-center gap-1.5 text-red-800">
                    <XCircle className="w-4 h-4 shrink-0 text-red-600" />
                    <span>Khung giờ điểm danh ({excuseWin.sessionLabel}) cho ngày {fmtDateVN(excuseDate)} đã kết thúc ({excuseDate === todayK ? `lúc ${excuseWin.endTime}` : 'ngày đã qua'}).</span>
                  </div>
                  <p className="text-[11px] text-red-800 leading-relaxed">
                    Hệ thống đã tự động chuyển trạng thái sang <b>Vắng không phép</b>. Học sinh không thể tự gửi đơn hoặc nợ đơn sau khung giờ này nhằm chống ngụy tạo chuyển từ Vắng không phép sang Có phép.
                  </p>
                </div>
              );
            }
            return null;
          })()}

          <div>
            <label
              htmlFor="excuseReasonInput"
              className="block text-xs font-semibold text-[#1B241F] uppercase tracking-wider mb-1"
            >
              Lý do xin nghỉ
            </label>
            <textarea
              id="excuseReasonInput"
              rows={3}
              placeholder="Vd: Bị ốm sốt cao, có giấy khám của bác sĩ..."
              value={excuseReason}
              onChange={(e) => setExcuseReason(e.target.value)}
              className="w-full bg-white border-[1.5px] border-[#D7DCCB] rounded-lg p-3 text-sm text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
            />
          </div>

          <div>
            <label
              htmlFor="excusePhotoInput"
              className="block text-xs font-semibold text-[#1B241F] uppercase tracking-wider mb-1"
            >
              {excuseDebtType === 'has_paper' ? (
                <span>Ảnh chụp đơn xin phép / Giấy tờ <b className="text-red-600">(Bắt buộc kèm ảnh)</b></span>
              ) : (
                <span>Ảnh chụp đơn xin phép / Giấy tờ <span className="text-amber-700 font-normal">(Không bắt buộc ngay - có thể bổ sung sau)</span></span>
              )}
            </label>
            <input
              ref={excusePhotoInputRef}
              id="excusePhotoInput"
              type="file"
              accept="image/*"
              onChange={async (e) => {
                const file = e.target.files?.[0] || null;
                setExcusePhotoFile(file);
                if (!file) {
                  setExcusePhotoPreview('');
                  setExcusePhotoCaptureTime('');
                  setExcusePhotoSubmitTime('');
                  return;
                }
                try {
                  const compressed = await fileToCompressedDataURL(file, 'excuse');
                  setExcusePhotoPreview(compressed);
                  const capTime = await getSafePhotoCaptureTime(file);
                  const subTime = format24hDateTime(Date.now());
                  setExcusePhotoCaptureTime(capTime);
                  setExcusePhotoSubmitTime(subTime);
                } catch (err) {
                  setExcusePhotoCaptureTime(format24hDateTime(file.lastModified));
                  setExcusePhotoSubmitTime(format24hDateTime(Date.now()));
                }
              }}
              className="text-xs text-[#5B6A61] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-[#1F3B32] file:text-[#F4F0E4] hover:file:bg-[#274A3E] cursor-pointer"
            />
            {excusePhotoPreview && (
              <div className="mt-3 p-3 bg-white border border-[#D7DCCB] rounded-xl space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-start gap-3">
                  <div className="relative w-28 h-28 rounded-lg overflow-hidden border border-[#3E7C6B] shadow-xs shrink-0">
                    <img src={excusePhotoPreview} alt="Xem trước đơn" className="w-full h-full object-cover" />
                  </div>
                  <div className="space-y-1.5 text-xs font-mono flex-1">
                    <div className="font-bold text-[#1B241F] text-xs font-sans">📷 Trích xuất thời gian từ đơn:</div>
                    <div className="bg-[#E1EEE8]/80 text-[#245346] p-1.5 rounded-lg border border-[#3E7C6B]/20">
                      <span className="font-bold font-sans text-[11px] block">1. Giờ chụp ảnh (EXIF 24h):</span>
                      <span className="text-xs font-mono font-extrabold">{excusePhotoCaptureTime || format24hDateTime(Date.now())}</span>
                    </div>
                    <div className="bg-[#F7F6F0] text-[#5B6A61] p-1.5 rounded-lg border border-[#D7DCCB]">
                      <span className="font-bold font-sans text-[11px] block">2. Giờ gửi hệ thống (24h):</span>
                      <span className="text-xs font-mono font-semibold text-amber-700 italic">⏳ Tự động xác nhận khi bấm "Gửi đơn"</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {(() => {
            const todayK = localDateKey();
            const nowK = localTimeKey();
            const cfg = selectedLop ? getEffectiveClassConfig(selectedLop) : null;
            const effectiveExcuseMode: 'main' | 'extra' = cfg?.enableExtraShift ? excuseSessionMode : 'main';
            const excuseWin = getEffectiveSessionConfig(cfg, effectiveExcuseMode);
            const startCfg = getSchoolAttendanceStart();
            const isBeforeSchoolStartDate = Boolean(
              startCfg.enabled && startCfg.startDate && excuseDate < startCfg.startDate
            );
            const isExpiredExcuseDate =
              !isBeforeSchoolStartDate &&
              (excuseDate < todayK ||
                (excuseDate === todayK &&
                  !isBeforeSchoolAttendanceStart(todayK, nowK, startCfg) &&
                  excuseWin.endTime &&
                  nowK > excuseWin.endTime));

            return (
              <button
                id="btnSendExcuseBtn"
                type="button"
                disabled={isSendingExcuse || isExpiredExcuseDate || isBeforeSchoolStartDate}
                onClick={handleSendExcuse}
                className={`w-full inline-flex items-center justify-center gap-2 py-2.5 px-5 rounded-xl font-bold text-sm shadow-xs transition-colors cursor-pointer disabled:opacity-50 ${
                  isExpiredExcuseDate || isBeforeSchoolStartDate
                    ? 'bg-gray-400 text-gray-200 cursor-not-allowed'
                    : excuseDebtType === 'owing_paper'
                    ? 'bg-amber-700 hover:bg-amber-800 text-white'
                    : 'bg-[#1F3B32] text-[#F4F0E4] hover:bg-[#274A3E]'
                }`}
              >
                <Upload className="w-4 h-4" />
                {isSendingExcuse
                  ? 'Đang gửi...'
                  : isBeforeSchoolStartDate
                  ? `Chưa đến ngày bắt đầu tính điểm danh (${fmtDateVN(startCfg.startDate)})`
                  : isExpiredExcuseDate
                  ? 'Đã hết giờ điểm danh (Không thể gửi đơn/nợ đơn)'
                  : excuseDebtType === 'owing_paper'
                  ? 'Gửi đơn xin phép (Diện Nợ đơn)'
                  : 'Gửi đơn xin phép (Có đơn kèm ảnh)'}
              </button>
            );
          })()}

          <div
            id="studentExcuseStatus"
            className={`p-3 rounded-xl text-xs font-semibold ${
              excuseStatus.type === 'ok'
                ? 'bg-[#E1EEE8] text-[#245346] border border-[#3E7C6B]/20'
                : excuseStatus.type === 'err'
                ? 'bg-[#F5DED5] text-[#7A3115] border border-[#B3492F]/30'
                : 'bg-[#EEF1EC] text-[#5B6A61]'
            }`}
          >
            {excuseStatus.msg}
          </div>
        </div>
      </div>

      {/* Ban Can Su Proxy Attendance Card (1 Ảnh = 1 Bạn) */}
      {isCurrentStudentMonitor && selectedLop && resolvedStudentId && (() => {
        const monitorWindow = checkMonitorAttendanceWindow(selectedLop, liveNowTime);
        const isMonitorLocked = !monitorWindow.allowed;
        const cfg = getEffectiveClassConfig(selectedLop);
        const effectiveMode: 'main' | 'extra' = cfg?.enableExtraShift ? studentSessionMode : 'main';
        const sessionWin = getEffectiveSessionConfig(cfg, effectiveMode);

        return (
        <div className={`bg-[#FBFAF5] border-[2px] rounded-2xl p-5 sm:p-6 shadow-md space-y-4 ${
          isMonitorLocked ? 'border-red-300' : 'border-[#3E7C6B]'
        }`}>
          <div className="flex items-center gap-2.5 pb-3 border-b border-[#D7DCCB]">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-lg ${
              isMonitorLocked ? 'bg-red-100 text-red-700' : 'bg-[#3E7C6B]/20 text-[#245346]'
            }`}>
              {isMonitorLocked ? '🔒' : '⭐'}
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-extrabold text-[#1B241F]">
                Cổng Điểm Danh Ban Cán Sự (1 Ảnh minh chứng = 1 Học sinh) — {sessionWin.sessionLabel}
              </h3>
              <p className="text-[11px] text-[#5B6A61]">
                Quy định hệ thống: Mỗi lượt điểm danh hộ yêu cầu 1 ảnh minh chứng thực tế riêng cho 1 học sinh và chỉ thực hiện trong khung giờ mở điểm danh.
              </p>
            </div>
          </div>

          {isMonitorLocked ? (
            <div className="p-3.5 rounded-xl bg-red-50 border-2 border-red-300 text-red-900 text-xs flex items-start gap-2.5">
              <Lock className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-extrabold text-red-950">
                  Cổng điểm danh hộ của Ban Cán Sự đang KHÓA ({sessionWin.sessionLabel})
                </div>
                <p className="leading-relaxed font-medium">{monitorWindow.reason}</p>
              </div>
            </div>
          ) : monitorWindow.isLateWindow ? (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex items-start gap-2">
              <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Đang trong khung <b>điểm danh muộn (+{monitorWindow.lateMinutes ?? 10} phút)</b>: từ <b>{monitorWindow.endTime}</b> đến <b>{monitorWindow.lateEndTime}</b>. Quá <b>{monitorWindow.lateEndTime}</b> hệ thống sẽ tự động khóa hoàn toàn cổng điểm danh hộ.
              </span>
            </div>
          ) : null}

          <div className={`space-y-4 ${isMonitorLocked ? 'opacity-60 pointer-events-none select-none' : ''}`}>
            {/* Bước 1: Chọn 1 học sinh */}
            <div>
              <label className="block text-xs font-bold text-[#1B241F] mb-1.5 uppercase tracking-wider">
                1. Chọn 1 học sinh cần điểm danh hộ trong lớp ({sessionWin.sessionLabel}):
              </label>
              <select
                value={selectedProxyStudentId}
                onChange={(e) => setSelectedProxyStudentId(e.target.value)}
                disabled={isMonitorLocked}
                className="w-full bg-white border-2 border-[#D7DCCB] rounded-xl px-3.5 py-2.5 text-xs font-bold text-[#1B241F] focus:outline-none focus:border-[#3E7C6B] disabled:bg-slate-100 disabled:cursor-not-allowed"
              >
                <option value="">-- Bấm vào đây để chọn 1 học sinh --</option>
                {rosterForMonitor.map((s) => {
                  const todayKey = buildSessionDateKey(localDateKey(), effectiveMode);
                  const freshDay = getDayData(selectedLop, todayKey);
                  const rec = freshDay?.records?.[s.id];
                  const isGps = rec?.status === 'present' && rec?.checkinSource === 'gps';
                  const isPending = rec?.status === 'proxy_pending';
                  const isApproved = rec?.status === 'present' || rec?.status === 'late';
                  const isExcuse = Boolean(
                    rec?.excuseReason ||
                    rec?.status === 'excused_pending' ||
                    rec?.status === 'excused_approved' ||
                    rec?.status === 'excused_rejected'
                  );

                  let statusText = ' (Chưa điểm danh)';
                  if (isExcuse) statusText = ' (Đã xin phép nghỉ học - Không thể chọn)';
                  else if (isGps) statusText = ' (Đã tự điểm danh GPS - Không thể chọn)';
                  else if (isPending) statusText = ' (⏳ Đã gửi - Chờ GVCN duyệt)';
                  else if (isApproved) statusText = ' (✓ Đã có mặt)';

                  return (
                    <option key={s.id} value={s.id} disabled={isGps || isExcuse}>
                      {s.id} - {s.name} {statusText}
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Bước 2: Tải ảnh minh chứng riêng */}
            <div>
              <label className="block text-xs font-bold text-[#1B241F] mb-1.5 uppercase tracking-wider">
                2. Chụp/Tải ảnh minh chứng thực tế tại lớp cho bạn này (Bắt buộc 1 ảnh):
              </label>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={isMonitorLocked}
                  onClick={() => monitorPhotoInputRef.current?.click()}
                  className="px-4 py-2.5 bg-[#3E7C6B] hover:bg-[#346a5b] text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shadow-xs inline-flex items-center gap-1.5 disabled:bg-gray-400 disabled:cursor-not-allowed"
                >
                  <Upload className="w-4 h-4" />
                  <span>Chụp / Tải Ảnh Minh Chứng</span>
                </button>
                <input
                  type="file"
                  ref={monitorPhotoInputRef}
                  onChange={handleMonitorPhotoUpload}
                  accept="image/*"
                  capture="environment"
                  disabled={isMonitorLocked}
                  className="hidden"
                />
                {monitorPhotoFile && (
                  <span className="text-xs text-emerald-700 font-semibold truncate max-w-[200px]">
                    {monitorPhotoFile.name}
                  </span>
                )}
              </div>

              {monitorPhotoPreview && (
                <div className="mt-3 p-3.5 bg-white border-2 border-[#3E7C6B]/40 rounded-xl shadow-xs space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                    <div className="relative w-36 h-36 rounded-xl overflow-hidden border-2 border-[#3E7C6B] shadow-xs shrink-0">
                      <img src={monitorPhotoPreview} alt="Minh chứng" className="w-full h-full object-cover" />
                    </div>
                    <div className="space-y-2 text-xs font-mono flex-1">
                      <div className="font-bold text-[#1B241F] text-xs font-sans flex items-center gap-1.5">
                        <Clock className="w-4 h-4 text-[#3E7C6B]" />
                        <span>Thông tin trích xuất tự động từ tệp ảnh (EXIF):</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        <div className="bg-[#E1EEE8]/80 text-[#245346] border border-[#3E7C6B]/30 p-2 rounded-lg">
                          <span className="font-bold font-sans text-[10px] block text-[#1F3B32]">1. Giờ chụp ảnh (EXIF gốc):</span>
                          <span className="text-[11px] font-mono font-extrabold">
                            {monitorPhotoMeta?.dateTimeOriginal || monitorPhotoCaptureTime || format24hDateTime(monitorPhotoFile?.lastModified)}
                          </span>
                          {!monitorPhotoMeta?.hasExif && (
                            <span className="block font-sans text-[10px] text-amber-800 mt-0.5">
                              (Không có EXIF gốc — lấy theo giờ tệp)
                            </span>
                          )}
                        </div>
                        <div className="bg-[#EEF1E7] text-[#1B241F] border border-[#D7DCCB] p-2 rounded-lg">
                          <span className="font-bold font-sans text-[10px] block text-[#5B6A61]">2. Vị trí GPS nhúng trong ảnh:</span>
                          {monitorPhotoMeta?.exifLat != null && monitorPhotoMeta?.exifLng != null ? (
                            <span className="text-[11px] font-mono font-extrabold text-emerald-800">
                              📍 {monitorPhotoMeta.exifLat.toFixed(5)}, {monitorPhotoMeta.exifLng.toFixed(5)}
                            </span>
                          ) : (
                            <span className="text-[10px] font-sans font-semibold text-amber-800">
                              Chưa có GPS trong EXIF (sẽ gắn GPS máy BCS lúc gửi)
                            </span>
                          )}
                        </div>
                        <div className="bg-[#EEF1E7] text-[#1B241F] border border-[#D7DCCB] p-2 rounded-lg">
                          <span className="font-bold font-sans text-[10px] block text-[#5B6A61]">3. Thiết bị & Phần mềm chụp:</span>
                          <span className="text-[11px] font-sans font-bold text-[#1B241F] block truncate">
                            {[monitorPhotoMeta?.cameraMake, monitorPhotoMeta?.cameraModel].filter(Boolean).join(' ') || 'Không rõ thiết bị (thiếu EXIF)'}
                          </span>
                          {monitorPhotoMeta?.software && (
                            <span className={`text-[10px] font-sans block truncate ${monitorPhotoMeta.isEditedSoftware ? 'text-red-700 font-bold' : 'text-[#5B6A61]'}`}>
                              {monitorPhotoMeta.isEditedSoftware ? '⚠️ Phần mềm chỉnh sửa: ' : 'HĐH/PM: '}
                              {monitorPhotoMeta.software}
                            </span>
                          )}
                        </div>
                        <div className="bg-[#EEF1E7] text-[#1B241F] border border-[#D7DCCB] p-2 rounded-lg">
                          <span className="font-bold font-sans text-[10px] block text-[#5B6A61]">4. Thông số tệp ảnh gốc:</span>
                          <span className="text-[11px] font-mono font-bold text-[#1B241F] block">
                            {monitorPhotoMeta?.imageWidth && monitorPhotoMeta?.imageHeight
                              ? `${monitorPhotoMeta.imageWidth}×${monitorPhotoMeta.imageHeight} px`
                              : '—'}
                            {monitorPhotoMeta?.fileSizeKB ? ` • ${monitorPhotoMeta.fileSizeKB} KB` : ''}
                          </span>
                          <span className="text-[10px] font-sans text-amber-700 italic">
                            ⏳ Giờ gửi & đối chiếu GPS xác nhận khi bấm Gửi
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setMonitorPhotoFile(null);
                          setMonitorPhotoPreview('');
                          setMonitorPhotoCaptureTime('');
                          setMonitorPhotoSubmitTime('');
                          setMonitorPhotoMeta(null);
                          setMonitorStatus({ type: 'wait', msg: 'Đã xóa ảnh minh chứng. Vui lòng chọn ảnh mới.' });
                        }}
                        className="mt-1 px-3 py-1.5 bg-red-500/10 hover:bg-red-500/20 text-red-600 border border-red-300 rounded-xl text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 font-sans"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Xóa ảnh</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 ${
              monitorStatus.type === 'ok' ? 'bg-[#E1EEE8] text-[#245346] border border-[#3E7C6B]/40' :
              monitorStatus.type === 'err' ? 'bg-[#F5DED5] text-[#7A3115] border border-red-300' :
              'bg-[#FEF7EC] text-[#8C5E14] border border-[#C98A3B]/40'
            }`}>
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{monitorStatus.msg}</span>
            </div>

            {/* Bước 3: Nút gửi */}
            <button
              type="button"
              onClick={handleSubmitMonitorAttendance}
              disabled={isMonitorLocked || isSubmittingMonitor || !selectedProxyStudentId || !monitorPhotoPreview}
              className={`w-full py-3 text-white rounded-xl text-xs sm:text-sm font-extrabold shadow-sm transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 ${
                isMonitorLocked ? 'bg-gray-500' : 'bg-[#1F3B32] hover:bg-[#274A3E]'
              }`}
            >
              {isMonitorLocked ? <Lock className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
              <span>
                {isMonitorLocked
                  ? monitorWindow.shortReason || 'Đã hết giờ điểm danh — Không thể điểm danh hộ'
                  : isSubmittingMonitor
                  ? 'Đang gửi...'
                  : selectedProxyStudentId
                  ? `Gửi điểm danh hộ kèm ảnh cho ${rosterForMonitor.find(s => s.id === selectedProxyStudentId)?.name || 'học sinh đã chọn'}`
                  : 'Vui lòng chọn 1 học sinh & chụp ảnh minh chứng'}
              </span>
            </button>
          </div>
        </div>
        );
      })()}

      {/* Card 4: Lịch sử & Kết quả duyệt đơn */}
      {selectedLop && resolvedStudentId && (
        <div className="bg-[#FBFAF5] border-[1.5px] border-[#D7DCCB] rounded-2xl p-5 sm:p-6 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="text-base font-bold text-[#1B241F] flex items-center gap-2">
              <History className="w-4 h-4 text-[#3E7C6B]" />
              Kết quả duyệt đơn
            </h2>
            <button
              type="button"
              disabled={isLoadingExcuseHistory}
              onClick={async () => {
                if (!selectedLop || !resolvedStudentId || isLoadingExcuseHistory) return;
                setIsLoadingExcuseHistory(true);
                try {
                  await syncStudentSelfCheckins(selectedLop, resolvedStudentId, true);
                  updateInfoAndMatchStudent();
                } finally {
                  setIsLoadingExcuseHistory(false);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#3E7C6B]/40 bg-white hover:bg-[#E1EEE8]/60 text-xs font-semibold text-[#245346] transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingExcuseHistory ? 'animate-spin' : ''}`} />
              <span>{isLoadingExcuseHistory ? 'Đang tải...' : 'Tải lịch sử từ máy chủ'}</span>
            </button>
          </div>
          
          {excuseHistory.length === 0 ? (
            <p className="text-sm text-[#5B6A61] italic">
              Chưa có đơn xin phép nào trên thiết bị này. Nếu bạn từng gửi đơn trước đó, bấm "Tải lịch sử từ máy chủ" để xem trạng thái duyệt.
            </p>
          ) : (
            <div className="space-y-3">
              {excuseHistory.map((req, idx) => {
                const isOwing = req.excuseDebtType === 'owing_paper';
                const hasPhoto = Boolean(req.excusePhoto);
                return (
                  <div key={idx} className="bg-white border border-[#D7DCCB] rounded-xl p-3.5 flex flex-col gap-2.5 shadow-2xs">
                    <div className="flex justify-between items-start gap-2">
                      <div>
                        <div className="text-xs font-bold text-[#1B241F] flex items-center gap-2">
                          <span>Ngày xin nghỉ: {fmtDateVN(req.date)}</span>
                          {isOwing ? (
                            <span className="inline-flex items-center gap-1 bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold px-2 py-0.5 rounded-md">
                              ⏳ Nợ đơn
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 bg-emerald-100 text-emerald-900 border border-emerald-300 text-[10px] font-bold px-2 py-0.5 rounded-md">
                              📄 Có đơn
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#5B6A61] mt-0.5">Gửi lúc: {fmtTime(req.submittedAt)}</div>
                      </div>
                      <div className="shrink-0">
                        {req.status === 'excused_pending' && (
                          <span className="inline-flex items-center gap-1 bg-[#EEF1EC] text-[#5B6A61] text-[10px] font-bold px-2 py-1 rounded-md">
                            <Clock className="w-3 h-3" /> Đang chờ duyệt
                          </span>
                        )}
                        {req.status === 'excused_approved' && (
                          <span className="inline-flex items-center gap-1 bg-[#E1EEE8] text-[#245346] text-[10px] font-bold px-2 py-1 rounded-md">
                            <CheckCircle2 className="w-3 h-3" /> Đã duyệt
                          </span>
                        )}
                        {req.status === 'excused_rejected' && (
                          <span className="inline-flex items-center gap-1 bg-[#F5DED5] text-[#7A3115] text-[10px] font-bold px-2 py-1 rounded-md">
                            <XCircle className="w-3 h-3" /> Bị từ chối
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-xs text-[#5B6A61] bg-[#F7F6F0] p-2.5 rounded-lg border border-[#D7DCCB]/60 space-y-1">
                      <div>
                        <span className="font-semibold text-[#1B241F]">Lý do:</span> {req.reason}
                      </div>
                      {isOwing && (
                        <div className="text-amber-900 font-medium text-[11px] pt-0.5">
                          ⏰ Hạn chót nộp bù BGH: <b className="font-bold underline">{req.debtSupplementDeadline}</b>
                        </div>
                      )}
                    </div>

                    {/* Hiển thị ảnh minh chứng hoặc nút Bổ sung ảnh nếu đang nợ đơn */}
                    {hasPhoto ? (
                      <div className="flex items-center gap-3 bg-[#E1EEE8]/40 p-2 rounded-lg border border-[#3E7C6B]/20">
                        <ResolvedPhotoImg
                          src={req.excusePhoto}
                          alt="Ảnh đơn"
                          className="w-12 h-12 object-cover rounded-md border border-[#3E7C6B] shrink-0"
                        />
                        <div className="text-[11px] text-[#245346] space-y-0.5 font-mono">
                          <div className="font-bold font-sans flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#3E7C6B]" />
                            <span>Đã có ảnh minh chứng</span>
                          </div>
                          <div>Giờ chụp EXIF 24h: {req.excusePhotoCaptureTime || 'Đã lưu'}</div>
                        </div>
                      </div>
                    ) : isOwing ? (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 bg-amber-50 rounded-lg border border-amber-300">
                        <span className="text-xs text-amber-900 font-semibold">
                          ⚠️ Chưa có ảnh minh chứng đơn xin phép
                        </span>
                        <button
                          type="button"
                          onClick={() => handleOpenSupplementModal(req.date)}
                          className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold transition-colors inline-flex items-center gap-1.5 self-start sm:self-auto cursor-pointer shadow-xs"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>Bổ sung ảnh đơn ngay</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Modal Bổ sung ảnh đơn nợ */}
      {supplementModalDate && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[#FBFAF5] border-2 border-[#3E7C6B] rounded-2xl max-w-lg w-full p-5 sm:p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#D7DCCB]">
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-amber-700" />
                <h3 className="text-base font-extrabold text-[#1B241F]">
                  Bổ sung ảnh đơn xin nghỉ (Nợ đơn)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSupplementModalDate(null)}
                className="text-[#5B6A61] hover:text-[#1B241F] font-bold text-lg p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3">
              <div className="bg-amber-50 border border-amber-300 p-3 rounded-xl text-xs text-amber-950 space-y-1">
                <div>
                  Học sinh: <b>{studentName}</b> ({studentId}) — Lớp: <b>{selectedLop}</b>
                </div>
                <div>
                  Ngày xin nghỉ nợ đơn: <b>{fmtDateVN(supplementModalDate)}</b>
                </div>
                <div className="font-semibold text-amber-900">
                  ⏰ Hạn chót nộp bù BGH: <b>{calculateSupplementDeadline(supplementModalDate, getMaxLateDays())}</b>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#1B241F] mb-1.5 uppercase tracking-wider">
                  Chọn hoặc chụp ảnh đơn xin nghỉ / Giấy khám bệnh:
                </label>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => supplementInputRef.current?.click()}
                    className="px-4 py-2.5 bg-[#3E7C6B] hover:bg-[#346a5b] text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shadow-xs inline-flex items-center gap-1.5"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Chụp / Tải Ảnh Minh Chứng</span>
                  </button>
                  <input
                    type="file"
                    ref={supplementInputRef}
                    onChange={handleSupplementFileChange}
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                  />
                  {supplementFile && (
                    <span className="text-xs text-emerald-700 font-semibold truncate max-w-[200px]">
                      {supplementFile.name}
                    </span>
                  )}
                </div>
              </div>

              {supplementPreview && (
                <div className="p-3 bg-white border border-[#D7DCCB] rounded-xl space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-start gap-3">
                    <div className="relative w-28 h-28 rounded-lg overflow-hidden border border-[#3E7C6B] shadow-xs shrink-0">
                      <img src={supplementPreview} alt="Xem trước đơn" className="w-full h-full object-cover" />
                    </div>
                    <div className="space-y-1.5 text-xs font-mono flex-1">
                      <div className="font-bold text-[#1B241F] text-xs font-sans">📷 Trích xuất thời gian từ ảnh:</div>
                      <div className="bg-[#E1EEE8]/80 text-[#245346] p-1.5 rounded-lg border border-[#3E7C6B]/20">
                        <span className="font-bold font-sans text-[11px] block">1. Giờ chụp ảnh (EXIF 24h):</span>
                        <span className="text-xs font-mono font-extrabold">{supplementCaptureTime || format24hDateTime(supplementFile?.lastModified)}</span>
                      </div>
                      <div className="bg-[#F7F6F0] text-[#5B6A61] p-1.5 rounded-lg border border-[#D7DCCB]">
                        <span className="font-bold font-sans text-[11px] block">2. Giờ gửi hệ thống (24h):</span>
                        <span className="text-xs font-mono font-semibold text-amber-700 italic">⏳ Xác nhận khi bấm nút Lưu</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#D7DCCB]">
              <button
                type="button"
                onClick={() => setSupplementModalDate(null)}
                className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs font-bold transition-colors cursor-pointer"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                disabled={isSubmittingSupplement || !supplementPreview}
                onClick={handleConfirmSupplementPhoto}
                className="px-5 py-2 bg-[#1F3B32] hover:bg-[#274A3E] text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shadow-xs disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{isSubmittingSupplement ? 'Đang lưu ảnh...' : 'Xác nhận nộp minh chứng'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
