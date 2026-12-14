import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  MapPin,
  RefreshCw,
  X,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Search,
  Crosshair,
  CheckSquare,
  Square,
} from 'lucide-react';
import {
  acquireConvergedGpsPosition,
  getClassConfig,
  getSchoolDefaultGps,
} from '../utils/storage';
import {
  syncBatchApplyClassGps,
  syncSaveSchoolDefaultGps,
} from '../utils/firestoreSync';

interface AdminGpsConfigModalProps {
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

const RADIUS_PRESETS = [50, 80, 100, 150, 200, 300];

export const AdminGpsConfigModal: React.FC<AdminGpsConfigModalProps> = ({
  isOpen,
  onClose,
  classList,
  onSaved,
}) => {
  const [latDraft, setLatDraft] = useState<string>('');
  const [lngDraft, setLngDraft] = useState<string>('');
  const [radiusDraft, setRadiusDraft] = useState<string>('100');
  const [saveAsDefault, setSaveAsDefault] = useState<boolean>(true);
  const [locStatusMsg, setLocStatusMsg] = useState<string>(
    'Bấm "Lấy vị trí hội tụ (đa mẫu)" để đo tọa độ GPS trung tâm trường/khu vực lớp học (tự động lọc nhiễu tường chắn).'
  );
  const [isGettingLoc, setIsGettingLoc] = useState<boolean>(false);
  const [measuringSingleClass, setMeasuringSingleClass] = useState<string | null>(null);

  const [selectedClasses, setSelectedClasses] = useState<Record<string, boolean>>({});
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [, setRefreshTick] = useState<number>(0);
  const wasOpenRef = useRef<boolean>(false);

  // Initialize state ONLY when modal transitions from closed -> open
  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }

    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      const defaultGps = getSchoolDefaultGps();
      if (defaultGps) {
        setLatDraft(defaultGps.lat.toFixed(6));
        setLngDraft(defaultGps.lng.toFixed(6));
        setRadiusDraft(String(defaultGps.radius));
        setLocStatusMsg(
          `Đang hiển thị tọa độ mặc định của trường: ${defaultGps.lat.toFixed(6)}, ${defaultGps.lng.toFixed(6)} (bán kính ${defaultGps.radius}m). Bạn có thể đo lại đa điểm hoặc áp dụng ngay.`
        );
      } else {
        // Fallback: check if any existing class already has GPS to prefill coordinates
        const sampleClassWithGps = classList
          .map((lop) => getClassConfig(lop))
          .find((c) => c && (c.lat !== 0 || c.lng !== 0));
        if (sampleClassWithGps) {
          setLatDraft(sampleClassWithGps.lat.toFixed(6));
          setLngDraft(sampleClassWithGps.lng.toFixed(6));
          setRadiusDraft(String(sampleClassWithGps.radius > 0 ? sampleClassWithGps.radius : 100));
          setLocStatusMsg(
            `Gợi ý từ lớp đã có GPS: ${sampleClassWithGps.lat.toFixed(6)}, ${sampleClassWithGps.lng.toFixed(6)}. Bấm "Lấy vị trí hội tụ (đa mẫu)" nếu muốn đo lại vị trí hiện tại.`
          );
        } else {
          setLatDraft('');
          setLngDraft('');
          setRadiusDraft('100');
          setLocStatusMsg(
            'Chưa có tọa độ GPS mặc định. Bấm "Lấy vị trí hội tụ (đa mẫu)" để đo tọa độ chính xác tại trường.'
          );
        }
      }

