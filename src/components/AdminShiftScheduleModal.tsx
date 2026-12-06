import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Clock,
  Sun,
  Sunset,
  X,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Search,
  MapPin,
} from 'lucide-react';
import { AttendanceShift, SchoolShiftSchedules } from '../types';
import {
  addMinutesToTime,
  getClassConfig,
  getEffectiveLateMinutes,
  getSchoolShiftSchedules,
  normalizeLateMinutes,
} from '../utils/storage';
import {
  syncBatchApplyClassShiftSchedules,
  syncSaveSchoolShiftSchedules,
} from '../utils/firestoreSync';
import { Time24Input } from './Time24Input';

interface AdminShiftScheduleModalProps {
  isOpen: boolean;
  onClose: () => void;
  classList: string[];
  onSaved: (summaryMsg: string) => void;
}

function extractGradeFromClassName(lop: string): string | null {
  const cleaned = lop.trim().replace(/^lớp\s*/i, '').trim();
  const match = cleaned.match(/^(1[0-2]|[1-9])(?=\D|$)/);
  return match && match[1] ? match[1] : null;
}

function getInitialClassShift(lop: string): AttendanceShift {
  const cfg = getClassConfig(lop);
  if (cfg?.shift === 'morning' || cfg?.shift === 'afternoon') {
    return cfg.shift;
  }
  if (cfg?.startTime && cfg.startTime >= '12:00') {
    return 'afternoon';
  }
  return 'morning';
}

