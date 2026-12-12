import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  FileSpreadsheet,
  Printer,
  Calendar,
  ChevronLeft,
  ChevronRight,
  School,
  Users,
  AlertTriangle,
  FileText,
  Layers,
  Clock,
  Filter,
  Save,
  RotateCcw,
  CheckCircle2,
  Sun,
  Camera,
} from 'lucide-react';
import {
  getAttendanceReport,
  getSchoolAttendanceReport,
  getDetailedAbsenceRecords,
  getAllDetailedAbsenceRecords,
  getReportModeLabel,
  getLopList,
  fmtDateVN,
  format24hDateTime,
  getSchoolName,
  getSchoolAttendanceStart,
  getBghReportPreset,
  getWeekRange,
  localDateKey,
} from '../utils/storage';
import {
  syncSaveBghReportPreset,
  syncFromFirestore,
  syncTeacherClassContext,
} from '../utils/firestoreSync';
import {
  ReportMode,
  ReportShiftFilter,
  ReportStatusFilter,
  ReportFilterConfig,
  ClassAttendanceReport,
  SchoolAttendanceReport,
  DetailedAbsenceRecord,
} from '../types';
import { Time24Input } from './Time24Input';
import { ResolvedPhotoImg } from './ResolvedPhotoImg';
import { resolvePhotosBatch } from '../utils/photoStore';

interface ReportsModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedLop: string; // class name or 'ALL'
  isAdmin?: boolean;
}

const WEEKDAY_ITEMS: { value: number; short: string; full: string }[] = [
  { value: 1, short: 'Thứ 2', full: 'Thứ Hai' },
  { value: 2, short: 'Thứ 3', full: 'Thứ Ba' },
  { value: 3, short: 'Thứ 4', full: 'Thứ Tư' },
  { value: 4, short: 'Thứ 5', full: 'Thứ Năm' },
  { value: 5, short: 'Thứ 6', full: 'Thứ Sáu' },
  { value: 6, short: 'Thứ 7', full: 'Thứ Bảy' },
  { value: 0, short: 'CN', full: 'Chủ Nhật' },
];

