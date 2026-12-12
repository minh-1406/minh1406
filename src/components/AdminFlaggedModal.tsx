import React, { useMemo, useState, useEffect } from 'react';
import { X, AlertTriangle, Search, Clock, ShieldAlert } from 'lucide-react';
import { DayData } from '../types';
import {
  getSchoolId,
  fmtDateVN,
  fmtTime,
  getClassConfig,
  isClassSessionBeforeAttendanceStart,
  extractBaseDateKey,
  isExtraSessionDateKey,
  analyzeExtraSessionCluster,
} from '../utils/storage';
import { syncFromFirestore } from '../utils/firestoreSync';

interface AdminFlaggedModalProps {
  isOpen: boolean;
  onClose: () => void;
  classList: string[];
}

interface FlaggedRecord {
  lop: string;
  date: string;
  studentId: string;
  studentName: string;
  action: string;
  updatedAt: number;
  timeDiffHours?: number;
  type: 'device_duplicate' | 'late_update' | 'cluster_outlier';
  flagReason?: string;
}

export const AdminFlaggedModal: React.FC<AdminFlaggedModalProps> = ({ isOpen, onClose, classList }) => {
  const [storageTick, setStorageTick] = useState<number>(0);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void syncFromFirestore(false, { includeHistory: true }).then(() => {
      if (active) setStorageTick((t) => t + 1);
    });
    const onUpdate = () => setStorageTick((t) => t + 1);
    window.addEventListener('app_storage_updated', onUpdate);
    return () => {
      active = false;
      window.removeEventListener('app_storage_updated', onUpdate);
    };
  }, [isOpen]);

  const flaggedRecords = useMemo(() => {
    if (!isOpen) return [];
    const flags: FlaggedRecord[] = [];
    const schoolId = getSchoolId();
    const prefix = `sc_${schoolId}:day:`;

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) {
        try {
          const raw = localStorage.getItem(key);
          if (raw) {
            const dayData = JSON.parse(raw) as DayData;
            const parts = key.split(':');
            const dateStr = parts[parts.length - 1]; // YYYY-MM-DD hoặc YYYY-MM-DD_extra
            const slug = parts[parts.length - 2];
            
            // Find proper class name from slug
            const lopName = classList.find(c => c.replace(/\s+/g, '').toLowerCase() === slug) || slug.toUpperCase();
            const classCfg = getClassConfig(lopName);

            // Skip sessions before BGH school-wide attendance start threshold
            if (isClassSessionBeforeAttendanceStart(dateStr, classCfg)) {
              continue;
            }

            const baseDateStr = extractBaseDateKey(dateStr);
            const targetDateObj = new Date(`${baseDateStr}T00:00:00`);
            // Target date end: 23:59:59
            const targetDateEnd = new Date(targetDateObj);
            targetDateEnd.setHours(23, 59, 59, 999);

            if (dayData.records) {
              // 0. Check extra-session GPS cluster outliers (off-campus remote check-in fraud)
              if (isExtraSessionDateKey(dateStr)) {
                const cluster = analyzeExtraSessionCluster(dayData.records, classCfg?.radius);
                if (cluster.hasCluster && cluster.outlierIds.length > 0) {
                  cluster.outlierIds.forEach((studentId) => {
                    const rec = dayData.records[studentId];
                    if (!rec) return;
                    flags.push({
                      lop: lopName,
                      date: dateStr,
                      studentId,
                      studentName: rec.name || studentId,
                      action: 'Cảnh báo điểm danh trái buổi từ xa (lệch cụm lớp)',
                      updatedAt: rec.checkinTime || targetDateEnd.getTime(),
                      type: 'cluster_outlier',
                      flagReason:
                        cluster.reasonsByStudentId[studentId] ||
                        `Đứng lệch xa cụm lớp học trái buổi (ngưỡng ${cluster.clusterRadius}m)`,
                    });
                  });
                }
              }

              Object.keys(dayData.records).forEach((studentId) => {
                const rec = dayData.records[studentId];

                // 1. Check duplicate device flags (1 phone checking in for multiple students)
                if (rec.flagged) {
                  flags.push({
                    lop: lopName,
                    date: dateStr,
                    studentId,
                    studentName: rec.name,
                    action: 'Cảnh báo trùng thiết bị điểm danh hộ',
                    updatedAt: rec.checkinTime || targetDateEnd.getTime(),
                    type: 'device_duplicate',
                    flagReason: rec.flagReason || 'Cùng một thiết bị điểm danh cho nhiều học sinh trong ngày',
                  });
                }

                // 2. Check late updates (updated > 24h after end of target date)
                if (rec.lastUpdatedByTeacherAt && rec.lastUpdatedAction) {
                  const diffMs = rec.lastUpdatedByTeacherAt - targetDateEnd.getTime();
                  if (diffMs > 24 * 60 * 60 * 1000) {
                    flags.push({
                      lop: lopName,
                      date: dateStr,
                      studentId,
                      studentName: rec.name,
                      action: rec.lastUpdatedAction,
                      updatedAt: rec.lastUpdatedByTeacherAt,
                      timeDiffHours: Math.floor(diffMs / (1000 * 60 * 60)),
                      type: 'late_update',
                    });
                  }
                }
              });
            }
          }
        } catch (e) {
          // ignore
        }
      }
    }

    // Sort by most recently updated
    return flags.sort((a, b) => b.updatedAt - a.updatedAt);
  }, [isOpen, classList, storageTick]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-[#1B241F]/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-[#F4F0E4] rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden border border-[#D7DCCB]">
        {/* Header */}
        <div className="flex items-center justify-between p-4 sm:p-5 bg-white border-b border-[#D7DCCB]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 flex items-center justify-center">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-[#1B241F]">
                Cờ Cảnh Báo Bất Thường &amp; Trùng Thiết Bị
              </h2>
              <p className="text-[12px] text-[#5B6A61] font-medium mt-0.5">
                Phát hiện trùng thiết bị điểm danh hộ, điểm danh trái buổi lệch xa cụm lớp và các trường hợp cập nhật trễ sau 24 giờ.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-[#5B6A61] hover:bg-[#EEF1E7] hover:text-[#1B241F] rounded-xl transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 bg-[#F7F6F0]">
          {flaggedRecords.length === 0 ? (
            <div className="text-center py-12">
              <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto mb-4">
                <ShieldAlert className="w-8 h-8 opacity-50" />
              </div>
              <h3 className="text-[#1B241F] font-bold mb-1">Không có cảnh báo bất thường nào</h3>
              <p className="text-[#5B6A61] text-sm">Hệ thống chưa ghi nhận trường hợp trùng thiết bị, điểm danh trái buổi từ xa hoặc cập nhật trễ hạn.</p>
            </div>
          ) : (
            <div className="bg-white rounded-xl border border-[#D7DCCB] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-[#EEF1E7] text-[#1B241F] border-b border-[#D7DCCB] font-bold">
                    <tr>
                      <th className="py-3 px-4">Lớp</th>
                      <th className="py-3 px-4">Học sinh</th>
                      <th className="py-3 px-4">Ngày điểm danh</th>
                      <th className="py-3 px-4">Loại cảnh báo / Thao tác</th>
                      <th className="py-3 px-4">Thời gian ghi nhận</th>
                      <th className="py-3 px-4 text-right">Phân loại</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#D7DCCB]/60">
                    {flaggedRecords.map((rec, idx) => (
                      <tr key={idx} className="hover:bg-[#FDF8F3] transition-colors group">
                        <td className="py-3 px-4 font-bold text-[#1B241F]">
                          {rec.lop}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-bold text-[#1B241F]">{rec.studentName}</div>
                          <div className="text-[11px] text-[#5B6A61] font-mono mt-0.5">{rec.studentId}</div>
                        </td>
                        <td className="py-3 px-4 font-medium text-[#1B241F]">
                          {fmtDateVN(rec.date)}
                        </td>
                        <td className="py-3 px-4">
                          {rec.type === 'device_duplicate' ? (
                            <div className="space-y-1">
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-red-100 text-red-800 border border-red-300">
                                🚩 Trùng thiết bị điểm danh hộ
                              </span>
                              <div className="text-[11px] text-red-700 italic">
                                {rec.flagReason}
                              </div>
                            </div>
                          ) : rec.type === 'cluster_outlier' ? (
                            <div className="space-y-1">
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-rose-100 text-rose-900 border border-rose-300">
                                📍 Lệch cụm GPS trái buổi
                              </span>
                              <div className="text-[11px] text-rose-800 italic">
                                {rec.flagReason}
                              </div>
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200/50">
                              {rec.action}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-[#1B241F]">
                            {fmtTime(rec.updatedAt)}
                          </div>
                          <div className="text-[11px] text-[#5B6A61] mt-0.5">
                            {fmtDateVN(new Date(rec.updatedAt).toISOString().split('T')[0])}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right">
                          {rec.type === 'device_duplicate' ? (
                            <div className="inline-flex items-center gap-1 text-red-700 font-extrabold bg-red-100 px-2.5 py-1 rounded-md text-xs border border-red-300">
                              <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
                              Cảnh báo gian lận
                            </div>
                          ) : rec.type === 'cluster_outlier' ? (
                            <div className="inline-flex items-center gap-1 text-rose-800 font-extrabold bg-rose-100 px-2.5 py-1 rounded-md text-xs border border-rose-300">
                              <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                              Nghi ĐD từ xa
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1 text-amber-800 font-bold bg-amber-100 px-2 py-1 rounded-md text-xs border border-amber-200">
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                              Trễ {rec.timeDiffHours} giờ
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
