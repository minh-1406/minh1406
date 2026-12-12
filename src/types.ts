export interface Student {
  id: string;
  name: string;
  isMonitor?: boolean;
}

export type AttendanceShift = 'morning' | 'afternoon';

export interface ShiftSchedulePreset {
  startTime: string; // "06:30"
  endTime: string; // "07:15"
  excuseDeadline: string; // "17:00"
  lateMinutes: number; // Thời gian cho phép đi muộn (phút), mặc định 10
}

export interface SchoolShiftSchedules {
  morning: ShiftSchedulePreset;
  afternoon: ShiftSchedulePreset;
  updatedAt?: number;
}

export interface SchoolAttendanceStart {
  enabled: boolean;
  startDate: string; // "YYYY-MM-DD"
  startTime: string; // "HH:MM" (24h format)
  updatedAt?: number;
}

export interface SchoolDefaultGps {
  lat: number;
  lng: number;
  radius: number; // in meters
  updatedAt?: number;
}

export interface ClassConfig {
  lat: number;
  lng: number;
  radius: number; // in meters
  startTime: string; // "06:30"
  endTime: string; // "07:15"
  excuseDeadline?: string; // "17:00" - Hạn chót duyệt/xử lý đơn nghỉ phép
  shift?: AttendanceShift; // Ca sáng hoặc Ca chiều do BGH thiết lập
  lateMinutes?: number; // Thời gian cho phép đi muộn (phút) theo ca học BGH cài đặt

  // Cấu hình điểm danh trái buổi (Học thêm / Phụ đạo / Môn khác)
  enableExtraShift?: boolean; // Cho phép điểm danh trái buổi
  extraStartTime?: string; // Giờ mở điểm danh trái buổi (VD: "13:30" hoặc "12:45")
  extraEndTime?: string; // Giờ khóa sổ điểm danh trái buổi (VD: "14:15" hoặc "13:15")
  extraLateMinutes?: number; // Số phút cho phép đi muộn của buổi trái buổi
  extraShiftDays?: number[]; // Các thứ trong tuần có lịch học trái buổi (1=T2 ... 6=T7, 0=CN)
  extraShiftLabel?: string; // Tên môn / ghi chú chung cho buổi trái buổi (VD: "Học thêm buổi chiều")
  extraShiftSubjects?: Record<string, string>; // Tên môn học thêm theo từng thứ (VD: { "1": "Toán", "3": "Tiếng Anh" })
}

export interface TeacherAuthState {
  isAuthenticated: boolean;
  activeClass: string; // The single class this teacher is authorized to view/manage
  isMaster?: boolean;
}

export interface AdminAuthState {
  isAuthenticated: boolean;
}

export interface UnionAuthState {
  isAuthenticated: boolean;
}

export type AttendanceStatus =
  | 'present'
  | 'late'
  | 'proxy_pending'
  | 'excused_pending'
  | 'excused_approved'
  | 'excused_rejected'
  | 'absent'
  | 'none';

export interface SystemSettings {
  masterPin?: string;
  maxLateDays: number; // Số ngày cho phép nộp & duyệt đơn trễ do BGH cấu hình
}

export interface PhotoExifMetadata {
  hasExif: boolean;
  dateTimeOriginal?: string | null;
  dateTimeOriginalRaw?: string | null;
  dateTimeModified?: string | null;
  fileLastModified?: number | null;
  exifLat?: number | null;
  exifLng?: number | null;
  exifAltitude?: number | null;
  exifGpsTimestamp?: string | null;
  cameraMake?: string | null;
  cameraModel?: string | null;
  lensModel?: string | null;
  software?: string | null;
  isEditedSoftware?: boolean;
  imageWidth?: number | null;
  imageHeight?: number | null;
  fileName?: string | null;
  fileSizeKB?: number | null;
  fileType?: string | null;
  captureToSubmitDiffMin?: number | null;
  exifDistanceToClass?: number | null;
  exifVsDeviceDistance?: number | null;
  validityLevel?: 'verified' | 'warning' | 'suspicious';
  validityNotes?: string[];
}