export const ReportsModal: React.FC<ReportsModalProps> = ({
  isOpen,
  onClose,
  selectedLop: initialLop,
  isAdmin = false,
}) => {
  const todayStr = localDateKey();
  const currentMonthStr = todayStr.substring(0, 7);
  const defaultWeek = getWeekRange(todayStr);

  const [currentLop, setCurrentLop] = useState<string>(initialLop || (isAdmin ? 'ALL' : ''));
  const [reportMode, setReportMode] = useState<ReportMode>(isAdmin ? 'week' : 'month');
  const [targetValue, setTargetValue] = useState<string>(isAdmin ? todayStr : currentMonthStr);

  // Advanced / Configurable Report Filter States (for BGH & Teachers)
  const [customStartDate, setCustomStartDate] = useState<string>(defaultWeek.start);
  const [customEndDate, setCustomEndDate] = useState<string>(defaultWeek.end);
  const [weekdays, setWeekdays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [shiftFilter, setShiftFilter] = useState<ReportShiftFilter>('all');
  const [enableTimeFilter, setEnableTimeFilter] = useState<boolean>(false);
  const [startTime, setStartTime] = useState<string>('06:30');
  const [endTime, setEndTime] = useState<string>('17:30');
  const [statusFilter, setStatusFilter] = useState<ReportStatusFilter>('all');

  const [classReport, setClassReport] = useState<ClassAttendanceReport | null>(null);
  const [schoolReport, setSchoolReport] = useState<SchoolAttendanceReport | null>(null);
  const [detailedRecords, setDetailedRecords] = useState<DetailedAbsenceRecord[]>([]);
  const [classList, setClassList] = useState<string[]>([]);
  const [bannerFeedback, setBannerFeedback] = useState<{
    type: 'success' | 'error';
    msg: string;
  } | null>(null);

  const activeFilter: ReportFilterConfig = useMemo(
    () => ({
      startDate: customStartDate,
      endDate: customEndDate,
      weekdays,
      shiftFilter,
      enableTimeFilter,
      startTime,
      endTime,
      statusFilter,
    }),
    [
      customStartDate,
      customEndDate,
      weekdays,
      shiftFilter,
      enableTimeFilter,
      startTime,
      endTime,
      statusFilter,
    ]
  );

  // Load saved BGH report preset & class list when modal opens
  useEffect(() => {
    if (isOpen) {
      const allLop = getLopList();
      setClassList(allLop);
      setBannerFeedback(null);

      if (initialLop) {
        setCurrentLop(initialLop);
      } else if (isAdmin) {
        setCurrentLop('ALL');
      } else if (allLop.length > 0) {
        setCurrentLop(allLop[0]);
      }

      if (isAdmin) {
        const preset = getBghReportPreset();
        const mode = preset.reportMode || 'week';
        setReportMode(mode);
        if (mode === 'day' || mode === 'week' || mode === 'custom') {
          setTargetValue(todayStr);
        } else if (mode === 'month') {
          setTargetValue(currentMonthStr);
        } else if (mode === 'semester') {
          const currentMonth = new Date().getMonth() + 1;
          setTargetValue([9, 10, 11, 12, 1].includes(currentMonth) ? 'HK1' : 'HK2');
        }
        setCustomStartDate(preset.startDate || defaultWeek.start);
        setCustomEndDate(preset.endDate || defaultWeek.end);
        setWeekdays(
          Array.isArray(preset.weekdays) && preset.weekdays.length > 0
            ? preset.weekdays
            : [1, 2, 3, 4, 5]
        );
        setShiftFilter(preset.shiftFilter || 'all');
        setEnableTimeFilter(Boolean(preset.enableTimeFilter));
        setStartTime(preset.startTime || '06:30');
        setEndTime(preset.endTime || '17:30');
        setStatusFilter(preset.statusFilter || 'all');
      }

      // Pull authoritative historical data from Cloud Firestore on demand when opening ReportsModal
      // (cached with TTL cooldown so reopening within a few minutes costs 0 extra Firestore reads)
      const refreshFromCloud = async () => {
        if (isAdmin) {
          await syncFromFirestore(false, { includeHistory: true });
        } else if (initialLop && initialLop !== 'ALL') {
          await syncTeacherClassContext(initialLop, false, { includeHistory: true });
        }
        setClassList(getLopList());
      };
      void refreshFromCloud();
    }
  }, [isOpen, initialLop, isAdmin]);

  // Handle mode switch and reset default targetValue
  const handleModeChange = (newMode: ReportMode) => {
    setReportMode(newMode);
    setBannerFeedback(null);
    if (newMode === 'day' || newMode === 'week') {
      setTargetValue(todayStr);
    } else if (newMode === 'month') {
      setTargetValue(currentMonthStr);
    } else if (newMode === 'semester') {
      const currentMonth = new Date().getMonth() + 1;
      setTargetValue([9, 10, 11, 12, 1].includes(currentMonth) ? 'HK1' : 'HK2');
    } else if (newMode === 'custom') {
      const w = getWeekRange(todayStr);
      setCustomStartDate((prev) => prev || w.start);
      setCustomEndDate((prev) => prev || w.end);
      setTargetValue(todayStr);
    }
  };

  const toggleWeekday = (dayVal: number) => {
    setWeekdays((prev) => {
      if (prev.includes(dayVal)) {
        if (prev.length === 1) return prev; // Keep at least 1 day selected
        return prev.filter((d) => d !== dayVal);
      }
      return [...prev, dayVal];
    });
  };

  const handleSavePreset = async () => {
    const saved = await syncSaveBghReportPreset({
      reportMode,
      startDate: customStartDate,
      endDate: customEndDate,
      weekdays,
      shiftFilter,
      enableTimeFilter,
      startTime,
      endTime,
      statusFilter,
    });
    setBannerFeedback({
      type: saved ? 'success' : 'error',
      msg: saved
        ? 'Đã lưu & đồng bộ cấu hình thời gian xuất báo cáo mặc định cho Ban Giám Hiệu trên toàn bộ máy tính!'
        : 'Đã lưu tạm trên máy này nhưng chưa đồng bộ được lên máy chủ. Vui lòng kiểm tra mạng và bấm lưu lại.',
    });
  };

  const handleResetFilters = () => {
    const w = getWeekRange(todayStr);
    setReportMode('week');
    setTargetValue(todayStr);
    setCustomStartDate(w.start);
    setCustomEndDate(w.end);
    setWeekdays([1, 2, 3, 4, 5]);
    setShiftFilter('all');
    setEnableTimeFilter(false);
    setStartTime('06:30');
    setEndTime('17:30');
    setStatusFilter('all');
    setBannerFeedback({
      type: 'success',
      msg: 'Đã đặt lại bộ lọc về mặc định (Theo tuần • Thứ 2 – Thứ 6 • Toàn trường).',
    });
  };

  const refreshReportData = () => {
    if (currentLop === 'ALL') {
      const sReport = getSchoolAttendanceReport(reportMode, targetValue, activeFilter);
      setSchoolReport(sReport);
      setClassReport(null);
      const absences = getAllDetailedAbsenceRecords(reportMode, targetValue, activeFilter);
      setDetailedRecords(absences);
    } else if (currentLop) {
      const cReport = getAttendanceReport(currentLop, reportMode, targetValue, activeFilter);
      setClassReport(cReport);
      setSchoolReport(null);
      const absences = getDetailedAbsenceRecords(currentLop, reportMode, targetValue, activeFilter);
      setDetailedRecords(absences);
    }
  };

  // Re-generate report on dependencies change and live storage updates
  useEffect(() => {
    if (!isOpen) return;
    refreshReportData();

    const handleStorageUpdate = () => {
      setClassList(getLopList());
      refreshReportData();
    };
    window.addEventListener('app_storage_updated', handleStorageUpdate);
    window.addEventListener('storage', handleStorageUpdate);
    return () => {
      window.removeEventListener('app_storage_updated', handleStorageUpdate);
      window.removeEventListener('storage', handleStorageUpdate);
    };
  }, [isOpen, currentLop, reportMode, targetValue, activeFilter]);

  // Shift day/week helper
  const handleShiftDate = (days: number) => {
    if (reportMode !== 'day' && reportMode !== 'week') return;
    try {
      const parts = targetValue.split('-');
      const d = new Date(
        parseInt(parts[0], 10),
        parseInt(parts[1], 10) - 1,
        parseInt(parts[2], 10)
      );
      d.setDate(d.getDate() + days);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const dt = String(d.getDate()).padStart(2, '0');
      setTargetValue(`${y}-${m}-${dt}`);
    } catch (e) {
      console.error(e);
    }
  };

  const formatExportTimestamp = () => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}, ${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
  };

  const getShiftLabel = (shift?: 'morning' | 'afternoon' | 'extra') => {
    if (shift === 'afternoon') return 'Ca chiều';
    if (shift === 'extra') return 'Ca trái buổi / Học thêm';
    return 'Ca sáng';
  };

  const getStatusTitleLabel = () => {
    if (statusFilter === 'excused_only') return 'DANH SÁCH HỌC SINH VẮNG CÓ PHÉP';
    if (statusFilter === 'unexcused_only') return 'DANH SÁCH HỌC SINH VẮNG KHÔNG PHÉP';
    if (statusFilter === 'owing_paper') return 'DANH SÁCH HỌC SINH ĐANG NỢ ĐƠN XIN PHÉP';
    if (statusFilter === 'paid_paper') return 'DANH SÁCH HỌC SINH ĐÃ TRẢ / ĐÃ NỘP ĐƠN XIN PHÉP';
    if (statusFilter === 'proxy_checkin')
      return 'DANH SÁCH HỌC SINH ĐIỂM DANH HỘ (KÈM ẢNH CHỤP & THÔNG TIN EXIF)';
    if (statusFilter === 'late_only') return 'DANH SÁCH HỌC SINH ĐI MUỘN';
    if (statusFilter === 'all_absent') return 'DANH SÁCH HỌC SINH VẮNG MẶT (CÓ PHÉP & KHÔNG PHÉP)';
    return 'BÁO CÁO TỔNG HỢP ĐIỂM DANH, VẮNG PHÉP, NỢ/TRẢ ĐƠN & ĐIỂM DANH HỘ';
  };

  const formatStatusBadgeInfo = (r: DetailedAbsenceRecord) => {
    const isProxy =
      r.status === 'proxy_pending' ||
      r.checkinSource === 'monitor_proxy' ||
      Boolean(r.proxyPhoto);

    if (r.status === 'proxy_pending') {
      return {
        text: 'BCS điểm danh hộ (Chờ duyệt)',
        pdfClass: 'status-proxy',
        uiBg: 'bg-indigo-50 text-indigo-800 border-indigo-300',
      };
    }
    if (r.status === 'present' && isProxy) {
      return {
        text: 'Có mặt (BCS điểm danh hộ)',
        pdfClass: 'status-proxy',
        uiBg: 'bg-emerald-50 text-emerald-800 border-emerald-300',
      };
    }
    if (r.status === 'late') {
      return {
        text: isProxy ? 'Đi muộn (BCS điểm danh hộ)' : 'Đi muộn',
        pdfClass: 'status-excused',
        uiBg: 'bg-amber-50 text-amber-800 border-amber-300',
      };
    }
    if (r.status === 'excused_approved') {
      return {
        text: 'Có phép (Đã duyệt)',
        pdfClass: 'status-excused',
        uiBg: 'bg-amber-50 text-amber-700 border-amber-200',
      };
    }
    if (r.status === 'excused_pending') {
      return {
        text: 'Chờ duyệt phép',
        pdfClass: 'status-excused',
        uiBg: 'bg-blue-50 text-blue-700 border-blue-200',
      };
    }
    if (r.status === 'excused_rejected') {
      return {
        text: 'Từ chối phép (Vắng KP)',
        pdfClass: 'status-absent',
        uiBg: 'bg-red-50 text-red-700 border-red-200',
      };
    }
    if (r.isLockedAbsent) {
      return {
        text: 'Vắng không phép (Khóa cứng)',
        pdfClass: 'status-absent',
        uiBg: 'bg-red-100 text-red-900 border-red-400',
      };
    }
    return {
      text: 'Vắng không phép',
      pdfClass: 'status-absent',
      uiBg: 'bg-red-50 text-red-700 border-red-200',
    };
  };

  // Helper to format debt / returned paper status
  const getDebtPaperStatusInfo = (r: DetailedAbsenceRecord) => {
    if (r.excuseDebtType === 'owing_paper') {
      const deadlineStr = r.debtSupplementDeadline
        ? ` (Hạn trả đơn: ${fmtDateVN(r.debtSupplementDeadline)})`
        : '';
      return {
        label: `Đang nợ đơn xin phép${deadlineStr}`,
        shortLabel: 'Đang nợ đơn',
        deadline: r.debtSupplementDeadline ? fmtDateVN(r.debtSupplementDeadline) : '',
        colorClass: 'text-red-700 bg-red-50 border-red-200',
      };
    }
    if (
      r.excuseDebtType === 'has_paper' ||
      (Boolean(r.excusePhoto) &&
        (r.status === 'excused_approved' || r.status === 'excused_pending'))
    ) {
      const lateNote = r.isLateExcuse ? ' (Đã trả/bổ sung đơn)' : ' (Đã nộp đủ đơn)';
      return {
        label: `Đã trả / nộp đơn xin phép${lateNote}`,
        shortLabel: r.isLateExcuse ? 'Đã trả đơn (Bổ sung)' : 'Đã nộp đủ đơn',
        deadline: r.debtSupplementDeadline ? fmtDateVN(r.debtSupplementDeadline) : '',
        colorClass: 'text-emerald-800 bg-emerald-50 border-emerald-200',
      };
    }
    if (r.isLockedAbsent && r.lockedPenaltyReason) {
      return {
        label: `Quá hạn nợ đơn / Khóa vắng KP (${r.lockedPenaltyReason})`,
        shortLabel: 'Quá hạn nợ đơn (Khóa KP)',
        deadline: r.debtSupplementDeadline ? fmtDateVN(r.debtSupplementDeadline) : '',
        colorClass: 'text-red-900 bg-red-100 border-red-300',
      };
    }
    return null;
  };

  // Helper to extract comprehensive photo & EXIF metadata lines
  const getPhotoInfoLines = (r: DetailedAbsenceRecord) => {
    const lines: string[] = [];
    const meta = r.proxyPhotoMetadata;

    const captureTime =
      meta?.dateTimeOriginal || r.proxyPhotoCaptureTime || r.excusePhotoCaptureTime || '';
    if (captureTime) {
      lines.push(`Giờ chụp gốc (EXIF): ${captureTime}`);
    }

    if (meta) {
      if (meta.cameraMake || meta.cameraModel) {
        lines.push(
          `Thiết bị chụp: ${[meta.cameraMake, meta.cameraModel].filter(Boolean).join(' ')}${
            meta.software ? ` (Phần mềm: ${meta.software})` : ''
          }`
        );
      } else if (meta.software) {
        lines.push(`Phần mềm xử lý ảnh: ${meta.software}`);
      }

      if (meta.captureToSubmitDiffMin !== null && meta.captureToSubmitDiffMin !== undefined) {
        lines.push(`Độ trễ từ lúc chụp đến lúc gửi: ${meta.captureToSubmitDiffMin} phút`);
      }

      if (
        meta.exifLat !== null &&
        meta.exifLat !== undefined &&
        meta.exifLng !== null &&
        meta.exifLng !== undefined
      ) {
        const distClassStr =
          meta.exifDistanceToClass !== null && meta.exifDistanceToClass !== undefined
            ? ` (Cách lớp: ${Math.round(meta.exifDistanceToClass)}m)`
            : '';
        lines.push(
          `Tọa độ GPS trong ảnh (EXIF): ${meta.exifLat.toFixed(5)}, ${meta.exifLng.toFixed(5)}${distClassStr}`
        );
      }

      if (meta.fileName || meta.fileSizeKB || (meta.imageWidth && meta.imageHeight)) {
        const fileParts = [
          meta.fileName ? `Tệp: ${meta.fileName}` : '',
          meta.imageWidth && meta.imageHeight ? `${meta.imageWidth}x${meta.imageHeight}px` : '',
          meta.fileSizeKB ? `${meta.fileSizeKB}KB` : '',
        ].filter(Boolean);
        if (fileParts.length > 0) {
          lines.push(`Thông số ảnh: ${fileParts.join(' • ')}`);
        }
      }

      if (meta.validityLevel) {
        const levelText =
          meta.validityLevel === 'verified'
            ? '✓ Ảnh hợp lệ (EXIF xác thực)'
            : meta.validityLevel === 'warning'
            ? '⚠️ Cảnh báo ảnh (Thiếu một phần EXIF)'
            : '🚨 Nghi vấn ảnh chụp sẵn / chỉnh sửa';
        lines.push(
          `Đánh giá ảnh: ${levelText}${
            meta.validityNotes && meta.validityNotes.length > 0
              ? ` (${meta.validityNotes.join('; ')})`
              : ''
          }`
        );
      }
    }

    if (r.proxyLat !== undefined && r.proxyLng !== undefined) {
      const distStr = r.distance !== undefined ? ` • Cách tâm lớp ${Math.round(r.distance)}m` : '';
      const accStr = r.proxyAccuracy !== undefined ? ` (±${Math.round(r.proxyAccuracy)}m)` : '';
      lines.push(
        `GPS thiết bị lúc điểm danh hộ: ${r.proxyLat.toFixed(5)}, ${r.proxyLng.toFixed(5)}${accStr}${distStr}`
      );
    } else if (r.distance !== undefined) {
      lines.push(`Khoảng cách GPS lúc điểm danh: ${Math.round(r.distance)}m`);
    }

    return lines;
  };

  // PDF Export
  const handleExportPDF = async () => {
    const schoolName = getSchoolName();
    const periodLabel = getReportModeLabel(reportMode, targetValue, activeFilter);
    const exportedAtText = formatExportTimestamp();
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      setBannerFeedback({
        type: 'error',
        msg: 'Trình duyệt đã chặn cửa sổ bật lên (Popup). Vui lòng cho phép mở popup để in hoặc xuất PDF.',
      });
      return;
    }

    // Show immediate loading placeholder in the newly opened print tab while separated photos hydrate
    const allRefsToLoad: Array<string | null | undefined> = [];
    detailedRecords.forEach((r) => {
      if (r.proxyPhoto) allRefsToLoad.push(r.proxyPhoto);
      if (r.excusePhoto) allRefsToLoad.push(r.excusePhoto);
    });

    if (allRefsToLoad.length > 0) {
      printWindow.document.open();
      printWindow.document.write(`
        <!DOCTYPE html>
        <html lang="vi">
        <head><meta charset="utf-8"><title>Đang chuẩn bị báo cáo...</title></head>
        <body style="font-family: 'Segoe UI', Arial, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 90vh; background: #FAF9F5; color: #1F3B32;">
          <div style="text-align: center; padding: 24px 32px; border: 1.5px solid #D7DCCB; border-radius: 16px; background: #fff;">
            <div style="font-size: 16px; font-weight: 800; margin-bottom: 6px;">Đang tải đầy đủ ảnh minh chứng cho báo cáo...</div>
            <div style="font-size: 13px; color: #5B6A61;">Vui lòng chờ trong giây lát, cửa sổ in sẽ tự động hiển thị ngay khi tải xong.</div>
          </div>
        </body>
        </html>
      `);
      printWindow.document.close();
    }

    const resolvedPhotoMap = await resolvePhotosBatch(allRefsToLoad);

    const showSummaryTable = statusFilter === 'all';
    const reportMainHeading = getStatusTitleLabel();

    const renderDetailedCardsHtml = (records: DetailedAbsenceRecord[], showClassName: boolean) => {
      if (records.length === 0) {
        return '<p style="color: #5B6A61; font-style: italic;">Không có học sinh nào thỏa mãn điều kiện lọc trong khoảng thời gian này.</p>';
      }
      return `
        <div class="absence-grid">
          ${records
            .map((r) => {
              const badge = formatStatusBadgeInfo(r);
              const debtInfo = getDebtPaperStatusInfo(r);
              const photoLines = getPhotoInfoLines(r);
              const submittedText = r.excuseSubmittedAt
                ? format24hDateTime(r.excuseSubmittedAt)
                : r.checkinTime
                ? format24hDateTime(r.checkinTime)
                : '';
              const decidedText = r.excuseDecidedAt
                ? format24hDateTime(r.excuseDecidedAt)
                : r.lastUpdatedByTeacherAt
                ? format24hDateTime(r.lastUpdatedByTeacherAt)
                : '';
              const resolvedProxySrc = r.proxyPhoto ? resolvedPhotoMap.get(r.proxyPhoto) || '' : '';
              const resolvedExcuseSrc = r.excusePhoto ? resolvedPhotoMap.get(r.excusePhoto) || '' : '';

              return `
              <div class="absence-card">
                <p>
                  ${showClassName ? `<strong>Lớp:</strong> <span style="color: #1F3B32; font-weight: bold;">${r.lop || ''}</span> (${getShiftLabel(r.shift)}) • ` : ''}
                  <strong>Ngày:</strong> ${fmtDateVN(r.date)} ${!showClassName ? `(${getShiftLabel(r.shift)})` : ''}
                </p>
                <p><strong>Học sinh:</strong> ${r.name} <span style="color: #6B7280; font-size: 11px;">(${r.studentId})</span></p>
                <p><strong>Trạng thái:</strong> <span class="status-badge ${badge.pdfClass}">${badge.text}</span></p>
                ${
                  debtInfo
                    ? `<p><strong>Nợ / Trả đơn:</strong> <span style="font-weight: bold; color: ${
                        r.excuseDebtType === 'owing_paper' ? '#b91c1c' : '#15803d'
                      };">${debtInfo.label}</span></p>`
                    : ''
                }
                ${submittedText ? `<p><strong>Giờ gửi / điểm danh:</strong> ${submittedText}</p>` : ''}
                ${decidedText ? `<p><strong>Giờ GVCN duyệt / cập nhật:</strong> ${decidedText}</p>` : ''}
                ${r.lastUpdatedAction ? `<p><strong>Thao tác xử lý:</strong> ${r.lastUpdatedAction}</p>` : ''}
                ${r.excuseReason ? `<p><strong>Lý do xin phép:</strong> ${r.excuseReason}</p>` : ''}
                ${r.note ? `<p><strong>Ghi chú:</strong> ${r.note}</p>` : ''}
                ${r.flagReason ? `<p style="color: #b91c1c;"><strong>Cảnh báo hệ thống:</strong> ${r.flagReason}</p>` : ''}
                ${
                  photoLines.length > 0
                    ? `<div class="exif-box">
                        <div class="exif-title">🔍 Thông tin ảnh chụp & Tọa độ EXIF/GPS:</div>
                        ${photoLines.map((line) => `<div class="exif-line">• ${line}</div>`).join('')}
                      </div>`
                    : ''
                }
                <div class="photo-grid">
                  ${
                    r.proxyPhoto
                      ? `<div class="photo-container">
                          <div class="photo-caption">📸 Ảnh chụp điểm danh hộ (BCS)</div>
                          ${
                            resolvedProxySrc
                              ? `<img src="${resolvedProxySrc}" class="photo" />`
                              : '<span class="no-photo">Chưa tải được ảnh từ máy chủ</span>'
                          }
                        </div>`
                      : ''
                  }
                  ${
                    r.excusePhoto
                      ? `<div class="photo-container">
                          <div class="photo-caption">📄 Ảnh chụp đơn xin phép</div>
                          ${
                            resolvedExcuseSrc
                              ? `<img src="${resolvedExcuseSrc}" class="photo" />`
                              : '<span class="no-photo">Chưa tải được ảnh từ máy chủ</span>'
                          }
                        </div>`
                      : ''
                  }
                  ${
                    !r.proxyPhoto && !r.excusePhoto
                      ? '<div class="photo-container"><span class="no-photo">Không có ảnh đính kèm</span></div>'
                      : ''
                  }
                </div>
              </div>
            `;
            })
            .join('')}
        </div>
      `;
    };

    let reportBodyHtml = '';

    if (currentLop === 'ALL' && schoolReport) {
      reportBodyHtml = `
        <div class="header">
          <p class="school-name">TRƯỜNG ${schoolName !== 'DEFAULT' ? schoolName : 'HỌC'}</p>
          <h1>${reportMainHeading} - TOÀN TRƯỜNG</h1>
          <p class="meta">Cài đặt báo cáo: <strong>${periodLabel}</strong></p>
          <p class="meta">Thời gian xuất báo cáo: <strong>${exportedAtText}</strong></p>
        </div>

        <div class="stats-overview">
          <div class="stat-box">
            <span class="stat-val">${schoolReport.totalClasses}</span>
            <span class="stat-lbl">Số lớp</span>
          </div>
          <div class="stat-box">
            <span class="stat-val">${schoolReport.totalStudents}</span>
            <span class="stat-lbl">Tổng HS</span>
          </div>
          <div class="stat-box">
            <span class="stat-val" style="color: #15803d;">${schoolReport.totalPresent}</span>
            <span class="stat-lbl">Có mặt</span>
          </div>
          <div class="stat-box">
            <span class="stat-val" style="color: #b45309;">${schoolReport.totalExcused}</span>
            <span class="stat-lbl">Có phép</span>
          </div>
          <div class="stat-box">
            <span class="stat-val" style="color: #b91c1c;">${schoolReport.totalAbsent}</span>
            <span class="stat-lbl">Vắng KP</span>
          </div>
          <div class="stat-box">
            <span class="stat-val" style="color: #dc2626;">${schoolReport.totalOwingPaper || 0}</span>
            <span class="stat-lbl">Đang nợ đơn</span>
          </div>
          <div class="stat-box">
            <span class="stat-val" style="color: #047857;">${schoolReport.totalPaidPaper || 0}</span>
            <span class="stat-lbl">Đã trả đơn</span>
          </div>
          <div class="stat-box">
            <span class="stat-val" style="color: #4338ca;">${schoolReport.totalProxyCheckin || 0}</span>
            <span class="stat-lbl">Điểm danh hộ</span>
          </div>
          <div class="stat-box" style="background: #E8F5E9; border-color: #2e7d32;">
            <span class="stat-val" style="color: #1b5e20;">${schoolReport.schoolRate}%</span>
            <span class="stat-lbl">Chuyên cần</span>
          </div>
        </div>

        ${
          showSummaryTable
            ? `
        <h3>1. Bảng tổng hợp chuyên cần, vắng phép, nợ/trả đơn & điểm danh hộ theo lớp</h3>
        <table>
          <thead>
            <tr>
              <th style="width: 38px; text-align: center;">STT</th>
              <th>Lớp</th>
              <th style="text-align: center;">Ca học</th>
              <th style="text-align: center;">Sĩ số</th>
              <th style="text-align: center;">Số buổi</th>
              <th style="text-align: center;">Có mặt</th>
              <th style="text-align: center;">Có phép</th>
              <th style="text-align: center;">Vắng KP</th>
              <th style="text-align: center;">Nợ đơn</th>
              <th style="text-align: center;">Đã trả đơn</th>
              <th style="text-align: center;">ĐD hộ</th>
              <th style="text-align: center;">Tỷ lệ (%)</th>
            </tr>
          </thead>
          <tbody>
            ${schoolReport.classes
              .map(
                (c, idx) => `
              <tr>
                <td style="text-align: center;">${idx + 1}</td>
                <td><strong>Lớp ${c.lop}</strong></td>
                <td style="text-align: center;">${c.shift === 'afternoon' ? 'Ca chiều' : 'Ca sáng'}</td>
                <td style="text-align: center;">${c.totalStudents}</td>
                <td style="text-align: center;">${c.totalDaysRecorded}</td>
                <td style="text-align: center; color: #15803d; font-weight: bold;">${c.presentCount}</td>
                <td style="text-align: center; color: #b45309; font-weight: bold;">${c.excusedCount}</td>
                <td style="text-align: center; color: #b91c1c; font-weight: bold;">${c.absentCount}</td>
                <td style="text-align: center; color: #dc2626; font-weight: bold;">${c.owingPaperCount || 0}</td>
                <td style="text-align: center; color: #047857; font-weight: bold;">${c.paidPaperCount || 0}</td>
                <td style="text-align: center; color: #4338ca; font-weight: bold;">${c.proxyCheckinCount || 0}</td>
                <td style="text-align: center;"><strong>${c.rate}%</strong></td>
              </tr>
            `
              )
              .join('')}
            <tr style="background: #EBF3EE; font-weight: bold; border-top: 2px solid #1F3B32;">
              <td colspan="3" style="text-align: center;">TỔNG CỘNG</td>
              <td style="text-align: center;">${schoolReport.totalStudents}</td>
              <td style="text-align: center;">-</td>
              <td style="text-align: center; color: #15803d;">${schoolReport.totalPresent}</td>
              <td style="text-align: center; color: #b45309;">${schoolReport.totalExcused}</td>
              <td style="text-align: center; color: #b91c1c;">${schoolReport.totalAbsent}</td>
              <td style="text-align: center; color: #dc2626;">${schoolReport.totalOwingPaper || 0}</td>
              <td style="text-align: center; color: #047857;">${schoolReport.totalPaidPaper || 0}</td>
              <td style="text-align: center; color: #4338ca;">${schoolReport.totalProxyCheckin || 0}</td>
              <td style="text-align: center; font-size: 13px; color: #1F3B32;">${schoolReport.schoolRate}%</td>
            </tr>
          </tbody>
        </table>
        `
            : ''
        }

        <h3>${showSummaryTable ? '2. ' : ''}Chi tiết Vắng mặt, Nợ đơn, Trả đơn, Ảnh điểm danh hộ & Thông tin ảnh chụp (${detailedRecords.length} lượt)</h3>
        ${renderDetailedCardsHtml(detailedRecords, true)}
      `;
    } else if (classReport) {
      reportBodyHtml = `
        <div class="header">
          <p class="school-name">TRƯỜNG ${schoolName !== 'DEFAULT' ? schoolName : 'HỌC'}</p>
          <h1>${reportMainHeading} - LỚP ${currentLop}</h1>
          <p class="meta">Cài đặt báo cáo: <strong>${periodLabel}</strong></p>
          <p class="meta">Sĩ số: <strong>${classReport.students.length}</strong> học sinh • Xuất lúc: <strong>${exportedAtText}</strong></p>
        </div>

        <div class="stats-overview">
          <div class="stat-box">
            <span class="stat-val">${classReport.students.length}</span>
            <span class="stat-lbl">Sĩ số lớp</span>
          </div>
          <div class="stat-box">
            <span class="stat-val">${classReport.totalDaysRecorded}</span>
            <span class="stat-lbl">Số buổi</span>
          </div>
          <div class="stat-box">
            <span class="stat-val" style="color: #dc2626;">${classReport.owingPaperCount || 0}</span>
            <span class="stat-lbl">Đang nợ đơn</span>
          </div>
          <div class="stat-box">
            <span class="stat-val" style="color: #047857;">${classReport.paidPaperCount || 0}</span>
            <span class="stat-lbl">Đã trả đơn</span>
          </div>
          <div class="stat-box">
            <span class="stat-val" style="color: #4338ca;">${classReport.proxyCheckinCount || 0}</span>
            <span class="stat-lbl">Điểm danh hộ</span>
          </div>
        </div>

        ${
          showSummaryTable
            ? `
        <h3>1. Bảng thống kê chuyên cần, nợ/trả đơn & điểm danh hộ từng học sinh</h3>
        <table>
          <thead>
            <tr>
              <th style="width: 40px; text-align: center;">STT</th>
              <th>Mã HS</th>
              <th>Họ và Tên</th>
              <th style="text-align: center;">Tổng buổi</th>
              <th style="text-align: center;">Có mặt</th>
              <th style="text-align: center;">Có phép</th>
              <th style="text-align: center;">Vắng KP</th>
              <th style="text-align: center;">Nợ đơn</th>
              <th style="text-align: center;">Đã trả đơn</th>
              <th style="text-align: center;">ĐD hộ</th>
              <th style="text-align: center;">Tỷ lệ (%)</th>
            </tr>
          </thead>
          <tbody>
            ${classReport.students
              .map(
                (s, idx) => `
              <tr>
                <td style="text-align: center;">${idx + 1}</td>
                <td style="font-family: monospace;">${s.studentId}</td>
                <td><strong>${s.name}</strong></td>
                <td style="text-align: center;">${s.totalSessions}</td>
                <td style="text-align: center; color: #15803d; font-weight: bold;">${s.presentCount}</td>
                <td style="text-align: center; color: #b45309; font-weight: bold;">${s.excusedCount}</td>
                <td style="text-align: center; color: #b91c1c; font-weight: bold;">${s.absentCount}</td>
                <td style="text-align: center; color: #dc2626; font-weight: bold;">${s.owingPaperCount || 0}</td>
                <td style="text-align: center; color: #047857; font-weight: bold;">${s.paidPaperCount || 0}</td>
                <td style="text-align: center; color: #4338ca; font-weight: bold;">${s.proxyCheckinCount || 0}</td>
                <td style="text-align: center;"><strong>${s.rate}%</strong></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
        `
            : ''
        }

        <h3>${showSummaryTable ? '2. ' : ''}Chi tiết Vắng mặt, Nợ đơn, Trả đơn, Ảnh điểm danh hộ & Thông tin ảnh chụp (${detailedRecords.length} lượt)</h3>
        ${renderDetailedCardsHtml(detailedRecords, false)}
      `;
    }

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>Báo cáo điểm danh - ${currentLop === 'ALL' ? 'Toàn trường' : `Lớp ${currentLop}`}</title>
        <style>
          body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; padding: 25px; color: #1B241F; line-height: 1.5; background: #fff; }
          .header { text-align: center; border-bottom: 2px solid #1F3B32; padding-bottom: 15px; margin-bottom: 20px; }
          .school-name { font-size: 15px; font-weight: bold; text-transform: uppercase; color: #5B6A61; margin: 0; }
          h1 { font-size: 19px; font-weight: 800; margin: 8px 0 4px 0; color: #1F3B32; }
          .meta { font-size: 12px; color: #5B6A61; margin: 2px 0; }
          
          .stats-overview { display: grid; grid-template-columns: repeat(auto-fit, minmax(95px, 1fr)); gap: 10px; margin-bottom: 22px; }
          .stat-box { border: 1px solid #D7DCCB; border-radius: 8px; padding: 8px; text-align: center; background: #FAF9F5; }
          .stat-val { display: block; font-size: 17px; font-weight: 800; color: #1F3B32; }
          .stat-lbl { font-size: 10px; color: #5B6A61; font-weight: 600; text-transform: uppercase; }

          h3 { font-size: 15px; font-weight: 700; margin-top: 22px; margin-bottom: 12px; color: #1F3B32; border-bottom: 1.5px solid #EEF1E7; padding-bottom: 5px; }
          
          table { width: 100%; border-collapse: collapse; margin-bottom: 26px; font-size: 11.5px; }
          th, td { border: 1px solid #D7DCCB; padding: 7px 8px; text-align: left; }
          th { background-color: #F4F0E4; font-weight: 700; color: #1F3B32; }
          tr:nth-child(even) { background-color: #FBFAF5; }
          
          .absence-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 14px; }
          .absence-card { border: 1px solid #D7DCCB; border-radius: 8px; padding: 12px; page-break-inside: avoid; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.04); font-size: 11.5px; }
          .absence-card p { margin: 3.5px 0; }
          .status-badge { display: inline-block; padding: 2px 7px; border-radius: 10px; font-size: 10px; font-weight: bold; }
          .status-excused { background: #FEF3C7; color: #B45309; }
          .status-absent { background: #FEE2E2; color: #B91C1C; }
          .status-proxy { background: #E0E7FF; color: #3730A3; }

          .exif-box { margin-top: 6px; padding: 6px 8px; background: #F4F6F0; border: 1px solid #D7DCCB; border-radius: 6px; font-size: 10.5px; color: #1F3B32; }
          .exif-title { font-weight: bold; margin-bottom: 2px; color: #245346; }
          .exif-line { margin: 1.5px 0; }
          
          .photo-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; margin-top: 8px; }
          .photo-container { text-align: center; background: #F9FAFB; padding: 6px; border-radius: 6px; border: 1px dashed #D7DCCB; }
          .photo-caption { font-size: 10px; font-weight: bold; color: #1F3B32; margin-bottom: 4px; }
          .photo { max-width: 100%; max-height: 170px; object-fit: contain; border-radius: 4px; }
          .no-photo { font-size: 10.5px; color: #9CA3AF; font-style: italic; }
          
          .footer-sign { display: flex; justify-content: space-between; margin-top: 40px; page-break-inside: avoid; }
          .sign-col { text-align: center; width: 220px; font-size: 12px; }
          .sign-title { font-weight: bold; text-transform: uppercase; margin-bottom: 60px; }

          @media print {
            body { padding: 0; }
            .absence-card { box-shadow: none; border: 1px solid #ccc; }
          }
        </style>
      </head>
      <body>
        ${reportBodyHtml}

        <div class="footer-sign">
          <div class="sign-col">
            <div class="sign-title">${currentLop === 'ALL' ? 'Người lập báo cáo' : `Giáo viên chủ nhiệm Lớp ${currentLop}`}</div>
          </div>
          <div class="sign-col">
            <p style="font-size: 11px; color: #5B6A61; margin-bottom: 4px;">Xuất lúc: ${exportedAtText}</p>
            <div class="sign-title">Ban Giám Hiệu / Quản Trị</div>
          </div>
        </div>

        <script>
          window.onload = function() {
            setTimeout(function() {
              window.print();
            }, 500);
          }
        </script>
      </body>
      </html>
    `;

    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
  };

  // CSV Export
  const handleExportCSV = () => {
    const periodLabel = getReportModeLabel(reportMode, targetValue, activeFilter);
    const exportedAtText = formatExportTimestamp();
    const reportMainHeading = getStatusTitleLabel();
    const showSummaryTable = statusFilter === 'all';

    const buildDetailedCsvRows = (records: DetailedAbsenceRecord[], includeClassCol: boolean) => {
      const headers = [
        ...(includeClassCol ? ['Lớp'] : []),
        'Ca học',
        'Ngày',
        'Mã HS',
        'Tên HS',
        'Trạng thái',
        'Hình thức điểm danh',
        'Tình trạng Nợ / Trả đơn',
        'Hạn bổ sung đơn',
        'Giờ gửi đơn / điểm danh',
        'Giờ GVCN duyệt / cập nhật',
        'Lý do xin phép',
        'Có ảnh điểm danh hộ (BCS)',
        'Có ảnh đơn xin phép',
        'Giờ chụp ảnh gốc (EXIF)',
        'Độ trễ chụp - gửi (phút)',
        'Thiết bị chụp ảnh (EXIF)',
        'Tọa độ GPS trong ảnh (EXIF)',
        'Khoảng cách GPS ảnh tới lớp (m)',
        'Tọa độ GPS thiết bị lúc điểm danh',
        'Khoảng cách GPS thiết bị tới lớp (m)',
        'Thông số tệp ảnh',
        'Đánh giá xác thực ảnh (EXIF)',
        'Thao tác xử lý / Cảnh báo',
        'Ghi chú',
      ];

      const rows = records.map((r) => {
        const badge = formatStatusBadgeInfo(r);
        const debtInfo = getDebtPaperStatusInfo(r);
        const meta = r.proxyPhotoMetadata;
        const sourceText =
          r.checkinSource === 'monitor_proxy' || r.status === 'proxy_pending' || r.proxyPhoto
            ? 'BCS điểm danh hộ'
            : r.checkinSource === 'gps'
            ? 'Tự điểm danh GPS'
            : r.checkinSource === 'manual'
            ? 'GVCN cập nhật thủ công'
            : 'Đơn xin phép / Hệ thống';

        const captureTime =
          meta?.dateTimeOriginal || r.proxyPhotoCaptureTime || r.excusePhotoCaptureTime || '';
        const cameraDevice = meta
          ? [meta.cameraMake, meta.cameraModel, meta.software ? `(${meta.software})` : '']
              .filter(Boolean)
              .join(' ')
          : '';
        const exifGps =
          meta?.exifLat !== null &&
          meta?.exifLat !== undefined &&
          meta?.exifLng !== null &&
          meta?.exifLng !== undefined
            ? `${meta.exifLat.toFixed(5)}, ${meta.exifLng.toFixed(5)}`
            : '';
        const exifDist =
          meta?.exifDistanceToClass !== null && meta?.exifDistanceToClass !== undefined
            ? `${Math.round(meta.exifDistanceToClass)}m`
            : '';
        const deviceGps =
          r.proxyLat !== undefined && r.proxyLng !== undefined
            ? `${r.proxyLat.toFixed(5)}, ${r.proxyLng.toFixed(5)}`
            : r.checkinLat !== undefined && r.checkinLng !== undefined
            ? `${r.checkinLat.toFixed(5)}, ${r.checkinLng.toFixed(5)}`
            : '';
        const deviceDist = r.distance !== undefined ? `${Math.round(r.distance)}m` : '';
        const fileSpec = meta
          ? [
              meta.fileName || '',
              meta.imageWidth && meta.imageHeight ? `${meta.imageWidth}x${meta.imageHeight}px` : '',
              meta.fileSizeKB ? `${meta.fileSizeKB}KB` : '',
            ]
              .filter(Boolean)
              .join(' | ')
          : '';
        const validityText = meta?.validityLevel
          ? `${
              meta.validityLevel === 'verified'
                ? 'Hợp lệ'
                : meta.validityLevel === 'warning'
                ? 'Cảnh báo'
                : 'Nghi vấn'
            }${meta.validityNotes?.length ? `: ${meta.validityNotes.join('; ')}` : ''}`
          : '';
        const actionOrFlag = [r.lastUpdatedAction, r.flagReason, r.lockedPenaltyReason]
          .filter(Boolean)
          .join(' | ');

        return [
          ...(includeClassCol ? [`"Lớp ${r.lop || ''}"`] : []),
          `"${getShiftLabel(r.shift)}"`,
          r.date,
          `"${r.studentId}"`,
          `"${r.name}"`,
          `"${badge.text}"`,
          `"${sourceText}"`,
          `"${debtInfo ? debtInfo.shortLabel : ''}"`,
          `"${debtInfo ? debtInfo.deadline : ''}"`,
          `"${r.excuseSubmittedAt ? format24hDateTime(r.excuseSubmittedAt) : r.checkinTime ? format24hDateTime(r.checkinTime) : ''}"`,
          `"${r.excuseDecidedAt ? format24hDateTime(r.excuseDecidedAt) : r.lastUpdatedByTeacherAt ? format24hDateTime(r.lastUpdatedByTeacherAt) : ''}"`,
          `"${(r.excuseReason || '').replace(/"/g, '""')}"`,
          `"${r.proxyPhoto ? 'Có ảnh ĐD hộ' : 'Không'}"`,
          `"${r.excusePhoto ? 'Có ảnh đơn phép' : 'Không'}"`,
          `"${captureTime.replace(/"/g, '""')}"`,
          `"${meta?.captureToSubmitDiffMin !== null && meta?.captureToSubmitDiffMin !== undefined ? `${meta.captureToSubmitDiffMin} phút` : ''}"`,
          `"${cameraDevice.replace(/"/g, '""')}"`,
          `"${exifGps}"`,
          `"${exifDist}"`,
          `"${deviceGps}"`,
          `"${deviceDist}"`,
          `"${fileSpec.replace(/"/g, '""')}"`,
          `"${validityText.replace(/"/g, '""')}"`,
          `"${actionOrFlag.replace(/"/g, '""')}"`,
          `"${(r.note || '').replace(/"/g, '""')}"`,
        ];
      });

      return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    };

    if (currentLop === 'ALL' && schoolReport) {
      const classHeaders = [
        'STT',
        'Lớp',
        'Ca học',
        'Sĩ số',
        'Số buổi ghi nhận',
        'Có mặt',
        'Có phép',
        'Vắng không phép',
        'Đang nợ đơn',
        'Đã trả / nộp đơn',
        'Điểm danh hộ (BCS)',
        'Tỷ lệ chuyên cần (%)',
      ];
      const classRows = schoolReport.classes.map((c, idx) => [
        idx + 1,
        `"Lớp ${c.lop}"`,
        `"${c.shift === 'afternoon' ? 'Ca chiều' : 'Ca sáng'}"`,
        c.totalStudents,
        c.totalDaysRecorded,
        c.presentCount,
        c.excusedCount,
        c.absentCount,
        c.owingPaperCount || 0,
        c.paidPaperCount || 0,
        c.proxyCheckinCount || 0,
        `${c.rate}%`,
      ]);

      classRows.push([
        '',
        '"TỔNG CỘNG"',
        '',
        schoolReport.totalStudents,
        '',
        schoolReport.totalPresent,
        schoolReport.totalExcused,
        schoolReport.totalAbsent,
        schoolReport.totalOwingPaper || 0,
        schoolReport.totalPaidPaper || 0,
        schoolReport.totalProxyCheckin || 0,
        `${schoolReport.schoolRate}%`,
      ]);

      const summarySection = showSummaryTable
        ? '1. TỔNG HỢP CÁC LỚP\n' +
          [classHeaders.join(','), ...classRows.map((r) => r.join(','))].join('\n') +
          '\n\n2. CHI TIẾT VẮNG, NỢ ĐƠN, TRẢ ĐƠN, ĐIỂM DANH HỘ & THÔNG TIN ẢNH CHỤP (EXIF/GPS)\n'
        : 'CHI TIẾT VẮNG, NỢ ĐƠN, TRẢ ĐƠN, ĐIỂM DANH HỘ & THÔNG TIN ẢNH CHỤP (EXIF/GPS)\n';

      const csvContent =
        '\uFEFF' +
        `"${reportMainHeading} - TOÀN TRƯỜNG"\n` +
        `"Cài đặt báo cáo: ${periodLabel}"\n` +
        `"Thời gian xuất báo cáo: ${exportedAtText}"\n\n` +
        summarySection +
        buildDetailedCsvRows(detailedRecords, true);

      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `baocao_toantruong_${reportMode}_${shiftFilter}_${statusFilter}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } else if (classReport) {
      const headers = [
        'Mã HS',
        'Tên HS',
        'Tổng buổi',
        'Có mặt',
        'Có phép',
        'Vắng không phép',
        'Đang nợ đơn',
        'Đã trả / nộp đơn',
        'Điểm danh hộ (BCS)',
        'Tỷ lệ (%)',
      ];
      const rows = classReport.students.map((s) => [
        `"${s.studentId}"`,
        `"${s.name}"`,
        s.totalSessions,
        s.presentCount,
        s.excusedCount,
        s.absentCount,
        s.owingPaperCount || 0,
        s.paidPaperCount || 0,
        s.proxyCheckinCount || 0,
        `${s.rate}%`,
      ]);

      const summarySection = showSummaryTable
        ? [headers.join(','), ...rows.map((r) => r.join(','))].join('\n') +
          '\n\nCHI TIẾT VẮNG, NỢ ĐƠN, TRẢ ĐƠN, ĐIỂM DANH HỘ & THÔNG TIN ẢNH CHỤP (EXIF/GPS)\n'
        : 'CHI TIẾT VẮNG, NỢ ĐƠN, TRẢ ĐƠN, ĐIỂM DANH HỘ & THÔNG TIN ẢNH CHỤP (EXIF/GPS)\n';

      const csvContent =
        '\uFEFF' +
        `"${reportMainHeading} - LỚP ${currentLop}"\n` +
        `"Cài đặt báo cáo: ${periodLabel}"\n` +
        `"Thời gian xuất báo cáo: ${exportedAtText}"\n\n` +
        summarySection +
        buildDetailedCsvRows(detailedRecords, false);

      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `baocao_lop_${currentLop}_${reportMode}_${statusFilter}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    }
  };

  if (!isOpen) return null;

  const fullPeriodSummary = getReportModeLabel(reportMode, targetValue, activeFilter);

  const renderDetailedRecordCardUI = (r: DetailedAbsenceRecord, i: number, showClass: boolean) => {
    const badge = formatStatusBadgeInfo(r);
    const debtInfo = getDebtPaperStatusInfo(r);
    const photoLines = getPhotoInfoLines(r);

    return (
      <div
        key={`${r.lop || ''}_${r.studentId}_${r.date}_${i}`}
        className="border border-[#D7DCCB] rounded-xl p-3 bg-[#FAF9F5] text-xs space-y-2 flex flex-col justify-between"
      >
        <div className="space-y-1.5">
          <div className="flex justify-between items-start gap-1.5">
            <div>
              <span className="font-extrabold text-[#1F3B32] text-sm">{r.name}</span>
              <span className="text-[11px] text-[#5B6A61] block">
                {showClass ? (
                  <>
                    Lớp <b>{r.lop}</b> ({getShiftLabel(r.shift)}) • Mã: <b>{r.studentId}</b>
                  </>
                ) : (
                  <>
                    Mã: <b>{r.studentId}</b> • {getShiftLabel(r.shift)}
                  </>
                )}
              </span>
            </div>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${badge.uiBg}`}
            >
              {badge.text}
            </span>
          </div>

          {/* Debt / Returned Paper Status */}
          {debtInfo && (
            <div
              className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-bold flex items-center justify-between gap-1 ${debtInfo.colorClass}`}
            >
              <span>📄 {debtInfo.label}</span>
            </div>
          )}

          <div className="text-[11px] text-[#5B6A61] space-y-0.5 pt-0.5">
            <div>
              <b>Ngày điểm danh:</b> {fmtDateVN(r.date)}
            </div>
            {(r.excuseSubmittedAt || r.checkinTime) && (
              <div>
                <b>Giờ gửi đơn / điểm danh:</b>{' '}
                {format24hDateTime(r.excuseSubmittedAt || r.checkinTime)}
              </div>
            )}
            {(r.excuseDecidedAt || r.lastUpdatedByTeacherAt) && (
              <div>
                <b>Giờ GVCN duyệt / xử lý:</b>{' '}
                {format24hDateTime(r.excuseDecidedAt || r.lastUpdatedByTeacherAt)}
              </div>
            )}
            {r.lastUpdatedAction && (
              <div>
                <b>Thao tác:</b> <span className="text-[#1F3B32] font-semibold">{r.lastUpdatedAction}</span>
              </div>
            )}
          </div>

          {r.excuseReason && (
            <div className="text-[11px] text-[#1B241F] bg-white p-2 rounded-lg border border-[#D7DCCB]">
              <b>Lý do xin phép:</b> {r.excuseReason}
            </div>
          )}

          {r.note && (
            <div className="text-[11px] text-[#1B241F] bg-white p-2 rounded-lg border border-[#D7DCCB]">
              <b>Ghi chú:</b> {r.note}
            </div>
          )}

          {r.flagReason && (
            <div className="text-[11px] text-red-800 bg-red-50 p-2 rounded-lg border border-red-200 font-semibold">
              <b>Cảnh báo hệ thống:</b> {r.flagReason}
            </div>
          )}

          {/* Photo Metadata / EXIF Info Box */}
          {photoLines.length > 0 && (
            <div className="bg-[#EEF1E7] border border-[#D7DCCB] rounded-lg p-2 text-[10.5px] text-[#1F3B32] space-y-0.5">
              <div className="font-extrabold text-[#245346] flex items-center gap-1">
                <Camera className="w-3 h-3 shrink-0" />
                <span>Thông tin ảnh chụp &amp; EXIF/GPS:</span>
              </div>
              {photoLines.map((line, idx) => (
                <div key={idx} className="leading-snug">
                  • {line}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Attached Photos (Proxy Check-in Photo & Excuse Letter Photo) */}
        {(r.proxyPhoto || r.excusePhoto) && (
          <div className="pt-2 border-t border-[#D7DCCB]/70 grid grid-cols-1 sm:grid-cols-2 gap-2">
            {r.proxyPhoto && (
              <div className="bg-white p-2 rounded-lg border border-[#D7DCCB] text-center">
                <div className="text-[10px] font-extrabold text-indigo-900 mb-1">
                  📸 Ảnh chụp điểm danh hộ (BCS)
                </div>
                <ResolvedPhotoImg
                  src={r.proxyPhoto}
                  alt="Ảnh điểm danh hộ"
                  className="max-h-28 min-h-[48px] mx-auto rounded object-contain border border-[#D7DCCB]"
                />
              </div>
            )}
            {r.excusePhoto && (
              <div className="bg-white p-2 rounded-lg border border-[#D7DCCB] text-center">
                <div className="text-[10px] font-extrabold text-amber-900 mb-1">
                  📄 Ảnh chụp đơn xin phép
                </div>
                <ResolvedPhotoImg
                  src={r.excusePhoto}
                  alt="Ảnh đơn xin phép"
                  className="max-h-28 min-h-[48px] mx-auto rounded object-contain border border-[#D7DCCB]"
                />
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-xs flex items-center justify-center z-[100] p-2 sm:p-4">
      <div className="bg-[#F4F0E4] rounded-2xl w-full max-w-6xl max-h-[94vh] overflow-hidden shadow-2xl flex flex-col border border-[#D7DCCB]">
        {/* Header */}
        <div className="p-3.5 sm:p-4 bg-[#1F3B32] text-[#F4F0E4] flex justify-between items-center shadow-xs">
          <div className="flex items-center gap-2.5">
            {currentLop === 'ALL' ? (
              <School className="w-5 h-5 text-emerald-300 shrink-0" />
            ) : (
              <FileText className="w-5 h-5 text-amber-300 shrink-0" />
            )}
            <div>
              <h2 className="text-sm sm:text-lg font-extrabold">
                {currentLop === 'ALL'
                  ? 'Xuất Báo Cáo Điểm Danh, Vắng Phép, Nợ/Trả Đơn & Điểm Danh Hộ Toàn Trường'
                  : `Xuất Báo Cáo Điểm Danh Chuyên Cần & Minh Chứng - Lớp ${currentLop}`}
              </h2>
              <p className="text-[11px] text-emerald-100/80 font-medium">{fullPeriodSummary}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 hover:bg-white/20 rounded-xl transition-colors cursor-pointer text-white"
            title="Đóng"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Configurable Time, Shift, Weekday & Status Filter Panel */}
        <div className="p-3.5 bg-white border-b border-[#D7DCCB] space-y-3">
          {/* Row 1: Scope, Shift, Report Mode, Status Content Filter */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
            {/* 1. Scope Selector */}
            {isAdmin ? (
              <div className="space-y-1">
                <label className="text-[11px] font-extrabold text-[#5B6A61] flex items-center gap-1 uppercase">
                  <Layers className="w-3.5 h-3.5 text-[#3E7C6B]" />
                  1. Phạm vi lớp học
                </label>
                <select
                  value={currentLop}
                  onChange={(e) => setCurrentLop(e.target.value)}
                  className="w-full p-2 border border-[#D7DCCB] rounded-xl text-xs font-bold bg-[#FBFAF5] focus:bg-white text-[#1B241F]"
                >
                  <option value="ALL">🏫 Toàn trường (Tất cả các lớp)</option>
                  <optgroup label="Từng lớp cụ thể">
                    {classList.map((lop) => (
                      <option key={lop} value={lop}>
                        Lớp {lop}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </div>
            ) : (
              <div className="space-y-1">
                <label className="text-[11px] font-extrabold text-[#5B6A61] flex items-center gap-1 uppercase">
                  <Layers className="w-3.5 h-3.5 text-[#3E7C6B]" />
                  1. Lớp báo cáo
                </label>
                <div className="p-2 border border-[#D7DCCB] rounded-xl text-xs font-extrabold bg-[#FBFAF5] text-[#1F3B32]">
                  Lớp {currentLop}
                </div>
              </div>
            )}

            {/* 2. Shift Filter */}
            <div className="space-y-1">
              <label className="text-[11px] font-extrabold text-[#5B6A61] flex items-center gap-1 uppercase">
                <Sun className="w-3.5 h-3.5 text-[#C98A3B]" />
                2. Lọc theo Ca học
              </label>
              <select
                value={shiftFilter}
                onChange={(e) => setShiftFilter(e.target.value as ReportShiftFilter)}
                className="w-full p-2 border border-[#D7DCCB] rounded-xl text-xs font-bold bg-[#FBFAF5] focus:bg-white text-[#1B241F]"
              >
                <option value="all">🌐 Tất cả các ca (Toàn trường)</option>
                <option value="morning">☀️ Chỉ Ca sáng</option>
                <option value="afternoon">🌤️ Chỉ Ca chiều</option>
                <option value="extra">🌙 Chỉ Ca trái buổi / Học thêm</option>
              </select>
            </div>

            {/* 3. Report Period Mode */}
            <div className="space-y-1">
              <label className="text-[11px] font-extrabold text-[#5B6A61] flex items-center gap-1 uppercase">
                <Calendar className="w-3.5 h-3.5 text-[#3E7C6B]" />
                3. Kỳ thời gian báo cáo
              </label>
              <select
                value={reportMode}
                onChange={(e) => handleModeChange(e.target.value as ReportMode)}
                className="w-full p-2 border border-[#D7DCCB] rounded-xl text-xs font-bold bg-[#FBFAF5] focus:bg-white text-[#1B241F]"
              >
                <option value="week">🗓️ Theo tuần (VD: Thứ 2 – Thứ 6)</option>
                <option value="custom">⏳ Tùy chọn từ ngày ... đến ngày ...</option>
                <option value="day">📅 Theo 1 ngày cụ thể</option>
                <option value="month">📆 Theo tháng</option>
                <option value="semester">🏛️ Theo học kỳ</option>
              </select>
            </div>

            {/* 4. Status / Content Type Filter */}
            <div className="space-y-1">
              <label className="text-[11px] font-extrabold text-[#5B6A61] flex items-center gap-1 uppercase">
                <Filter className="w-3.5 h-3.5 text-[#3E7C6B]" />
                4. Nội dung cần xuất
              </label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as ReportStatusFilter)}
                className="w-full p-2 border border-[#D7DCCB] rounded-xl text-xs font-bold bg-[#FBFAF5] focus:bg-white text-[#1B241F]"
              >
                <option value="all">📊 Tất cả (Tổng hợp + Vắng, Nợ/Trả đơn, ĐD hộ, Ảnh EXIF)</option>
                <option value="all_absent">📋 Chỉ xuất DS Vắng (Có phép + Không phép)</option>
                <option value="excused_only">📝 Chỉ xuất DS Vắng có phép</option>
                <option value="unexcused_only">🚨 Chỉ xuất DS Vắng không phép</option>
                <option value="owing_paper">⏳ Chỉ xuất DS Đang nợ đơn xin phép</option>
                <option value="paid_paper">✅ Chỉ xuất DS Đã trả / Đã nộp đơn xin phép</option>
                <option value="proxy_checkin">📸 Chỉ xuất DS Điểm danh hộ (Kèm ảnh &amp; EXIF)</option>
                <option value="late_only">⏰ Chỉ xuất DS Học sinh đi muộn</option>
              </select>
            </div>
          </div>

          {/* Row 2: Detailed Date Range + Weekdays + Time-of-Day Window */}
          <div className="p-3 bg-[#FAF9F5] border border-[#D7DCCB] rounded-xl grid grid-cols-1 lg:grid-cols-12 gap-3 items-center">
            {/* Date / Range Picker (4 cols) */}
            <div className="lg:col-span-4 space-y-1">
              <label className="text-[11px] font-extrabold text-[#1F3B32] block">
                {reportMode === 'day' && 'Chọn ngày báo cáo:'}
                {reportMode === 'week' && `Chọn tuần (${getWeekRange(targetValue).label}):`}
                {reportMode === 'month' && 'Chọn tháng báo cáo:'}
                {reportMode === 'semester' && 'Chọn học kỳ:'}
                {reportMode === 'custom' && 'Khoảng ngày tùy chọn (Từ ngày – Đến ngày):'}
              </label>

              {reportMode === 'day' && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleShiftDate(-1)}
                    className="p-1.5 border border-[#D7DCCB] bg-white rounded-lg hover:bg-[#EEF1E7] text-[#1B241F] cursor-pointer"
                    title="Ngày trước"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <input
                    type="date"
                    value={targetValue}
                    onChange={(e) => setTargetValue(e.target.value)}
                    className="flex-1 p-1.5 border border-[#D7DCCB] rounded-lg text-xs font-bold bg-white text-[#1B241F]"
                  />
                  <button
                    type="button"
                    onClick={() => handleShiftDate(1)}
                    className="p-1.5 border border-[#D7DCCB] bg-white rounded-lg hover:bg-[#EEF1E7] text-[#1B241F] cursor-pointer"
                    title="Ngày sau"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}

              {reportMode === 'week' && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleShiftDate(-7)}
                    className="p-1.5 border border-[#D7DCCB] bg-white rounded-lg hover:bg-[#EEF1E7] text-[#1B241F] cursor-pointer"
                    title="Tuần trước"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <input
                    type="date"
                    value={targetValue}
                    onChange={(e) => setTargetValue(e.target.value)}
                    className="flex-1 p-1.5 border border-[#D7DCCB] rounded-lg text-xs font-bold bg-white text-[#1B241F]"
                    title="Chọn bất kỳ ngày nào trong tuần cần xuất"
                  />
                  <button
                    type="button"
                    onClick={() => handleShiftDate(7)}
                    className="p-1.5 border border-[#D7DCCB] bg-white rounded-lg hover:bg-[#EEF1E7] text-[#1B241F] cursor-pointer"
                    title="Tuần sau"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}

              {reportMode === 'month' && (
                <input
                  type="month"
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  className="w-full p-1.5 border border-[#D7DCCB] rounded-lg text-xs font-bold bg-white text-[#1B241F]"
                />
              )}

              {reportMode === 'semester' && (
                <select
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  className="w-full p-1.5 border border-[#D7DCCB] rounded-lg text-xs font-bold bg-white text-[#1B241F]"
                >
                  <option value="HK1">Học kỳ 1 (Tháng 9 - Tháng 1)</option>
                  <option value="HK2">Học kỳ 2 (Tháng 2 - Tháng 8)</option>
                </select>
              )}

              {reportMode === 'custom' && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    value={customStartDate}
                    onChange={(e) => setCustomStartDate(e.target.value)}
                    className="flex-1 p-1.5 border border-[#D7DCCB] rounded-lg text-xs font-bold bg-white text-[#1B241F]"
                    title="Từ ngày"
                  />
                  <span className="text-xs font-bold text-[#5B6A61]">→</span>
                  <input
                    type="date"
                    value={customEndDate}
                    onChange={(e) => setCustomEndDate(e.target.value)}
                    className="flex-1 p-1.5 border border-[#D7DCCB] rounded-lg text-xs font-bold bg-white text-[#1B241F]"
                    title="Đến ngày"
                  />
                </div>
              )}
            </div>

            {/* Weekday Filter (4 cols) */}
            <div className="lg:col-span-4 space-y-1.5">
              <div className="flex items-center justify-between gap-1 flex-wrap">
                <span className="text-[11px] font-extrabold text-[#1F3B32]">
                  Các thứ trong tuần:
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={reportMode === 'day'}
                    onClick={() => setWeekdays([1, 2, 3, 4, 5])}
                    className="px-2 py-0.5 rounded bg-[#E1EEE8] hover:bg-[#d1e5dc] text-[#245346] text-[10px] font-extrabold cursor-pointer disabled:opacity-40"
                  >
                    T2–T6
                  </button>
                  <button
                    type="button"
                    disabled={reportMode === 'day'}
                    onClick={() => setWeekdays([1, 2, 3, 4, 5, 6])}
                    className="px-2 py-0.5 rounded bg-[#E1EEE8] hover:bg-[#d1e5dc] text-[#245346] text-[10px] font-extrabold cursor-pointer disabled:opacity-40"
                  >
                    T2–T7
                  </button>
                  <button
                    type="button"
                    disabled={reportMode === 'day'}
                    onClick={() => setWeekdays([1, 2, 3, 4, 5, 6, 0])}
                    className="px-2 py-0.5 rounded bg-[#EEF1E7] hover:bg-[#e1e6d7] text-[#5B6A61] text-[10px] font-bold cursor-pointer disabled:opacity-40"
                  >
                    Cả tuần
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1 flex-wrap">
                {WEEKDAY_ITEMS.map((item) => {
                  const active = weekdays.includes(item.value);
                  return (
                    <button
                      key={item.value}
                      type="button"
                      disabled={reportMode === 'day'}
                      onClick={() => toggleWeekday(item.value)}
                      title={item.full}
                      className={`px-2 py-1 rounded-lg text-[11px] font-extrabold border transition-colors cursor-pointer disabled:opacity-50 ${
                        active
                          ? 'bg-[#1F3B32] text-[#F4F0E4] border-[#1F3B32]'
                          : 'bg-white text-[#5B6A61] border-[#D7DCCB] hover:bg-[#EEF1E7]'
                      }`}
                    >
                      {item.short}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Time-of-Day Filter (4 cols) */}
            <div className="lg:col-span-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-[#1F3B32] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableTimeFilter}
                    onChange={(e) => setEnableTimeFilter(e.target.checked)}
                    className="rounded border-[#D7DCCB] text-[#245346] focus:ring-[#3E7C6B]"
                  />
                  <Clock className="w-3.5 h-3.5 text-[#3E7C6B]" />
                  <span>Lọc theo khung giờ (24h):</span>
                </label>

                {enableTimeFilter && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setStartTime('06:30');
                        setEndTime('11:30');
                      }}
                      className="px-1.5 py-0.5 rounded bg-[#FEF7EC] text-[#8C5E14] border border-[#C98A3B]/40 text-[10px] font-bold cursor-pointer"
                    >
                      Sáng
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStartTime('12:30');
                        setEndTime('17:30');
                      }}
                      className="px-1.5 py-0.5 rounded bg-[#E1EEE8] text-[#245346] border border-[#3E7C6B]/40 text-[10px] font-bold cursor-pointer"
                    >
                      Chiều
                    </button>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] font-bold text-[#5B6A61]">Từ</span>
                <Time24Input
                  value={startTime}
                  disabled={!enableTimeFilter}
                  onChange={setStartTime}
                  ariaLabel="Từ giờ"
                  className="text-xs py-1"
                />
                <span className="text-[11px] font-bold text-[#5B6A61]">đến</span>
                <Time24Input
                  value={endTime}
                  disabled={!enableTimeFilter}
                  onChange={setEndTime}
                  ariaLabel="Đến giờ"
                  className="text-xs py-1"
                />
              </div>
            </div>
          </div>

          {/* Row 3: Preset Save & Export Actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              {isAdmin && (
                <button
                  type="button"
                  onClick={handleSavePreset}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#E1EEE8] hover:bg-[#d0e4db] text-[#1F3B32] border border-[#3E7C6B]/40 rounded-xl text-xs font-extrabold transition-colors cursor-pointer"
                  title="Lưu cài đặt thời gian, các thứ trong tuần, ca học và khung giờ này làm mặc định cho BGH"
                >
                  <Save className="w-3.5 h-3.5 text-[#245346]" />
                  <span>Lưu cài đặt báo cáo BGH</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#FAF9F5] hover:bg-[#EEF1E7] text-[#5B6A61] border border-[#D7DCCB] rounded-xl text-xs font-bold transition-colors cursor-pointer"
                title="Đặt lại bộ lọc về mặc định (Tuần • Thứ 2 đến Thứ 6 • Toàn trường)"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Mặc định (T2–T6)</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportPDF}
                className="flex-1 sm:flex-initial inline-flex justify-center items-center gap-1.5 px-4 py-2 bg-[#1F3B32] hover:bg-[#274A3E] text-white rounded-xl text-xs font-extrabold shadow-xs transition-colors cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5 text-emerald-300" />
                <span>In / Xuất PDF đầy đủ minh chứng</span>
              </button>
              <button
                type="button"
                onClick={handleExportCSV}
                className="flex-1 sm:flex-initial inline-flex justify-center items-center gap-1.5 px-4 py-2 bg-[#3E7C6B] hover:bg-[#346a5b] text-white rounded-xl text-xs font-extrabold shadow-xs transition-colors cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Xuất Excel (CSV) chi tiết</span>
              </button>
            </div>
          </div>

          {bannerFeedback && (
            <div
              className={`p-2.5 rounded-xl text-xs font-bold flex items-center justify-between gap-2 ${
                bannerFeedback.type === 'success'
                  ? 'bg-[#E1EEE8] text-[#245346] border border-[#3E7C6B]/40'
                  : 'bg-[#F5DED5] text-[#7A3115] border border-red-300'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{bannerFeedback.msg}</span>
              </div>
              <button
                type="button"
                onClick={() => setBannerFeedback(null)}
                className="text-xs px-1.5 py-0.5 rounded hover:bg-black/5 cursor-pointer"
              >
                ✕
              </button>
            </div>
          )}
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {(() => {
            const startCfg = getSchoolAttendanceStart();
            if (!startCfg.enabled || !startCfg.startDate) return null;
            return (
              <div className="bg-[#FEF7EC] border border-[#C98A3B]/40 text-[#7A521E] rounded-xl px-3.5 py-2.5 text-xs flex items-center gap-2 font-medium">
                <Calendar className="w-4 h-4 text-[#C98A3B] shrink-0" />
                <span>
                  Thống kê chuyên cần &amp; vắng mặt toàn trường chỉ tính từ{' '}
                  <b className="font-mono">{startCfg.startTime}</b> ngày{' '}
                  <b>{fmtDateVN(startCfg.startDate)}</b> trở đi (các ngày trước mốc BGH cài đặt đã được loại trừ).
                </span>
              </div>
            );
          })()}

          {/* ================= CASE 1: TOÀN TRƯỜNG ================= */}
          {currentLop === 'ALL' && schoolReport && (
            <div className="space-y-4">
              {/* Overview Metric Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-2">
                <div className="p-2.5 bg-white border border-[#D7DCCB] rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-[#1F3B32]">{schoolReport.totalClasses}</div>
                  <div className="text-[10px] font-bold text-[#5B6A61] uppercase">Số lớp</div>
                </div>
                <div className="p-2.5 bg-white border border-[#D7DCCB] rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-[#1F3B32]">{schoolReport.totalStudents}</div>
                  <div className="text-[10px] font-bold text-[#5B6A61] uppercase">Tổng HS</div>
                </div>
                <div className="p-2.5 bg-white border border-[#D7DCCB] rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-[#245346]">{schoolReport.totalPresent}</div>
                  <div className="text-[10px] font-bold text-[#245346] uppercase">Có mặt</div>
                </div>
                <div className="p-2.5 bg-white border border-[#D7DCCB] rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-[#7A521E]">{schoolReport.totalExcused}</div>
                  <div className="text-[10px] font-bold text-[#7A521E] uppercase">Có phép</div>
                </div>
                <div className="p-2.5 bg-white border border-[#D7DCCB] rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-[#B3492F]">{schoolReport.totalAbsent}</div>
                  <div className="text-[10px] font-bold text-[#B3492F] uppercase">Vắng KP</div>
                </div>
                <div className="p-2.5 bg-red-50/70 border border-red-200 rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-red-700">{schoolReport.totalOwingPaper || 0}</div>
                  <div className="text-[10px] font-bold text-red-700 uppercase">Đang nợ đơn</div>
                </div>
                <div className="p-2.5 bg-emerald-50/70 border border-emerald-200 rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-emerald-800">{schoolReport.totalPaidPaper || 0}</div>
                  <div className="text-[10px] font-bold text-emerald-800 uppercase">Đã trả đơn</div>
                </div>
                <div className="p-2.5 bg-indigo-50/70 border border-indigo-200 rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-indigo-800">{schoolReport.totalProxyCheckin || 0}</div>
                  <div className="text-[10px] font-bold text-indigo-800 uppercase">Điểm danh hộ</div>
                </div>
                <div className="p-2.5 bg-[#E1EEE8] border border-[#3E7C6B]/40 rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-[#1F3B32]">{schoolReport.schoolRate}%</div>
                  <div className="text-[10px] font-bold text-[#245346] uppercase">Chuyên cần</div>
                </div>
              </div>

              {/* Table of Classes Summary (shown when statusFilter === 'all') */}
              {statusFilter === 'all' && (
                <div className="bg-white border border-[#D7DCCB] rounded-2xl overflow-hidden shadow-xs">
                  <div className="p-3 bg-[#EEF1E7] border-b border-[#D7DCCB] flex justify-between items-center flex-wrap gap-2">
                    <h3 className="text-xs font-bold text-[#1F3B32] uppercase tracking-wider flex items-center gap-1.5">
                      <School className="w-3.5 h-3.5 text-[#3E7C6B]" />
                      Bảng tổng hợp chuyên cần, nợ/trả đơn &amp; điểm danh hộ các lớp ({schoolReport.classes.length} lớp)
                    </h3>
                    <span className="text-[11px] text-[#5B6A61]">
                      Nhấp vào lớp để xem chi tiết từng học sinh
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#FAF9F5] border-b border-[#D7DCCB] text-[#5B6A61] uppercase">
                        <tr>
                          <th className="p-2.5 font-bold text-center w-10">STT</th>
                          <th className="p-2.5 font-bold">Lớp</th>
                          <th className="p-2.5 font-bold text-center">Ca học</th>
                          <th className="p-2.5 font-bold text-center">Sĩ số</th>
                          <th className="p-2.5 font-bold text-center">Số buổi</th>
                          <th className="p-2.5 font-bold text-center text-[#245346]">Có mặt</th>
                          <th className="p-2.5 font-bold text-center text-[#7A521E]">Có phép</th>
                          <th className="p-2.5 font-bold text-center text-[#B3492F]">Vắng KP</th>
                          <th className="p-2.5 font-bold text-center text-red-700">Nợ đơn</th>
                          <th className="p-2.5 font-bold text-center text-emerald-800">Đã trả đơn</th>
                          <th className="p-2.5 font-bold text-center text-indigo-800">ĐD hộ</th>
                          <th className="p-2.5 font-bold text-center">Tỷ lệ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#D7DCCB]">
                        {schoolReport.classes.length === 0 ? (
                          <tr>
                            <td colSpan={12} className="p-6 text-center text-[#5B6A61] italic">
                              Không có lớp học nào thuộc ca học đã chọn
                            </td>
                          </tr>
                        ) : (
                          schoolReport.classes.map((c, idx) => (
                            <tr
                              key={c.lop}
                              onClick={() => setCurrentLop(c.lop)}
                              className="hover:bg-[#F2F7F4] cursor-pointer transition-colors"
                            >
                              <td className="p-2.5 text-center text-[#5B6A61]">{idx + 1}</td>
                              <td className="p-2.5 font-bold text-[#1F3B32]">
                                <span className="text-[#3E7C6B] hover:underline">Lớp {c.lop}</span>
                              </td>
                              <td className="p-2.5 text-center">
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                    c.shift === 'afternoon'
                                      ? 'bg-[#E1EEE8] text-[#245346]'
                                      : 'bg-[#FEF7EC] text-[#8C5E14]'
                                  }`}
                                >
                                  {c.shift === 'afternoon' ? 'Ca chiều' : 'Ca sáng'}
                                </span>
                              </td>
                              <td className="p-2.5 text-center font-semibold text-[#1B241F]">
                                {c.totalStudents}
                              </td>
                              <td className="p-2.5 text-center font-semibold text-[#5B6A61]">
                                {c.totalDaysRecorded}
                              </td>
                              <td className="p-2.5 text-center font-bold text-[#245346]">
                                {c.presentCount}
                              </td>
                              <td className="p-2.5 text-center font-bold text-[#7A521E]">
                                {c.excusedCount}
                              </td>
                              <td className="p-2.5 text-center font-bold text-[#B3492F]">
                                {c.absentCount}
                              </td>
                              <td className="p-2.5 text-center font-bold text-red-700">
                                {c.owingPaperCount || 0}
                              </td>
                              <td className="p-2.5 text-center font-bold text-emerald-800">
                                {c.paidPaperCount || 0}
                              </td>
                              <td className="p-2.5 text-center font-bold text-indigo-800">
                                {c.proxyCheckinCount || 0}
                              </td>
                              <td className="p-2.5 text-center">
                                <span
                                  className={`px-2 py-0.5 rounded-full font-bold text-[11px] ${
                                    c.rate < 60
                                      ? 'bg-red-100 text-red-800'
                                      : c.rate < 85
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                  }`}
                                >
                                  {c.rate}%
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                      {schoolReport.classes.length > 0 && (
                        <tfoot className="bg-[#EBF3EE] font-bold border-t-2 border-[#1F3B32] text-[#1F3B32]">
                          <tr>
                            <td colSpan={3} className="p-2.5 text-center">
                              TỔNG CỘNG
                            </td>
                            <td className="p-2.5 text-center">{schoolReport.totalStudents}</td>
                            <td className="p-2.5 text-center">-</td>
                            <td className="p-2.5 text-center text-[#245346]">
                              {schoolReport.totalPresent}
                            </td>
                            <td className="p-2.5 text-center text-[#7A521E]">
                              {schoolReport.totalExcused}
                            </td>
                            <td className="p-2.5 text-center text-[#B3492F]">
                              {schoolReport.totalAbsent}
                            </td>
                            <td className="p-2.5 text-center text-red-700">
                              {schoolReport.totalOwingPaper || 0}
                            </td>
                            <td className="p-2.5 text-center text-emerald-800">
                              {schoolReport.totalPaidPaper || 0}
                            </td>
                            <td className="p-2.5 text-center text-indigo-800">
                              {schoolReport.totalProxyCheckin || 0}
                            </td>
                            <td className="p-2.5 text-center text-sm font-black text-[#1F3B32]">
                              {schoolReport.schoolRate}%
                            </td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                </div>
              )}

              {/* Detailed Records List for whole school */}
              <div className="bg-white border border-[#D7DCCB] rounded-2xl p-4 shadow-xs">
                <div className="flex justify-between items-center mb-3 flex-wrap gap-2">
                  <h3 className="text-xs font-bold text-[#1F3B32] uppercase tracking-wider flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-[#B3492F]" />
                    {getStatusTitleLabel()} ({detailedRecords.length} lượt)
                  </h3>
                  <span className="text-[11px] text-[#5B6A61] font-medium">{fullPeriodSummary}</span>
                </div>

                {detailedRecords.length === 0 ? (
                  <p className="text-xs text-[#5B6A61] italic text-center py-4">
                    Không có học sinh nào trong danh sách theo điều kiện lọc hiện tại.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {detailedRecords.map((r, i) => renderDetailedRecordCardUI(r, i, true))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ================= CASE 2: TỪNG LỚP CỤ THỂ ================= */}
          {currentLop !== 'ALL' && classReport && (
            <div className="space-y-4">
              {/* Class overview stats */}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                <div className="p-2.5 bg-white border border-[#D7DCCB] rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-[#1F3B32]">
                    {classReport.students.length}
                  </div>
                  <div className="text-[10px] font-bold text-[#5B6A61] uppercase">Sĩ số lớp</div>
                </div>
                <div className="p-2.5 bg-white border border-[#D7DCCB] rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-[#1F3B32]">
                    {classReport.totalDaysRecorded}
                  </div>
                  <div className="text-[10px] font-bold text-[#5B6A61] uppercase">Buổi ghi nhận</div>
                </div>
                <div className="p-2.5 bg-white border border-[#D7DCCB] rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-[#B3492F]">{detailedRecords.length}</div>
                  <div className="text-[10px] font-bold text-[#B3492F] uppercase">Lượt chi tiết</div>
                </div>
                <div className="p-2.5 bg-red-50/70 border border-red-200 rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-red-700">
                    {classReport.owingPaperCount || 0}
                  </div>
                  <div className="text-[10px] font-bold text-red-700 uppercase">Đang nợ đơn</div>
                </div>
                <div className="p-2.5 bg-emerald-50/70 border border-emerald-200 rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-emerald-800">
                    {classReport.paidPaperCount || 0}
                  </div>
                  <div className="text-[10px] font-bold text-emerald-800 uppercase">Đã trả đơn</div>
                </div>
                <div className="p-2.5 bg-indigo-50/70 border border-indigo-200 rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-indigo-800">
                    {classReport.proxyCheckinCount || 0}
                  </div>
                  <div className="text-[10px] font-bold text-indigo-800 uppercase">Điểm danh hộ</div>
                </div>
                <div className="p-2.5 bg-[#E1EEE8] border border-[#3E7C6B]/40 rounded-xl text-center shadow-xs">
                  <div className="text-lg font-black text-[#1F3B32]">
                    {classReport.students.length > 0
                      ? Math.round(
                          classReport.students.reduce((acc, s) => acc + s.rate, 0) /
                            classReport.students.length
                        )
                      : 0}
                    %
                  </div>
                  <div className="text-[10px] font-bold text-[#245346] uppercase">Chuyên cần</div>
                </div>
              </div>

              {/* Student table (shown when statusFilter === 'all') */}
              {statusFilter === 'all' && (
                <div className="bg-white border border-[#D7DCCB] rounded-2xl overflow-hidden shadow-xs">
                  <div className="p-3 bg-[#EEF1E7] border-b border-[#D7DCCB] flex justify-between items-center">
                    <h3 className="text-xs font-bold text-[#1F3B32] uppercase tracking-wider flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-[#3E7C6B]" />
                      Danh sách học sinh lớp {currentLop} ({classReport.students.length} học sinh)
                    </h3>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#FAF9F5] border-b border-[#D7DCCB] text-[#5B6A61] uppercase">
                        <tr>
                          <th className="p-2.5 font-bold text-center w-10">STT</th>
                          <th className="p-2.5 font-bold">Mã HS</th>
                          <th className="p-2.5 font-bold">Họ và tên</th>
                          <th className="p-2.5 font-bold text-center">Tổng buổi</th>
                          <th className="p-2.5 font-bold text-center text-[#245346]">Có mặt</th>
                          <th className="p-2.5 font-bold text-center text-[#7A521E]">Có phép</th>
                          <th className="p-2.5 font-bold text-center text-[#B3492F]">Vắng KP</th>
                          <th className="p-2.5 font-bold text-center text-red-700">Nợ đơn</th>
                          <th className="p-2.5 font-bold text-center text-emerald-800">Đã trả đơn</th>
                          <th className="p-2.5 font-bold text-center text-indigo-800">ĐD hộ</th>
                          <th className="p-2.5 font-bold text-center">Tỷ lệ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#D7DCCB]">
                        {classReport.students.length === 0 ? (
                          <tr>
                            <td colSpan={11} className="p-6 text-center text-[#5B6A61] italic">
                              Chưa có danh sách học sinh trong lớp này
                            </td>
                          </tr>
                        ) : (
                          classReport.students.map((st, idx) => (
                            <tr
                              key={st.studentId}
                              className={idx % 2 === 0 ? 'bg-white' : 'bg-[#FAF9F5]'}
                            >
                              <td className="p-2.5 text-center text-[#5B6A61]">{idx + 1}</td>
                              <td className="p-2.5 font-mono text-[#5B6A61]">{st.studentId}</td>
                              <td className="p-2.5 font-bold text-[#1F3B32]">{st.name}</td>
                              <td className="p-2.5 text-center font-semibold text-[#5B6A61]">
                                {st.totalSessions}
                              </td>
                              <td className="p-2.5 text-center font-bold text-[#245346]">
                                {st.presentCount}
                              </td>
                              <td className="p-2.5 text-center font-bold text-[#7A521E]">
                                {st.excusedCount}
                              </td>
                              <td className="p-2.5 text-center font-bold text-[#B3492F]">
                                {st.absentCount}
                              </td>
                              <td className="p-2.5 text-center font-bold text-red-700">
                                {st.owingPaperCount || 0}
                              </td>
                              <td className="p-2.5 text-center font-bold text-emerald-800">
                                {st.paidPaperCount || 0}
                              </td>
                              <td className="p-2.5 text-center font-bold text-indigo-800">
                                {st.proxyCheckinCount || 0}
                              </td>
                              <td className="p-2.5 text-center">
                                <span
                                  className={`px-2 py-0.5 rounded-full font-bold text-[11px] ${
                                    st.rate < 60
                                      ? 'bg-red-100 text-red-800'
                                      : st.rate < 85
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                  }`}
                                >
                                  {st.rate}%
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Class Absence / Filtered Records & Proof Photos */}
              <div className="bg-white border border-[#D7DCCB] rounded-2xl p-4 shadow-xs">
                <div className="flex justify-between items-center mb-3 flex-wrap gap-2">
                  <h3 className="text-xs font-bold text-[#1F3B32] uppercase tracking-wider flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-[#B3492F]" />
                    {getStatusTitleLabel()} - Lớp {currentLop} ({detailedRecords.length} lượt)
                  </h3>
                  <span className="text-[11px] text-[#5B6A61] font-medium">{fullPeriodSummary}</span>
                </div>

                {detailedRecords.length === 0 ? (
                  <p className="text-xs text-[#5B6A61] italic text-center py-4">
                    Lớp không có trường hợp nào thỏa mãn bộ lọc trong khoảng thời gian này.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {detailedRecords.map((r, i) => renderDetailedRecordCardUI(r, i, false))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
