import React, { useState, useEffect, useRef } from 'react';
import {
  Calendar,
  Clock,
  X,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Power,
} from 'lucide-react';
import { SchoolAttendanceStart } from '../types';
import {
  fmtDateVN,
  getSchoolAttendanceStart,
  getSchoolShiftSchedules,
  localDateKey,
  pad,
} from '../utils/storage';
import { syncSaveSchoolAttendanceStart } from '../utils/firestoreSync';
import { Time24Input } from './Time24Input';

interface AdminAttendanceStartModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: (summaryMsg: string) => void;
}

function addDaysToDateKey(baseDateKey: string, days: number): string {
  const parts = baseDateKey.split('-').map(Number);
  if (parts.length !== 3) return localDateKey();
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function getNextMondayDateKey(baseDateKey: string): string {
  const parts = baseDateKey.split('-').map(Number);
  if (parts.length !== 3) return localDateKey();
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  const day = d.getDay(); // 0=Sun, 1=Mon...
  const diff = day === 0 ? 1 : 8 - day;
  d.setDate(d.getDate() + diff);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function getWeekdayLabelVN(dateKey: string): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return '';
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const names = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  return names[dt.getDay()] || '';
}

export const AdminAttendanceStartModal: React.FC<AdminAttendanceStartModalProps> = ({
  isOpen,
  onClose,
  onSaved,
}) => {
  const [enabled, setEnabled] = useState<boolean>(false);
  const [startDate, setStartDate] = useState<string>(localDateKey());
  const [startTime, setStartTime] = useState<string>('06:30');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const wasOpenRef = useRef<boolean>(false);

  const shiftSchedules = getSchoolShiftSchedules();

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      const current = getSchoolAttendanceStart();
      setEnabled(current.enabled);
      setStartDate(current.startDate || localDateKey());
      setStartTime(current.startTime || shiftSchedules.morning.startTime || '06:30');
      setErrorMsg(null);
      setSuccessMsg(null);
    }
  }, [isOpen, shiftSchedules.morning.startTime]);

  if (!isOpen) return null;

  const todayKey = localDateKey();
  const tomorrowKey = addDaysToDateKey(todayKey, 1);
  const nextMondayKey = getNextMondayDateKey(todayKey);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (enabled) {
      if (!startDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
        setErrorMsg('Vui lòng chọn ngày bắt đầu tính điểm danh hợp lệ.');
        return;
      }
      if (!startTime || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
        setErrorMsg('Vui lòng chọn giờ bắt đầu hợp lệ theo định dạng 24 giờ (HH:MM).');
        return;
      }
    }

    setIsSaving(true);
    try {
      const payload: SchoolAttendanceStart = {
        enabled,
        startDate: enabled ? startDate : startDate || '',
        startTime: startTime || '06:30',
        updatedAt: Date.now(),
      };
      await syncSaveSchoolAttendanceStart(payload);
      const summaryMsg = enabled
        ? `Đã cài đặt mốc bắt đầu tính điểm danh toàn trường: Từ ${payload.startTime} ngày ${fmtDateVN(payload.startDate)}. Các ngày trước mốc này sẽ không tính vắng mặt hoặc thống kê báo cáo.`
        : 'Đã tắt giới hạn ngày bắt đầu — Hệ thống tính điểm danh toàn trường cho tất cả các ngày.';
      setSuccessMsg(summaryMsg);
      onSaved(summaryMsg);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto">
      <form
        onSubmit={handleSave}
        className="bg-[#FBFAF5] border-[1.5px] border-[#1F3B32] rounded-2xl max-w-xl w-full max-h-[92vh] overflow-y-auto shadow-2xl p-5 sm:p-6 space-y-4"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-[#D7DCCB]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#1F3B32] text-[#F4F0E4] flex items-center justify-center shrink-0">
              <Calendar className="w-5 h-5 text-emerald-300" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-extrabold text-[#1B241F]">
                Ngày &amp; Giờ Bắt Đầu Tính Điểm Danh Toàn Trường
              </h3>
              <p className="text-xs text-[#5B6A61]">
                Ban Giám Hiệu quy định thời điểm chính thức bắt đầu tính chuyên cần cho toàn bộ các lớp trong trường.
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

        {/* Impact Notice */}
        <div className="bg-[#E1EEE8] border border-[#3E7C6B]/30 rounded-xl p-3 text-xs text-[#245346] flex items-start gap-2 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-[#3E7C6B] shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div>
              • Trước ngày giờ đã cài đặt, học sinh &amp; Ban Cán Sự chưa thể bấm điểm danh và <b>không bị đánh dấu Vắng không phép</b>.
            </div>
            <div>
              • Mọi dữ liệu thử nghiệm hoặc các ngày trước mốc này sẽ <b>không tính vào báo cáo chuyên cần (Ngày/Tuần/Tháng/HK)</b> và không hiện cảnh báo trễ hạn.
            </div>
          </div>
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

        {/* Mode Toggle */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => {
              setEnabled(true);
              setErrorMsg(null);
              setSuccessMsg(null);
            }}
            className={`p-3 rounded-xl border-[1.5px] text-left transition-all cursor-pointer ${
              enabled
                ? 'bg-[#1F3B32] text-[#F4F0E4] border-[#1F3B32] shadow-xs'
                : 'bg-white text-[#1B241F] border-[#D7DCCB] hover:border-[#3E7C6B]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold flex items-center gap-1.5">
                <Calendar className={`w-4 h-4 ${enabled ? 'text-emerald-300' : 'text-[#3E7C6B]'}`} />
                <span>Áp dụng mốc bắt đầu</span>
              </span>
              {enabled && (
                <span className="px-1.5 py-0.5 bg-emerald-400/20 text-emerald-200 rounded text-[10px] font-bold">
                  Đang chọn
                </span>
              )}
            </div>
            <p className={`text-[11px] mt-1 ${enabled ? 'text-emerald-100/80' : 'text-[#5B6A61]'}`}>
              Chỉ tính điểm danh từ đúng Ngày &amp; Giờ BGH chọn trở đi.
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setEnabled(false);
              setErrorMsg(null);
              setSuccessMsg(null);
            }}
            className={`p-3 rounded-xl border-[1.5px] text-left transition-all cursor-pointer ${
              !enabled
                ? 'bg-[#E1EEE8] text-[#1F3B32] border-[#3E7C6B] shadow-xs'
                : 'bg-white text-[#1B241F] border-[#D7DCCB] hover:border-[#3E7C6B]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold flex items-center gap-1.5">
                <Power className="w-4 h-4 text-[#3E7C6B]" />
                <span>Tính tất cả các ngày</span>
              </span>
              {!enabled && (
                <span className="px-1.5 py-0.5 bg-[#3E7C6B] text-white rounded text-[10px] font-bold">
                  Đang chọn
                </span>
              )}
            </div>
            <p className="text-[11px] mt-1 text-[#5B6A61]">
              Không giới hạn ngày bắt đầu — áp dụng điểm danh ngay lập tức.
            </p>
          </button>
        </div>

        {/* Date & 24h Time Inputs */}
        <div
          className={`bg-white border-[1.5px] rounded-2xl p-4 space-y-4 transition-opacity ${
            enabled ? 'border-[#3E7C6B]' : 'border-[#D7DCCB] opacity-70'
          }`}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label
                htmlFor="schoolAttendanceStartDate"
                className="block text-xs font-bold text-[#1B241F] mb-1.5"
              >
                Ngày bắt đầu tính điểm danh
              </label>
              <input
                id="schoolAttendanceStartDate"
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  setEnabled(true);
                  setErrorMsg(null);
                  setSuccessMsg(null);
                }}
                className="w-full bg-[#FAF8F2] border-[1.5px] border-[#D7DCCB] rounded-xl px-3 py-2 text-sm font-extrabold text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
              />
              {startDate && (
                <div className="text-[11px] text-[#245346] font-semibold mt-1">
                  {getWeekdayLabelVN(startDate)}, ngày {fmtDateVN(startDate)}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1B241F] mb-1.5">
                Giờ bắt đầu (Định dạng 24 giờ)
              </label>
              <Time24Input
                value={startTime}
                ariaLabel="Giờ bắt đầu tính điểm danh toàn trường"
                onChange={(val) => {
                  setStartTime(val);
                  setEnabled(true);
                  setErrorMsg(null);
                  setSuccessMsg(null);
                }}
                className="w-full text-sm"
              />
              <div className="text-[11px] text-[#5B6A61] mt-1 flex items-center gap-1">
                <Clock className="w-3 h-3 text-[#3E7C6B]" />
                <span>Tính từ {startTime} (24h)</span>
              </div>
            </div>
          </div>

          {/* Quick Date & Time Presets */}
          <div className="space-y-2 pt-2 border-t border-[#EFEAD8]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold text-[#5B6A61] mr-1">Chọn nhanh ngày:</span>
              <button
                type="button"
                onClick={() => {
                  setStartDate(todayKey);
                  setEnabled(true);
                  setSuccessMsg(null);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                  enabled && startDate === todayKey
                    ? 'bg-[#1F3B32] text-[#F4F0E4]'
                    : 'bg-[#EEF1EC] hover:bg-[#DCE1D8] text-[#1B241F]'
                }`}
              >
                Hôm nay ({fmtDateVN(todayKey)})
              </button>
              <button
                type="button"
                onClick={() => {
                  setStartDate(tomorrowKey);
                  setEnabled(true);
                  setSuccessMsg(null);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                  enabled && startDate === tomorrowKey
                    ? 'bg-[#1F3B32] text-[#F4F0E4]'
                    : 'bg-[#EEF1EC] hover:bg-[#DCE1D8] text-[#1B241F]'
                }`}
              >
                Ngày mai ({fmtDateVN(tomorrowKey)})
              </button>
              <button
                type="button"
                onClick={() => {
                  setStartDate(nextMondayKey);
                  setEnabled(true);
                  setSuccessMsg(null);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                  enabled && startDate === nextMondayKey
                    ? 'bg-[#1F3B32] text-[#F4F0E4]'
                    : 'bg-[#EEF1EC] hover:bg-[#DCE1D8] text-[#1B241F]'
                }`}
              >
                Thứ 2 tuần tới ({fmtDateVN(nextMondayKey)})
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold text-[#5B6A61] mr-1">Chọn nhanh giờ:</span>
              <button
                type="button"
                onClick={() => {
                  setStartTime('00:00');
                  setEnabled(true);
                  setSuccessMsg(null);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                  enabled && startTime === '00:00'
                    ? 'bg-[#3E7C6B] text-white'
                    : 'bg-[#EEF1EC] hover:bg-[#DCE1D8] text-[#1B241F]'
                }`}
              >
                00:00 (Đầu ngày)
              </button>
              <button
                type="button"
                onClick={() => {
                  setStartTime(shiftSchedules.morning.startTime);
                  setEnabled(true);
                  setSuccessMsg(null);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                  enabled && startTime === shiftSchedules.morning.startTime
                    ? 'bg-[#C98A3B] text-white'
                    : 'bg-[#FEF7EC] hover:bg-[#FCEBD0] text-[#8C5E14]'
                }`}
              >
                Ca sáng ({shiftSchedules.morning.startTime})
              </button>
              <button
                type="button"
                onClick={() => {
                  setStartTime(shiftSchedules.afternoon.startTime);
                  setEnabled(true);
                  setSuccessMsg(null);
                }}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                  enabled && startTime === shiftSchedules.afternoon.startTime
                    ? 'bg-[#1F3B32] text-[#F4F0E4]'
                    : 'bg-[#E1EEE8] hover:bg-[#CFE4DA] text-[#245346]'
                }`}
              >
                Ca chiều ({shiftSchedules.afternoon.startTime})
              </button>
            </div>
          </div>

          {enabled && startDate && (
            <div className="p-2.5 rounded-xl bg-[#FEF7EC] border border-[#C98A3B]/40 text-xs text-[#7A521E] font-semibold">
              📌 Toàn trường sẽ bắt đầu tính điểm danh từ lúc <b className="text-[#1B241F]">{startTime}</b> ngày{' '}
              <b className="text-[#1B241F]">{fmtDateVN(startDate)}</b>.
            </div>
          )}
        </div>

        {/* Footer */}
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
              : enabled
              ? `Lưu mốc bắt đầu (${startTime} • ${fmtDateVN(startDate)})`
              : 'Lưu (Tính tất cả các ngày)'}
          </button>
        </div>
      </form>
    </div>
  );
};