export const AdminShiftScheduleModal: React.FC<AdminShiftScheduleModalProps> = ({
  isOpen,
  onClose,
  classList,
  onSaved,
}) => {
  const [schedules, setSchedules] = useState<SchoolShiftSchedules>(getSchoolShiftSchedules());
  const [lateDrafts, setLateDrafts] = useState<{ morning: string; afternoon: string }>({
    morning: String(getSchoolShiftSchedules().morning.lateMinutes),
    afternoon: String(getSchoolShiftSchedules().afternoon.lateMinutes),
  });
  const [classShifts, setClassShifts] = useState<Record<string, AttendanceShift>>({});
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  // Initialize draft state ONLY when modal transitions from closed -> open
  // (prevents 3-second polling in AdminView from overwriting unsaved selections)
  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }

    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      const latestSchedules = getSchoolShiftSchedules();
      setSchedules(latestSchedules);
      setLateDrafts({
        morning: String(latestSchedules.morning.lateMinutes),
        afternoon: String(latestSchedules.afternoon.lateMinutes),
      });

      const initialMap: Record<string, AttendanceShift> = {};
      classList.forEach((lop) => {
        initialMap[lop] = getInitialClassShift(lop);
      });
      setClassShifts(initialMap);
      setSearchTerm('');
      setErrorMsg(null);
      setSuccessMsg(null);
      return;
    }

    // If modal is already open and a brand-new class appears, add only missing keys
    setClassShifts((prev) => {
      let changed = false;
      const next = { ...prev };
      classList.forEach((lop) => {
        if (!(lop in next)) {
          next[lop] = getInitialClassShift(lop);
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [isOpen, classList]);

  const detectedGrades = useMemo(() => {
    const gradesSet = new Set<string>();
    classList.forEach((lop) => {
      const g = extractGradeFromClassName(lop);
      if (g) gradesSet.add(g);
    });
    return Array.from(gradesSet).sort((a, b) => Number(a) - Number(b));
  }, [classList]);

  const filteredClasses = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return classList;
    return classList.filter((lop) => lop.toLowerCase().includes(q));
  }, [classList, searchTerm]);

  const morningCount = useMemo(
    () => classList.filter((lop) => (classShifts[lop] || 'morning') === 'morning').length,
    [classList, classShifts]
  );
  const afternoonCount = classList.length - morningCount;

  if (!isOpen) return null;

  const updateShiftField = (
    shift: AttendanceShift,
    field: 'startTime' | 'endTime' | 'excuseDeadline',
    value: string
  ) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSchedules((prev) => ({
      ...prev,
      [shift]: {
        ...prev[shift],
        [field]: value,
      },
    }));
  };

  const parseLateDraft = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const num = Number(trimmed);
    if (!Number.isInteger(num) || num < 0 || num > 120) return null;
    return num;
  };

  const handleLateDraftChange = (shift: AttendanceShift, raw: string) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setLateDrafts((prev) => ({ ...prev, [shift]: raw }));
    const parsed = parseLateDraft(raw);
    if (parsed !== null) {
      setSchedules((prev) => ({
        ...prev,
        [shift]: {
          ...prev[shift],
          lateMinutes: parsed,
        },
      }));
    }
  };

  const handleLatePresetClick = (shift: AttendanceShift, mins: number) => {
    const clean = normalizeLateMinutes(mins);
    setErrorMsg(null);
    setSuccessMsg(null);
    setLateDrafts((prev) => ({ ...prev, [shift]: String(clean) }));
    setSchedules((prev) => ({
      ...prev,
      [shift]: {
        ...prev[shift],
        lateMinutes: clean,
      },
    }));
  };

  const handleAssignAll = (shift: AttendanceShift) => {
    const next: Record<string, AttendanceShift> = {};
    classList.forEach((lop) => {
      next[lop] = shift;
    });
    setClassShifts(next);
    setErrorMsg(null);
    setSuccessMsg(null);
  };

  const handleAssignGrade = (grade: string, shift: AttendanceShift) => {
    setClassShifts((prev) => {
      const next = { ...prev };
      classList.forEach((lop) => {
        if (extractGradeFromClassName(lop) === grade) {
          next[lop] = shift;
        }
      });
      return next;
    });
    setErrorMsg(null);
    setSuccessMsg(null);
  };

  const handleSaveAndApply = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const { morning, afternoon } = schedules;
    if (!morning.startTime || !morning.endTime || !morning.excuseDeadline) {
      setErrorMsg('Vui lòng nhập đầy đủ giờ mở, giờ khóa và hạn duyệt phép cho Ca sáng.');
      return;
    }
    if (morning.startTime >= morning.endTime) {
      setErrorMsg('Ca sáng: Giờ mở điểm danh phải sớm hơn giờ khóa đúng giờ.');
      return;
    }
    const morningLate = parseLateDraft(lateDrafts.morning);
    if (morningLate === null) {
      setErrorMsg('Ca sáng: Thời gian cho phép đi muộn phải là số nguyên từ 0 đến 120 phút.');
      return;
    }
    if (!afternoon.startTime || !afternoon.endTime || !afternoon.excuseDeadline) {
      setErrorMsg('Vui lòng nhập đầy đủ giờ mở, giờ khóa và hạn duyệt phép cho Ca chiều.');
      return;
    }
    if (afternoon.startTime >= afternoon.endTime) {
      setErrorMsg('Ca chiều: Giờ mở điểm danh phải sớm hơn giờ khóa đúng giờ.');
      return;
    }
    const afternoonLate = parseLateDraft(lateDrafts.afternoon);
    if (afternoonLate === null) {
      setErrorMsg('Ca chiều: Thời gian cho phép đi muộn phải là số nguyên từ 0 đến 120 phút.');
      return;
    }

    const nextSchedules: SchoolShiftSchedules = {
      morning: {
        ...morning,
        lateMinutes: morningLate,
      },
      afternoon: {
        ...afternoon,
        lateMinutes: afternoonLate,
      },
    };
    setSchedules(nextSchedules);

    setIsSaving(true);
    try {
      const morningLateLabel = morningLate > 0 ? `+${morningLate}p trễ` : 'không trễ';
      const afternoonLateLabel = afternoonLate > 0 ? `+${afternoonLate}p trễ` : 'không trễ';
      if (classList.length === 0) {
        await syncSaveSchoolShiftSchedules(nextSchedules);
        const msg = `Đã lưu khung giờ Ca sáng (${morning.startTime}–${morning.endTime}, ${morningLateLabel}) & Ca chiều (${afternoon.startTime}–${afternoon.endTime}, ${afternoonLateLabel}) làm mặc định cho trường.`;
        setSuccessMsg(msg);
        onSaved(msg);
      } else {
        const assignments = classList.map((lop) => ({
          lop,
          shift: classShifts[lop] || 'morning',
        }));
        const res = await syncBatchApplyClassShiftSchedules(assignments, nextSchedules);
        const msg = `Đã lưu và áp dụng đồng bộ giờ điểm danh cho ${res.updatedCount} lớp (${morningCount} lớp Ca sáng ${morning.startTime}–${morning.endTime}, ${morningLateLabel}; ${afternoonCount} lớp Ca chiều ${afternoon.startTime}–${afternoon.endTime}, ${afternoonLateLabel}). Tọa độ GPS các lớp được giữ nguyên.`;
        setSuccessMsg(msg);
        onSaved(msg);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const morningLatePreview = parseLateDraft(lateDrafts.morning) ?? schedules.morning.lateMinutes;
  const afternoonLatePreview = parseLateDraft(lateDrafts.afternoon) ?? schedules.afternoon.lateMinutes;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto">
      <form
        onSubmit={handleSaveAndApply}
        className="bg-[#FBFAF5] border-[1.5px] border-[#1F3B32] rounded-2xl max-w-4xl w-full max-h-[92vh] overflow-y-auto shadow-2xl p-5 sm:p-6 space-y-5"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-[#D7DCCB]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#1F3B32] text-[#F4F0E4] flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5 text-emerald-300" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-extrabold text-[#1B241F]">
                Thiết Lập Giờ Điểm Danh Toàn Trường (Ca Sáng / Ca Chiều)
              </h3>
              <p className="text-xs text-[#5B6A61]">
                Ban Giám Hiệu quy định khung giờ điểm danh và phân ca áp dụng đồng loạt cho tất cả các lớp trong trường.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="p-1.5 text-[#5B6A61] hover:text-[#1B241F] hover:bg-[#EEF1EC] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            title="Đóng"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* GPS Safety Banner */}
        <div className="bg-[#E1EEE8] border border-[#3E7C6B]/30 rounded-xl p-3 text-xs text-[#245346] flex items-start gap-2 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-[#3E7C6B] shrink-0 mt-0.5" />
          <span>
            Khi BGH lưu và áp dụng giờ điểm danh theo ca, hệ thống <b>chỉ cập nhật Ca học, Giờ mở, Giờ khóa, Thời gian đi muộn và Hạn duyệt phép</b>. Toàn bộ <b>vị trí GPS &amp; bán kính phòng học</b> mà GVCN đã thiết lập đều được <b>giữ nguyên tuyệt đối</b>.
          </span>
        </div>

        {errorMsg && (
          <div className="p-3 bg-[#F5DED5] text-[#7A3115] border border-red-300 rounded-xl text-xs font-semibold flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-3 bg-[#E1EEE8] text-[#245346] border border-[#3E7C6B]/40 rounded-xl text-xs font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[#3E7C6B]" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Shift Presets: Ca Sáng & Ca Chiều */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Morning Card */}
          <div className="bg-white border-[1.5px] border-[#C98A3B]/50 rounded-2xl p-4 space-y-3 shadow-2xs">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#EFEAD8]">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-[#FEF7EC] border border-[#C98A3B]/40 text-[#9A6318] flex items-center justify-center">
                  <Sun className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-sm font-extrabold text-[#1B241F]">Ca Sáng</h4>
                  <span className="text-[11px] text-[#5B6A61]">
                    {morningLatePreview > 0 ? (
                      <>
                        Đi muộn (+{morningLatePreview}p): đến{' '}
                        <b className="text-[#9A6318]">
                          {schedules.morning.endTime
                            ? addMinutesToTime(schedules.morning.endTime, morningLatePreview)
                            : '—'}
                        </b>
                      </>
                    ) : (
                      <>
                        Không tính đi muộn (khóa lúc{' '}
                        <b className="text-[#9A6318]">{schedules.morning.endTime || '—'}</b>)
                      </>
                    )}
                  </span>
                </div>
              </div>
              {classList.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleAssignAll('morning')}
                  className="px-2.5 py-1 bg-[#FEF7EC] hover:bg-[#FCEBD0] text-[#8C5E14] border border-[#C98A3B]/40 rounded-lg text-[11px] font-bold transition-colors cursor-pointer"
                >
                  Chọn tất cả Sáng
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-[#1B241F] mb-1">
                  Giờ mở ĐD
                </label>
                <Time24Input
                  value={schedules.morning.startTime}
                  ariaLabel="Ca sáng - Giờ mở điểm danh"
                  onChange={(val) => updateShiftField('morning', 'startTime', val)}
                  className="w-full text-xs sm:text-sm"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[#1B241F] mb-1">
                  Khóa đúng giờ
                </label>
                <Time24Input
                  value={schedules.morning.endTime}
                  ariaLabel="Ca sáng - Khóa đúng giờ"
                  onChange={(val) => updateShiftField('morning', 'endTime', val)}
                  className="w-full text-xs sm:text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="morningLateMinutesInput"
                  className="block text-[11px] font-bold text-[#1B241F] mb-1"
                >
                  Thời gian trễ (phút)
                </label>
                <div className="relative">
                  <input
                    id="morningLateMinutesInput"
                    type="number"
                    min={0}
                    max={120}
                    step={1}
                    value={lateDrafts.morning}
                    aria-label="Ca sáng - Thời gian cho phép đi muộn (phút)"
                    onChange={(e) => handleLateDraftChange('morning', e.target.value)}
                    className="w-full bg-[#FAF8F2] border-[1.5px] border-[#D7DCCB] rounded-lg pl-3 pr-11 py-1.5 text-xs sm:text-sm font-bold text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#C98A3B]"
                  />
                  <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-[#5B6A61] pointer-events-none">
                    phút
                  </span>
                </div>
                <div className="flex flex-wrap gap-1 mt-1.5">
                  {[0, 5, 10, 15, 20].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => handleLatePresetClick('morning', mins)}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
                        morningLatePreview === mins
                          ? 'bg-[#C98A3B] text-white border-[#C98A3B]'
                          : 'bg-[#FAF8F2] text-[#5B6A61] border-[#D7DCCB] hover:bg-[#FEF7EC]'
                      }`}
                    >
                      {mins}p
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[#1B241F] mb-1">
                  Hạn duyệt phép
                </label>
                <Time24Input
                  value={schedules.morning.excuseDeadline}
                  ariaLabel="Ca sáng - Hạn duyệt phép"
                  onChange={(val) => updateShiftField('morning', 'excuseDeadline', val)}
                  className="w-full text-xs sm:text-sm"
                />
              </div>
            </div>
          </div>

          {/* Afternoon Card */}
          <div className="bg-white border-[1.5px] border-[#3E7C6B]/50 rounded-2xl p-4 space-y-3 shadow-2xs">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#E3EAE5]">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-[#E1EEE8] border border-[#3E7C6B]/30 text-[#245346] flex items-center justify-center">
                  <Sunset className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-sm font-extrabold text-[#1B241F]">Ca Chiều</h4>
                  <span className="text-[11px] text-[#5B6A61]">
                    {afternoonLatePreview > 0 ? (
                      <>
                        Đi muộn (+{afternoonLatePreview}p): đến{' '}
                        <b className="text-[#245346]">
                          {schedules.afternoon.endTime
                            ? addMinutesToTime(schedules.afternoon.endTime, afternoonLatePreview)
                            : '—'}
                        </b>
                      </>
                    ) : (
                      <>
                        Không tính đi muộn (khóa lúc{' '}
                        <b className="text-[#245346]">{schedules.afternoon.endTime || '—'}</b>)
                      </>
                    )}
                  </span>
                </div>
              </div>
              {classList.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleAssignAll('afternoon')}
                  className="px-2.5 py-1 bg-[#E1EEE8] hover:bg-[#CFE4DA] text-[#245346] border border-[#3E7C6B]/40 rounded-lg text-[11px] font-bold transition-colors cursor-pointer"
                >
                  Chọn tất cả Chiều
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-[#1B241F] mb-1">
                  Giờ mở ĐD
                </label>
                <Time24Input
                  value={schedules.afternoon.startTime}
                  ariaLabel="Ca chiều - Giờ mở điểm danh"
                  onChange={(val) => updateShiftField('afternoon', 'startTime', val)}
                  className="w-full text-xs sm:text-sm"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[#1B241F] mb-1">
                  Khóa đúng giờ
                </label>
                <Time24Input
                  value={schedules.afternoon.endTime}
                  ariaLabel="Ca chiều - Khóa đúng giờ"
                  onChange={(val) => updateShiftField('afternoon', 'endTime', val)}
                  className="w-full text-xs sm:text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="afternoonLateMinutesInput"
                  className="block text-[11px] font-bold text-[#1B241F] mb-1"
                >
                  Thời gian trễ (phút)
                </label>
                <div className="relative">
                  <input
                    id="afternoonLateMinutesInput"
                    type="number"
                    min={0}
                    max={120}
                    step={1}
                    value={lateDrafts.afternoon}
                    aria-label="Ca chiều - Thời gian cho phép đi muộn (phút)"
                    onChange={(e) => handleLateDraftChange('afternoon', e.target.value)}
                    className="w-full bg-[#FAF8F2] border-[1.5px] border-[#D7DCCB] rounded-lg pl-3 pr-11 py-1.5 text-xs sm:text-sm font-bold text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
                  />
                  <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-[#5B6A61] pointer-events-none">
                    phút
                  </span>
                </div>
                <div className="flex flex-wrap gap-1 mt-1.5">
                  {[0, 5, 10, 15, 20].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => handleLatePresetClick('afternoon', mins)}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
                        afternoonLatePreview === mins
                          ? 'bg-[#1F3B32] text-[#F4F0E4] border-[#1F3B32]'
                          : 'bg-[#FAF8F2] text-[#5B6A61] border-[#D7DCCB] hover:bg-[#E1EEE8]'
                      }`}
                    >
                      {mins}p
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[#1B241F] mb-1">
                  Hạn duyệt phép
                </label>
                <Time24Input
                  value={schedules.afternoon.excuseDeadline}
                  ariaLabel="Ca chiều - Hạn duyệt phép"
                  onChange={(val) => updateShiftField('afternoon', 'excuseDeadline', val)}
                  className="w-full text-xs sm:text-sm"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Per-class Shift Assignment */}
        <div className="bg-white border border-[#D7DCCB] rounded-2xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h4 className="text-xs sm:text-sm font-extrabold text-[#1B241F]">
                Phân Ca Áp Dụng Từng Lớp ({classList.length} lớp)
              </h4>
              <p className="text-[11px] text-[#5B6A61]">
                Đang chọn: <b className="text-[#9A6318]">{morningCount} lớp Ca sáng</b> •{' '}
                <b className="text-[#245346]">{afternoonCount} lớp Ca chiều</b>
              </p>
            </div>

            {classList.length > 0 && (
              <div className="relative w-full sm:w-56">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#5B6A61]" />
                <input
                  type="text"
                  placeholder="Lọc nhanh tên lớp..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full bg-[#FAF8F2] border border-[#D7DCCB] rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
                />
              </div>
            )}
          </div>

          {/* Quick Grade-level Batch Assignment */}
          {detectedGrades.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 pb-1 border-t border-b border-[#EFEAD8]">
              <span className="text-[11px] font-bold text-[#5B6A61] mr-1">Chọn nhanh theo khối:</span>
              {detectedGrades.map((grade) => {
                const gradeClasses = classList.filter((lop) => extractGradeFromClassName(lop) === grade);
                const allMorning = gradeClasses.length > 0 && gradeClasses.every((lop) => (classShifts[lop] || 'morning') === 'morning');
                const allAfternoon = gradeClasses.length > 0 && gradeClasses.every((lop) => classShifts[lop] === 'afternoon');
                return (
                  <div
                    key={grade}
                    className="inline-flex items-center gap-1 bg-[#F7F6F0] border border-[#D7DCCB] rounded-lg px-2 py-1 text-[11px]"
                  >
                    <span className="font-extrabold text-[#1B241F]">Khối {grade}:</span>
                    <button
                      type="button"
                      onClick={() => handleAssignGrade(grade, 'morning')}
                      className={`px-1.5 py-0.5 rounded font-bold cursor-pointer transition-colors ${
                        allMorning
                          ? 'bg-[#C98A3B] text-white'
                          : 'bg-[#FEF7EC] hover:bg-[#FCEBD0] text-[#8C5E14]'
                      }`}
                    >
                      Sáng
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAssignGrade(grade, 'afternoon')}
                      className={`px-1.5 py-0.5 rounded font-bold cursor-pointer transition-colors ${
                        allAfternoon
                          ? 'bg-[#1F3B32] text-[#F4F0E4]'
                          : 'bg-[#E1EEE8] hover:bg-[#CFE4DA] text-[#245346]'
                      }`}
                    >
                      Chiều
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {classList.length === 0 ? (
            <div className="py-6 text-center text-xs text-[#5B6A61] bg-[#FAF8F2] rounded-xl border border-[#D7DCCB]">
              Trường chưa có lớp học nào. Bạn vẫn có thể lưu khung giờ Ca sáng / Ca chiều mặc định ngay bây giờ — các lớp tạo sau sẽ tự động áp dụng theo cấu hình này.
            </div>
          ) : filteredClasses.length === 0 ? (
            <div className="py-5 text-center text-xs text-[#5B6A61]">
              Không tìm thấy lớp nào khớp với "{searchTerm}".
            </div>
          ) : (
            <div className="max-h-64 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pr-1">
              {filteredClasses.map((lop) => {
                const shift = classShifts[lop] || 'morning';
                const cfg = getClassConfig(lop);
                const hasGps = Boolean(cfg && cfg.lat !== 0);
                return (
                  <div
                    key={lop}
                    className="p-2.5 rounded-xl border border-[#D7DCCB] bg-[#FAF8F2] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold text-[#1B241F] truncate">
                        Lớp {lop}
                      </div>
                      <div className="text-[10px] text-[#5B6A61] flex items-center gap-1 mt-0.5">
                        <MapPin className={`w-2.5 h-2.5 shrink-0 ${hasGps ? 'text-[#3E7C6B]' : 'text-amber-600'}`} />
                        <span className="truncate">
                          {cfg ? `${cfg.startTime}–${cfg.endTime} (+${getEffectiveLateMinutes(cfg, schedules)}p)` : 'Chưa có giờ'}
                          {!hasGps ? ' • Chưa GPS' : ''}
                        </span>
                      </div>
                    </div>

                    <div className="inline-flex rounded-lg border border-[#D7DCCB] bg-white p-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setClassShifts((prev) => ({ ...prev, [lop]: 'morning' }))
                        }
                        className={`px-2 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer inline-flex items-center gap-1 ${
                          shift === 'morning'
                            ? 'bg-[#C98A3B] text-white shadow-2xs'
                            : 'text-[#5B6A61] hover:bg-[#FAF8F2]'
                        }`}
                      >
                        <Sun className="w-3 h-3" />
                        <span>Sáng</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setClassShifts((prev) => ({ ...prev, [lop]: 'afternoon' }))
                        }
                        className={`px-2 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer inline-flex items-center gap-1 ${
                          shift === 'afternoon'
                            ? 'bg-[#1F3B32] text-[#F4F0E4] shadow-2xs'
                            : 'text-[#5B6A61] hover:bg-[#FAF8F2]'
                        }`}
                      >
                        <Sunset className="w-3 h-3" />
                        <span>Chiều</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-col sm:flex-row justify-end gap-2.5 pt-2 border-t border-[#D7DCCB]">
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="px-4 py-2.5 bg-[#EEF1EC] hover:bg-[#DCE1D8] text-[#1B241F] rounded-xl text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
          >
            Đóng
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="px-5 py-2.5 bg-[#1F3B32] hover:bg-[#274A3E] text-[#F4F0E4] rounded-xl text-xs sm:text-sm font-extrabold transition-colors cursor-pointer shadow-xs disabled:opacity-50"
          >
            {isSaving
              ? 'Đang lưu & đồng bộ toàn trường...'
              : classList.length > 0
              ? `Lưu & Áp dụng giờ cho tất cả ${classList.length} lớp`
              : 'Lưu khung giờ Ca sáng / Ca chiều mặc định'}
          </button>
        </div>
      </form>
    </div>
  );
};
