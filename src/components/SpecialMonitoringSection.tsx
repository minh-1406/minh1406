import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Trash2, ShieldCheck, Check, X, Smartphone, RefreshCw } from 'lucide-react';
import { Student, SpecialCheckinRule, PendingDeviceRequest } from '../types';
import {
  syncGetSpecialRules,
  syncSaveSpecialRule,
  syncDeleteSpecialRule,
  syncGetPendingDevices,
  syncDeletePendingDevice,
  syncApproveDeviceChange,
} from '../utils/firestoreSync';
import { format24hDateTime } from '../utils/storage';
import { Time24Input } from './Time24Input';

interface SpecialMonitoringSectionProps {
  roster: Student[];
  selectedLop?: string;
  onDeviceBindingsChanged?: () => void;
}

export const SpecialMonitoringSection: React.FC<SpecialMonitoringSectionProps> = ({
  roster,
  selectedLop,
  onDeviceBindingsChanged,
}) => {
  const [rules, setRules] = useState<SpecialCheckinRule[]>([]);
  const [pendingRequests, setPendingRequests] = useState<PendingDeviceRequest[]>([]);
  const [newStudentId, setNewStudentId] = useState('');
  const [busyReqId, setBusyReqId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const showNotice = (msg: string, type: 'ok' | 'err' = 'ok') => {
    setNotice({ type, msg });
    window.setTimeout(() => setNotice(null), 5000);
  };

  const loadData = useCallback(async () => {
    const [dataRules, dataDevices] = await Promise.all([
      syncGetSpecialRules(),
      syncGetPendingDevices(),
    ]);
    setRules(dataRules);

    const rosterIdSet = new Set(roster.map((s) => s.id.trim().toLowerCase()));
    const filteredDevices = dataDevices.filter((req) => {
      if (selectedLop && req.lop) {
        return req.lop === selectedLop;
      }
      if (rosterIdSet.size > 0) {
        return rosterIdSet.has(req.studentId.trim().toLowerCase());
      }
      return true;
    });
    filteredDevices.sort((a, b) => (b.requestedAt || 0) - (a.requestedAt || 0));
    setPendingRequests(filteredDevices);
  }, [selectedLop, roster]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const addRule = async () => {
    const student = roster.find((s) => s.id === newStudentId);
    if (!student) {
      showNotice('Vui lòng chọn một học sinh trong danh sách lớp.', 'err');
      return;
    }

    const newRule: SpecialCheckinRule = {
      studentId: student.id,
      studentName: student.name,
      timeSlots: [{ startTime: '08:00', endTime: '09:00' }],
      forceGps: true,
      forcePhoto: true,
      isActive: true,
    };
    await syncSaveSpecialRule(newRule);
    setNewStudentId('');
    loadData();
  };

  const updateRule = async (rule: SpecialCheckinRule) => {
    await syncSaveSpecialRule(rule);
    loadData();
  };

  const deleteRule = async (studentId: string) => {
    await syncDeleteSpecialRule(studentId);
    loadData();
  };

  const handleApproveDevice = async (req: PendingDeviceRequest) => {
    setBusyReqId(req.id);
    try {
      const res = await syncApproveDeviceChange(req, selectedLop);
      if (!res.ok) {
        showNotice(res.message || 'Không thể duyệt đổi thiết bị lúc này.', 'err');
        return;
      }
      await loadData();
      onDeviceBindingsChanged?.();
      showNotice(
        `Đã duyệt đổi máy cho ${req.studentName} (${req.studentId}). Máy mới đã được khóa cố định và máy cũ đã tự động hủy hiệu lực.`
      );
    } finally {
      setBusyReqId(null);
    }
  };

  const handleRejectDevice = async (req: PendingDeviceRequest) => {
    setBusyReqId(req.id);
    try {
      await syncDeletePendingDevice(req.id);
      await loadData();
      showNotice(
        `Đã từ chối yêu cầu đổi máy của ${req.studentName} (${req.studentId}). Khóa máy gốc vẫn được giữ nguyên.`
      );
    } finally {
      setBusyReqId(null);
    }
  };

  return (
    <div className="space-y-4">
      {notice && (
        <div
          className={`px-3.5 py-2.5 rounded-xl text-xs font-bold border ${
            notice.type === 'ok'
              ? 'bg-[#E1EEE8] text-[#1F3B32] border-[#3E7C6B]/30'
              : 'bg-red-50 text-red-800 border-red-300'
          }`}
        >
          {notice.msg}
        </div>
      )}

      {/* Pending Device Change Requests (1 device <-> 1 student) */}
      {pendingRequests.length > 0 && (
        <div className="p-4 bg-amber-50 border-2 border-amber-300 rounded-2xl shadow-sm space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h3 className="text-sm font-black text-amber-950 flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-amber-700 animate-pulse" />
              Yêu cầu đổi thiết bị điểm danh — Khóa 1 máy / 1 HS ({pendingRequests.length})
            </h3>
            <button
              type="button"
              onClick={() => loadData()}
              className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-[11px] font-bold text-amber-900 inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" /> Làm mới
            </button>
          </div>
          <p className="text-[11px] text-amber-900 leading-relaxed">
            Khi bấm <b>Duyệt đổi máy</b>, hệ thống sẽ gắn cố định sang máy mới này và <b>tự động hủy hiệu lực máy cũ</b> của học sinh.
          </p>
          <div className="space-y-2">
            {pendingRequests.map((req) => (
              <div
                key={req.id}
                className="p-3 bg-white border border-amber-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="font-bold text-[#1B241F]">
                    {req.studentName}{' '}
                    <span className="text-gray-500 font-mono font-normal">({req.studentId})</span>
                  </div>
                  <div className="text-[11px] text-[#1F3B32] font-semibold">
                    📱 Máy mới: {req.deviceLabel || 'Thiết bị web'}{' '}
                    <span className="text-gray-500 font-mono font-normal">
                      ({req.fingerprint.substring(0, 10)})
                    </span>
                  </div>
                  {req.reason && (
                    <div className="text-[11px] text-slate-700">
                      <b>Lý do:</b> {req.reason}
                    </div>
                  )}
                  <div className="text-[10px] text-amber-800">
                    Gửi yêu cầu lúc: {format24hDateTime(req.requestedAt)}
                  </div>
                </div>
                <div className="flex gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={busyReqId === req.id}
                    onClick={() => handleApproveDevice(req)}
                    className="px-3 py-1.5 bg-[#245346] hover:bg-[#1a3d34] text-white rounded-lg font-bold flex items-center gap-1 cursor-pointer shadow-xs disabled:opacity-50"
                    title="Duyệt chuyển sang máy mới và hủy máy cũ"
                  >
                    <Check className="w-3.5 h-3.5" /> Duyệt đổi máy
                  </button>
                  <button
                    type="button"
                    disabled={busyReqId === req.id}
                    onClick={() => handleRejectDevice(req)}
                    className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold flex items-center gap-1 cursor-pointer shadow-xs disabled:opacity-50"
                    title="Từ chối"
                  >
                    <X className="w-3.5 h-3.5" /> Từ chối
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Special Monitoring Rules Section */}
      <div className="p-4 bg-white border border-[#D7DCCB] rounded-2xl shadow-sm space-y-4">
        <h3 className="text-sm font-black text-[#1F3B32] flex items-center gap-2">
          <ShieldCheck className="w-4 h-4" />
          Học sinh cần giám sát đặc biệt & Cài đặt khung giờ riêng
        </h3>

        <div className="flex gap-2">
          <select
            value={newStudentId}
            onChange={(e) => setNewStudentId(e.target.value)}
            className="flex-1 p-2 border border-[#D7DCCB] rounded-lg text-xs"
          >
            <option value="">Chọn học sinh...</option>
            {roster.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.id})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={addRule}
            className="px-3 py-2 bg-[#1F3B32] text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> Thêm theo dõi
          </button>
        </div>

        <div className="space-y-3">
          {rules.map((rule) => (
            <div
              key={rule.studentId}
              className="p-3 bg-[#FBFAF5] border border-[#D7DCCB] rounded-xl text-xs space-y-2"
            >
              <div className="flex justify-between items-center font-bold text-[#1F3B32]">
                <span>
                  {rule.studentName} ({rule.studentId})
                </span>
                <button
                  type="button"
                  onClick={() => deleteRule(rule.studentId)}
                  className="text-red-500 hover:text-red-700 cursor-pointer"
                  title="Xóa học sinh khỏi giám sát"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] font-bold text-[#5B6A61] block">
                  Các khung giờ điểm danh riêng:
                </span>
                {rule.timeSlots.map((slot, i) => (
                  <div key={i} className="flex gap-2 items-center">
                    <Time24Input
                      value={slot.startTime}
                      ariaLabel="Giờ bắt đầu khung giờ riêng"
                      onChange={(val) => {
                        const newSlots = [...rule.timeSlots];
                        newSlots[i].startTime = val;
                        updateRule({ ...rule, timeSlots: newSlots });
                      }}
                      className="bg-white text-xs px-2 py-1"
                    />
                    <span>đến</span>
                    <Time24Input
                      value={slot.endTime}
                      ariaLabel="Giờ kết thúc khung giờ riêng"
                      onChange={(val) => {
                        const newSlots = [...rule.timeSlots];
                        newSlots[i].endTime = val;
                        updateRule({ ...rule, timeSlots: newSlots });
                      }}
                      className="bg-white text-xs px-2 py-1"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const newSlots = rule.timeSlots.filter((_, index) => index !== i);
                        updateRule({ ...rule, timeSlots: newSlots });
                      }}
                      className="text-red-400 hover:text-red-600 cursor-pointer"
                      title="Xóa khung giờ này"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() =>
                  updateRule({
                    ...rule,
                    timeSlots: [...rule.timeSlots, { startTime: '09:00', endTime: '09:15' }],
                  })
                }
                className="text-emerald-700 font-bold text-[10px] underline block mb-2 cursor-pointer"
              >
                + Thêm khung giờ
              </button>

              <div className="flex gap-4 pt-2 border-t border-[#D7DCCB]">
                <label className="flex items-center gap-1.5 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rule.forceGps}
                    onChange={(e) => updateRule({ ...rule, forceGps: e.target.checked })}
                  />
                  <span>Bắt buộc lấy định vị GPS</span>
                </label>
                <label className="flex items-center gap-1.5 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rule.forcePhoto}
                    onChange={(e) => updateRule({ ...rule, forcePhoto: e.target.checked })}
                  />
                  <span>Bắt buộc chụp ảnh thực tế</span>
                </label>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