      const initialSelected: Record<string, boolean> = {};
      classList.forEach((lop) => {
        initialSelected[lop] = true;
      });
      setSelectedClasses(initialSelected);
      setSaveAsDefault(true);
      setSearchTerm('');
      setErrorMsg(null);
      setSuccessMsg(null);
      return;
    }

    // Add newly appeared classes if modal is already open
    setSelectedClasses((prev) => {
      let changed = false;
      const next = { ...prev };
      classList.forEach((lop) => {
        if (!(lop in next)) {
          next[lop] = true;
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

  const stats = useMemo(() => {
    let configured = 0;
    let missing = 0;
    let selected = 0;
    classList.forEach((lop) => {
      const cfg = getClassConfig(lop);
      if (cfg && (cfg.lat !== 0 || cfg.lng !== 0)) {
        configured += 1;
      } else {
        missing += 1;
      }
      if (selectedClasses[lop]) {
        selected += 1;
      }
    });
    return { configured, missing, selected };
  }, [classList, selectedClasses, successMsg]);

  if (!isOpen) return null;

  const parseCoords = (): { lat: number; lng: number; radius: number } | null => {
    const lat = Number(latDraft.trim().replace(',', '.'));
    const lng = Number(lngDraft.trim().replace(',', '.'));
    const radius = Number(radiusDraft.trim());
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
      return null;
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return null;
    }
    if (!Number.isFinite(radius) || radius < 10 || radius > 2000) {
      return null;
    }
    return { lat, lng, radius: Math.round(radius) };
  };

  const handleMeasureConvergedGps = async () => {
    if (!navigator.geolocation) {
      setErrorMsg('Trình duyệt không hỗ trợ định vị GPS.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setIsGettingLoc(true);
    setLocStatusMsg('Đang đo đa điểm GPS/Wi-Fi để khử nhiễu tường chắn & thời tiết...');
    try {
      const fix = await acquireConvergedGpsPosition({
        targetAccuracyMeters: 15,
        maxSamples: 5,
        maxWaitMs: 6500,
        onSample: (info) => {
          setLocStatusMsg(
            `Đang hội tụ mẫu GPS #${info.sampleIndex}/5 (sai số tốt nhất ±${info.bestAccuracy}m)...`
          );
        },
      });
      setLatDraft(fix.lat.toFixed(6));
      setLngDraft(fix.lng.toFixed(6));
      setLocStatusMsg(
        `Đã hội tụ ${fix.samplesCollected} mẫu đa điểm: ${fix.lat.toFixed(6)}, ${fix.lng.toFixed(
          6
        )} (độ chính xác ~±${fix.accuracy}m, đã khử nhiễu GPS bị che chắn).`
      );
    } catch (err: any) {
      setLocStatusMsg(`Không lấy được vị trí: ${err?.message || 'Lỗi định vị'}`);
      setErrorMsg(`Không lấy được vị trí GPS: ${err?.message || 'Vui lòng cấp quyền vị trí cho trình duyệt.'}`);
    } finally {
      setIsGettingLoc(false);
    }
  };

  const handleMeasureSingleClass = async (lop: string) => {
    if (!navigator.geolocation) {
      setErrorMsg('Trình duyệt không hỗ trợ định vị GPS.');
      return;
    }
    const radiusNum = Number(radiusDraft.trim());
    const cleanRadius =
      Number.isFinite(radiusNum) && radiusNum >= 10 && radiusNum <= 2000
        ? Math.round(radiusNum)
        : 80;

    setErrorMsg(null);
    setSuccessMsg(null);
    setMeasuringSingleClass(lop);
    setLocStatusMsg(`Đang đo đa điểm GPS riêng cho lớp ${lop}...`);
    try {
      const fix = await acquireConvergedGpsPosition({
        targetAccuracyMeters: 15,
        maxSamples: 5,
        maxWaitMs: 6500,
        onSample: (info) => {
          setLocStatusMsg(
            `Đang hội tụ mẫu GPS cho lớp ${lop}: #${info.sampleIndex}/5 (sai số ±${info.bestAccuracy}m)...`
          );
        },
      });
      const singleRes = await syncBatchApplyClassGps([
        { lop, lat: fix.lat, lng: fix.lng, radius: cleanRadius },
      ]);
      if (!singleRes.cloudSynced) {
        setErrorMsg(
          singleRes.quotaExceeded
            ? `Chưa lưu được GPS lớp ${lop} lên máy chủ vì cơ sở dữ liệu đã chạm giới hạn miễn phí trong ngày (sẽ tự đặt lại sau 15:00 giờ VN). Tọa độ hiện mới lưu tạm trên máy này — vui lòng bấm lưu lại sau khi hạn mức được mở lại.`
            : `Không thể lưu GPS lớp ${lop} lên máy chủ (mất mạng hoặc lỗi kết nối). Vui lòng kiểm tra mạng và bấm lưu lại để tránh mất cấu hình vào hôm sau.`
        );
        return;
      }
      const msg = `Đã đo đa điểm (${fix.samplesCollected} mẫu, ±${fix.accuracy}m) và lưu GPS riêng cho lớp ${lop}: ${fix.lat.toFixed(6)}, ${fix.lng.toFixed(6)} (bán kính ${cleanRadius}m).`;
      setLocStatusMsg(msg);
      setSuccessMsg(msg);
      setRefreshTick((t) => t + 1);
      onSaved(msg);
    } catch (err: any) {
      setErrorMsg(`Không đo được GPS cho lớp ${lop}: ${err?.message || 'Lỗi định vị'}`);
    } finally {
      setMeasuringSingleClass(null);
    }
  };

  const handleSelectAll = () => {
    const next: Record<string, boolean> = {};
    classList.forEach((lop) => {
      next[lop] = true;
    });
    setSelectedClasses(next);
  };

  const handleSelectNone = () => {
    const next: Record<string, boolean> = {};
    classList.forEach((lop) => {
      next[lop] = false;
    });
    setSelectedClasses(next);
  };

  const handleSelectMissingOnly = () => {
    const next: Record<string, boolean> = {};
    classList.forEach((lop) => {
      const cfg = getClassConfig(lop);
      next[lop] = !(cfg && (cfg.lat !== 0 || cfg.lng !== 0));
    });
    setSelectedClasses(next);
  };

  const handleToggleGrade = (grade: string) => {
    const gradeClasses = classList.filter((lop) => extractGradeFromClassName(lop) === grade);
    const allChecked = gradeClasses.every((lop) => selectedClasses[lop]);
    setSelectedClasses((prev) => {
      const next = { ...prev };
      gradeClasses.forEach((lop) => {
        next[lop] = !allChecked;
      });
      return next;
    });
  };

  const handleSaveAndApply = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const parsed = parseCoords();
    if (!parsed) {
      setErrorMsg(
        'Vui lòng bấm "Lấy vị trí hội tụ (đa mẫu)" hoặc nhập tọa độ Vĩ độ / Kinh độ hợp lệ và bán kính từ 10m đến 2000m.'
      );
      return;
    }

    const chosenLops = classList.filter((lop) => selectedClasses[lop]);
    if (classList.length > 0 && chosenLops.length === 0 && !saveAsDefault) {
      setErrorMsg('Vui lòng chọn ít nhất 1 lớp để áp dụng GPS hoặc bật lưu làm GPS mặc định toàn trường.');
      return;
    }

    setIsSaving(true);
    try {
      const defaultPayload = saveAsDefault
        ? { lat: parsed.lat, lng: parsed.lng, radius: parsed.radius }
        : null;

      if (chosenLops.length === 0) {
        let savedOk = true;
        if (defaultPayload) {
          savedOk = await syncSaveSchoolDefaultGps(defaultPayload);
        }
        if (!savedOk) {
          setErrorMsg(
            'Chưa lưu được GPS mặc định lên máy chủ (có thể hệ thống đã hết hạn mức miễn phí trong ngày hoặc mất kết nối mạng). Vui lòng lưu lại khi máy chủ sẵn sàng để không bị mất cấu hình vào hôm sau.'
          );
          return;
        }
        const msg = `Đã lưu tọa độ GPS mặc định toàn trường (${parsed.lat.toFixed(6)}, ${parsed.lng.toFixed(6)} • bán kính ${parsed.radius}m). Các lớp tạo mới sẽ tự động áp dụng tọa độ này.`;
        setSuccessMsg(msg);
        setRefreshTick((t) => t + 1);
        onSaved(msg);
      } else {
        const targets = chosenLops.map((lop) => ({
          lop,
          lat: parsed.lat,
          lng: parsed.lng,
          radius: parsed.radius,
        }));
        const res = await syncBatchApplyClassGps(targets, defaultPayload);
        if (!res.cloudSynced) {
          setErrorMsg(
            res.quotaExceeded
              ? 'Chưa lưu được cấu hình GPS lên máy chủ vì cơ sở dữ liệu đã chạm giới hạn miễn phí trong ngày (sẽ tự đặt lại sau 15:00 giờ VN). Hiện mới lưu tạm trên trình duyệt này và sẽ bị mất khi mở lại hôm sau — vui lòng bấm "Lưu & Áp dụng" lại sau khi hạn mức mở lại.'
              : 'Chưa lưu được cấu hình GPS lên máy chủ do lỗi kết nối mạng. Vui lòng kiểm tra Internet và bấm "Lưu & Áp dụng" lại.'
          );
          return;
        }
        const msg = `Đã áp dụng đồng bộ GPS lên máy chủ (${parsed.lat.toFixed(6)}, ${parsed.lng.toFixed(6)} • bán kính ${parsed.radius}m) cho ${res.updatedCount}/${classList.length} lớp${saveAsDefault ? ' và lưu làm GPS mặc định toàn trường' : ''}. Khung giờ điểm danh & lịch trái buổi của các lớp được giữ nguyên.`;
        setSuccessMsg(msg);
        setRefreshTick((t) => t + 1);
        onSaved(msg);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const currentRadiusNum = Number(radiusDraft.trim());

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
              <MapPin className="w-5 h-5 text-emerald-300" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-extrabold text-[#1B241F]">
                BGH Cấu Hình Vị Trí GPS &amp; Bán Kính Cho Tất Cả Các Lớp
              </h3>
              <p className="text-xs text-[#5B6A61]">
                Đo đa điểm hội tụ (khử nhiễu tường chắn &amp; thời tiết) và áp dụng đồng loạt cho toàn trường hoặc từng lớp riêng lẻ.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSaving || isGettingLoc || Boolean(measuringSingleClass)}
            onClick={onClose}
            className="p-1.5 text-[#5B6A61] hover:text-[#1B241F] hover:bg-[#EEF1EC] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
            title="Đóng"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Schedule Safety Banner */}
        <div className="bg-[#E1EEE8] border border-[#3E7C6B]/30 rounded-xl p-3 text-xs text-[#245346] flex items-start gap-2 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-[#3E7C6B] shrink-0 mt-0.5" />
          <span>
            Khi BGH áp dụng GPS, hệ thống <b>chỉ cập nhật Tọa độ GPS &amp; Bán kính cho phép</b> (áp dụng khi Học sinh tự điểm danh). Toàn bộ <b>Ca sáng/Chiều, Giờ điểm danh, Thời gian đi muộn và Lịch trái buổi</b> của từng lớp đều được <b>giữ nguyên tuyệt đối</b>.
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

        {/* Section 1: Multi-point Converged GPS & Radius */}
        <div className="bg-white border-[1.5px] border-[#D7DCCB] rounded-2xl p-4 space-y-4 shadow-2xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 bg-[#F7F6F0] border border-[#D7DCCB] rounded-xl">
            <div className="space-y-0.5">
              <span className="block text-xs font-extrabold text-[#1B241F] uppercase tracking-wider">
                Vị trí GPS trung tâm (Đo đa điểm chống nhiễu)
              </span>
              <div className="text-xs sm:text-sm font-medium text-[#245346] leading-relaxed">
                {locStatusMsg}
              </div>
            </div>
            <button
              type="button"
              onClick={handleMeasureConvergedGps}
              disabled={isGettingLoc || isSaving || Boolean(measuringSingleClass)}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-[#1F3B32] hover:bg-[#274A3E] text-[#F4F0E4] rounded-xl text-xs sm:text-sm font-bold transition-colors cursor-pointer shrink-0 shadow-xs disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 text-emerald-300 ${isGettingLoc ? 'animate-spin' : ''}`} />
              <span>{isGettingLoc ? 'Đang đo đa điểm...' : 'Lấy vị trí hội tụ (đa mẫu)'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor="bghGpsLatInput"
                className="block text-xs font-bold text-[#1B241F] mb-1"
              >
                Vĩ độ (Latitude)
              </label>
              <input
                id="bghGpsLatInput"
                type="text"
                inputMode="decimal"
                placeholder="Vd: 21.028511"
                value={latDraft}
                onChange={(e) => {
                  setLatDraft(e.target.value);
                  setErrorMsg(null);
                  setSuccessMsg(null);
                }}
                className="w-full bg-[#FAF8F2] border-[1.5px] border-[#D7DCCB] rounded-lg px-3 py-2 text-xs sm:text-sm font-mono font-bold text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
              />
            </div>

            <div>
              <label
                htmlFor="bghGpsLngInput"
                className="block text-xs font-bold text-[#1B241F] mb-1"
              >
                Kinh độ (Longitude)
              </label>
              <input
                id="bghGpsLngInput"
                type="text"
                inputMode="decimal"
                placeholder="Vd: 105.854444"
                value={lngDraft}
                onChange={(e) => {
                  setLngDraft(e.target.value);
                  setErrorMsg(null);
                  setSuccessMsg(null);
                }}
                className="w-full bg-[#FAF8F2] border-[1.5px] border-[#D7DCCB] rounded-lg px-3 py-2 text-xs sm:text-sm font-mono font-bold text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
              />
            </div>

            <div>
              <label
                htmlFor="bghGpsRadiusInput"
                className="block text-xs font-bold text-[#1B241F] mb-1"
              >
                Bán kính cho phép (mét)
              </label>
              <div className="relative">
                <input
                  id="bghGpsRadiusInput"
                  type="number"
                  min={10}
                  max={2000}
                  step={5}
                  value={radiusDraft}
                  onChange={(e) => {
                    setRadiusDraft(e.target.value);
                    setErrorMsg(null);
                    setSuccessMsg(null);
                  }}
                  className="w-full bg-[#FAF8F2] border-[1.5px] border-[#D7DCCB] rounded-lg pl-3 pr-11 py-2 text-xs sm:text-sm font-bold text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#5B6A61] pointer-events-none">
                  mét
                </span>
              </div>
              <div className="flex flex-wrap gap-1 mt-1.5">
                {RADIUS_PRESETS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRadiusDraft(String(r))}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
                      currentRadiusNum === r
                        ? 'bg-[#1F3B32] text-[#F4F0E4] border-[#1F3B32]'
                        : 'bg-[#FAF8F2] text-[#5B6A61] border-[#D7DCCB] hover:bg-[#E1EEE8]'
                    }`}
                  >
                    {r}m
                  </button>
                ))}
              </div>
            </div>
          </div>

          <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-[#FAF8F2] border border-[#D7DCCB] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={saveAsDefault}
              onChange={(e) => setSaveAsDefault(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#1F3B32] cursor-pointer"
            />
            <span className="text-xs text-[#1B241F] leading-relaxed">
              <b>Lưu làm tọa độ GPS mặc định của trường</b> — các lớp mới tạo sau này sẽ tự động được gán tọa độ &amp; bán kính này (GVCN vẫn có thể đo lại riêng tại phòng học nếu cần).
            </span>
          </label>
        </div>

        {/* Section 2: Target Classes Selection & Per-Class Quick Measure */}
        <div className="bg-white border border-[#D7DCCB] rounded-2xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h4 className="text-xs sm:text-sm font-extrabold text-[#1B241F]">
                Chọn Các Lớp Áp Dụng GPS ({classList.length} lớp)
              </h4>
              <p className="text-[11px] text-[#5B6A61]">
                Đã có GPS: <b className="text-[#245346]">{stats.configured}</b> • Chưa có GPS:{' '}
                <b className="text-amber-700">{stats.missing}</b> • Đang chọn áp dụng:{' '}
                <b className="text-[#1F3B32]">{stats.selected} lớp</b>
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

          {classList.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1.5 pb-1.5 border-t border-b border-[#EFEAD8]">
              <button
                type="button"
                onClick={handleSelectAll}
                className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#1F3B32] text-[#F4F0E4] hover:bg-[#274A3E] cursor-pointer transition-colors"
              >
                Chọn tất cả ({classList.length})
              </button>
              <button
                type="button"
                onClick={handleSelectMissingOnly}
                className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#FEF7EC] text-[#8C5E14] border border-[#C98A3B]/40 hover:bg-[#FCEBD0] cursor-pointer transition-colors"
              >
                Chỉ lớp chưa có GPS ({stats.missing})
              </button>
              <button
                type="button"
                onClick={handleSelectNone}
                className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#EEF1EC] text-[#5B6A61] hover:bg-[#DCE1D8] cursor-pointer transition-colors"
              >
                Bỏ chọn
              </button>

              {detectedGrades.length > 0 && (
                <>
                  <span className="text-[11px] text-[#5B6A61] ml-1 font-semibold">Theo khối:</span>
                  {detectedGrades.map((grade) => {
                    const gradeClasses = classList.filter(
                      (lop) => extractGradeFromClassName(lop) === grade
                    );
                    const allChecked =
                      gradeClasses.length > 0 &&
                      gradeClasses.every((lop) => selectedClasses[lop]);
                    return (
                      <button
                        key={grade}
                        type="button"
                        onClick={() => handleToggleGrade(grade)}
                        className={`px-2 py-1 rounded-lg text-[11px] font-bold border cursor-pointer transition-colors ${
                          allChecked
                            ? 'bg-[#3E7C6B] text-white border-[#3E7C6B]'
                            : 'bg-[#F7F6F0] text-[#1B241F] border-[#D7DCCB] hover:bg-[#E1EEE8]'
                        }`}
                      >
                        Khối {grade}
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          )}

          {classList.length === 0 ? (
            <div className="py-6 text-center text-xs text-[#5B6A61] bg-[#FAF8F2] rounded-xl border border-[#D7DCCB]">
              Trường chưa có lớp học nào. Bạn vẫn có thể lưu tọa độ GPS mặc định ngay bây giờ — các lớp tạo sau sẽ tự động áp dụng theo cấu hình này.
            </div>
          ) : filteredClasses.length === 0 ? (
            <div className="py-5 text-center text-xs text-[#5B6A61]">
              Không tìm thấy lớp nào khớp với &quot;{searchTerm}&quot;.
            </div>
          ) : (
            <div className="max-h-64 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pr-1">
              {filteredClasses.map((lop) => {
                const cfg = getClassConfig(lop);
                const hasGps = Boolean(cfg && (cfg.lat !== 0 || cfg.lng !== 0));
                const isChecked = Boolean(selectedClasses[lop]);
                const isMeasuringThis = measuringSingleClass === lop;

                return (
                  <div
                    key={lop}
                    className={`p-2.5 rounded-xl border transition-colors flex items-start justify-between gap-2 ${
                      isChecked
                        ? 'border-[#3E7C6B] bg-[#E1EEE8]/45'
                        : 'border-[#D7DCCB] bg-[#FAF8F2]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedClasses((prev) => ({ ...prev, [lop]: !prev[lop] }))
                      }
                      className="flex items-start gap-2 min-w-0 text-left flex-1 cursor-pointer"
                    >
                      {isChecked ? (
                        <CheckSquare className="w-4 h-4 text-[#1F3B32] shrink-0 mt-0.5" />
                      ) : (
                        <Square className="w-4 h-4 text-[#8C968E] shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-[#1B241F] truncate">
                          Lớp {lop}
                        </div>
                        {hasGps && cfg ? (
                          <div className="text-[10px] text-[#245346] font-mono mt-0.5 truncate">
                            ✓ {cfg.lat.toFixed(5)}, {cfg.lng.toFixed(5)} • {cfg.radius}m
                          </div>
                        ) : (
                          <div className="text-[10px] text-amber-700 font-semibold mt-0.5">
                            ⚠️ Chưa cấu hình GPS
                          </div>
                        )}
                      </div>
                    </button>

                    <button
                      type="button"
                      disabled={isGettingLoc || isSaving || Boolean(measuringSingleClass)}
                      onClick={() => handleMeasureSingleClass(lop)}
                      title={`Đo đa điểm GPS hiện tại và lưu riêng cho lớp ${lop}`}
                      className="px-2 py-1 rounded-lg bg-white hover:bg-[#E1EEE8] text-[#1F3B32] border border-[#D7DCCB] text-[10px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors disabled:opacity-50"
                    >
                      <Crosshair className={`w-3 h-3 ${isMeasuringThis ? 'animate-spin' : ''}`} />
                      <span>{isMeasuringThis ? 'Đang đo...' : 'Đo riêng'}</span>
                    </button>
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
            disabled={isSaving || isGettingLoc || Boolean(measuringSingleClass)}
            onClick={onClose}
            className="px-4 py-2.5 bg-[#EEF1EC] hover:bg-[#DCE1D8] text-[#1B241F] rounded-xl text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
          >
            Đóng
          </button>
          <button
            type="submit"
            disabled={isSaving || isGettingLoc || Boolean(measuringSingleClass)}
            className="px-5 py-2.5 bg-[#1F3B32] hover:bg-[#274A3E] text-[#F4F0E4] rounded-xl text-xs sm:text-sm font-extrabold transition-colors cursor-pointer shadow-xs disabled:opacity-50"
          >
            {isSaving
              ? 'Đang lưu & đồng bộ GPS toàn trường...'
              : stats.selected > 0
              ? `Lưu & Áp dụng GPS cho ${stats.selected} lớp đã chọn`
              : 'Lưu tọa độ GPS mặc định toàn trường'}
          </button>
        </div>
      </form>
    </div>
  );
};