export interface AttendanceRecord {
  name: string;
  status: AttendanceStatus;
  checkinSource?: 'gps' | 'manual' | 'monitor_proxy';
  checkinTime?: number;
  distance?: number;
  flagged?: boolean;
  flagReason?: string;
  excuseReason?: string;
  excusePhoto?: string | null;
  excusePhotoCaptureTime?: string | null;
  excusePhotoFingerprint?: string;
  proxyPhoto?: string | null;
  proxyPhotoCaptureTime?: string | null;
  proxyPhotoFingerprint?: string;
  proxyPhotoRawFingerprint?: string;
  proxyPhotoMetadata?: PhotoExifMetadata | null;
  proxyLat?: number;
  proxyLng?: number;
  proxyAccuracy?: number;
  proxyClassLat?: number;
  proxyClassLng?: number;
  proxyClassRadius?: number;
  checkinLat?: number;
  checkinLng?: number;
  checkinAccuracy?: number;
  excuseSubmittedAt?: number;
  excuseDecidedAt?: number;
  lastUpdatedByTeacherAt?: number;
  lastUpdatedAction?: string;
  isLateExcuse?: boolean;
  excuseDebtType?: 'has_paper' | 'owing_paper';
  debtSupplementDeadline?: string;
  note?: string;
  isLockedAbsent?: boolean;
  lockedPenaltyReason?: string;
}

export interface DailyReportSignoff {
  isFinalized: boolean;
  finalizedAt: number;
  teacherName: string;
  signatureDataUrl?: string | null;
  note?: string;
  summary: {
    totalStudents: number;
    presentCount: number;
    lateCount: number;
    excusedCount: number;
    absentCount: number;
  };
}

export interface MonthlyReportSignoff {
  lop: string;
  monthKey: string; // e.g. "2026-12"
  signedAt: number;
  teacherName: string;
  signatureDataUrl?: string | null;
  note?: string;
  summary: {
    totalStudents: number;
    totalDaysRecorded: number;
    finalizedDaysCount: number;
    presentCount: number;
    excusedCount: number;
    absentCount: number;
    rate: number;
  };
}

export interface ClassTeacherProfile {
  teacherName: string;
  signatureDataUrl?: string | null;
}

export interface DayData {
  status: 'open' | 'closed';
  closedAt?: number;
  records: Record<string, AttendanceRecord>; // key is studentId
  deletedAt?: Record<string, number>; // tracks per-student deletions by teacher/admin
  dailyReportSignoff?: DailyReportSignoff | null;
}

export type UserRole = 'teacher' | 'student' | 'admin' | 'union';

export type ReportMode = 'day' | 'week' | 'month' | 'semester' | 'custom';

export type ReportShiftFilter = 'all' | 'morning' | 'afternoon' | 'extra';

export type ReportStatusFilter =
  | 'all'
  | 'all_absent'
  | 'excused_only'
  | 'unexcused_only'
  | 'owing_paper'
  | 'paid_paper'
  | 'proxy_checkin'
  | 'late_only';

export interface ReportFilterConfig {
  startDate?: string; // YYYY-MM-DD (used when mode === 'custom')
  endDate?: string; // YYYY-MM-DD (used when mode === 'custom')
  weekdays?: number[]; // 1 = T2, 2 = T3, 3 = T4, 4 = T5, 5 = T6, 6 = T7, 0 = CN
  shiftFilter?: ReportShiftFilter; // 'all' | 'morning' | 'afternoon' | 'extra'
  enableTimeFilter?: boolean; // filter records/sessions by time window
  startTime?: string; // "HH:MM" 24h
  endTime?: string; // "HH:MM" 24h
  statusFilter?: ReportStatusFilter; // filter detailed records by status
}

export interface StudentReportStats {
  studentId: string;
  name: string;
  totalSessions: number;
  presentCount: number;
  lateCount?: number;
  excusedCount: number;
  absentCount: number;
  owingPaperCount?: number;
  paidPaperCount?: number;
  proxyCheckinCount?: number;
  rate: number;
}

export interface ClassAttendanceReport {
  lop: string;
  totalDaysRecorded: number;
  finalizedDaysCount?: number;
  owingPaperCount?: number;
  paidPaperCount?: number;
  proxyCheckinCount?: number;
  lateCount?: number;
  students: StudentReportStats[];
}

export interface ClassSummaryReport {
  lop: string;
  totalStudents: number;
  totalDaysRecorded: number;
  finalizedDaysCount?: number;
  presentCount: number;
  lateCount?: number;
  excusedCount: number;
  absentCount: number;
  owingPaperCount?: number;
  paidPaperCount?: number;
  proxyCheckinCount?: number;
  rate: number;
  shift?: 'morning' | 'afternoon';
  monthlySignoff?: MonthlyReportSignoff | null;
}

export interface SchoolAttendanceReport {
  mode: ReportMode;
  targetValue: string;
  totalClasses: number;
  totalStudents: number;
  totalSessionsRecorded: number;
  totalPresent: number;
  totalLate?: number;
  totalExcused: number;
  totalAbsent: number;
  totalOwingPaper?: number;
  totalPaidPaper?: number;
  totalProxyCheckin?: number;
  schoolRate: number;
  classes: ClassSummaryReport[];
}

export interface DetailedAbsenceRecord {
  lop?: string;
  shift?: 'morning' | 'afternoon' | 'extra';
  date: string;
  studentId: string;
  name: string;
  status: AttendanceStatus;
  checkinSource?: 'gps' | 'manual' | 'monitor_proxy';
  distance?: number;
  flagged?: boolean;
  flagReason?: string;
  excuseReason?: string;
  excusePhoto?: string | null;
  excusePhotoCaptureTime?: string | null;
  excuseDebtType?: 'has_paper' | 'owing_paper';
  debtSupplementDeadline?: string;
  isLateExcuse?: boolean;
  isLockedAbsent?: boolean;
  lockedPenaltyReason?: string;
  proxyPhoto?: string | null;
  proxyPhotoCaptureTime?: string | null;
  proxyPhotoMetadata?: PhotoExifMetadata | null;
  proxyLat?: number;
  proxyLng?: number;
  proxyAccuracy?: number;
  checkinLat?: number;
  checkinLng?: number;
  checkinAccuracy?: number;
  checkinTime?: number;
  excuseSubmittedAt?: number;
  excuseDecidedAt?: number;
  lastUpdatedByTeacherAt?: number;
  lastUpdatedAction?: string;
  note?: string;
}

export interface ClassOperationLog {
  id: string;
  lop: string;
  date: string;
  timestamp: number;
  actorRole: 'gvcn' | 'student' | 'bcs';
  actorName: string;
  actorId?: string;
  actionTitle: string;
  details: string;
  photo?: string | null;
  photoCaptureTime?: string | null;
}


export interface TimeSlot {
  startTime: string; // "08:30"
  endTime: string;   // "09:15"
}

export interface SpecialCheckinRule {
  studentId: string;
  studentName: string;
  timeSlots: TimeSlot[];
  forceGps: boolean;
  forcePhoto: boolean;
  isActive: boolean;
}

export interface StudentDeviceBinding {
  lop: string;
  studentId: string;
  studentName: string;
  fingerprint: string;
  deviceLabel?: string;
  boundAt: number;
  lastSeenAt: number;
  changeCount: number;
  approvedByTeacher?: boolean;
}

export interface PendingDeviceRequest {
  id: string; // `${lopSlug}_${studentId}_${fp}` hoặc `${studentId}_${fp}`
  lop?: string;
  studentId: string;
  studentName: string;
  fingerprint: string;
  deviceLabel?: string;
  previousFingerprint?: string;
  reason?: string;
  requestedAt: number;
}
