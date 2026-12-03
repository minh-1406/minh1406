import React, { useState, useEffect } from 'react';
import {
  Building2,
  Link2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import {
  getSchoolId,
  getSchoolName,
  extractSchoolSlugFromInput,
  setActiveSchoolId,
  buildSchoolUrl,
} from '../utils/storage';
import {
  probeSchoolInFirestore,
  syncSchoolSecuritySettings,
  syncClassIndexList,
} from '../utils/firestoreSync';

interface SchoolQuickConnectProps {
  onSchoolConnected?: (resolvedSlug: string) => void;
  highlightWhenDefault?: boolean;
}

export const SchoolQuickConnect: React.FC<SchoolQuickConnectProps> = ({
  onSchoolConnected,
  highlightWhenDefault = true,
}) => {
  const [schoolId, setSchoolId] = useState<string>(() => getSchoolId());
  const [schoolName, setSchoolName] = useState<string>(() => getSchoolName());
  const [isOpen, setIsOpen] = useState<boolean>(
    () => highlightWhenDefault && getSchoolId() === 'default'
  );
  const [inputVal, setInputVal] = useState<string>('');
  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    msg: string;
  } | null>(null);

  useEffect(() => {
    const syncInfo = () => {
      const nextId = getSchoolId();
      const nextName = getSchoolName();
      setSchoolId(nextId);
      setSchoolName(nextName);
      if (nextId !== 'default') {
        setIsOpen(false);
      }
    };
    window.addEventListener('app_storage_updated', syncInfo);
    return () => {
      window.removeEventListener('app_storage_updated', syncInfo);
    };
  }, []);

  const isDefaultSpace = schoolId === 'default';

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const candidateSlug = extractSchoolSlugFromInput(inputVal);
    if (!candidateSlug || candidateSlug === 'default') {
      setFeedback({
        type: 'error',
        msg: 'Vui lòng dán Link riêng của trường hoặc nhập đúng tên/mã trường (vd: THPT Nguyễn Du).',
      });
      return;
    }

    setIsChecking(true);
    try {
      const probe = await probeSchoolInFirestore(candidateSlug);
      if (!probe.found) {
        setFeedback({
          type: 'error',
          msg: `Không tìm thấy dữ liệu trường "${inputVal.trim()}". Hãy dán nguyên đường Link trường do Ban Giám Hiệu gửi để kết nối chính xác.`,
        });
        return;
      }

      setActiveSchoolId(probe.resolvedSlug);
      await Promise.all([syncSchoolSecuritySettings(), syncClassIndexList()]);

      setSchoolId(probe.resolvedSlug);
      setSchoolName(getSchoolName());
      setInputVal('');
      setIsOpen(false);
      setFeedback({
        type: 'success',
        msg: `Đã kết nối "${probe.displayName}"${
          probe.classCount > 0 ? ` (${probe.classCount} lớp)` : ''
        } và lưu cố định cho biểu tượng màn hình chính!`,
      });
      if (onSchoolConnected) {
        onSchoolConnected(probe.resolvedSlug);
      }

      // Navigate cleanly to the school's SSR URL so iOS/Android receive the school's own manifest & icon
      try {
        const currentUrl = new URL(window.location.href);
        const targetUrl = buildSchoolUrl(probe.resolvedSlug, {
          role: currentUrl.searchParams.get('role') || undefined,
          lop: currentUrl.searchParams.get('lop') || undefined,
        });
        if (window.location.href !== targetUrl) {
          window.location.replace(targetUrl);
        }
      } catch {
        // Ignore navigation errors
      }
    } catch {
      setFeedback({
        type: 'error',
        msg: 'Không thể kết nối máy chủ để kiểm tra trường. Vui lòng kiểm tra mạng và thử lại.',
      });
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <div
      className={`mb-5 rounded-xl border p-3 text-xs ${
        isDefaultSpace && highlightWhenDefault
          ? 'bg-[#FDF4E3] border-[#D99B38]/50 text-[#7A521E]'
          : 'bg-[#EEF1E7] border-[#D7DCCB] text-[#1B241F]'
      }`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <Building2
            className={`w-4 h-4 shrink-0 ${
              isDefaultSpace && highlightWhenDefault
                ? 'text-[#B57214]'
                : 'text-[#3E7C6B]'
            }`}
          />
          <div className="min-w-0">
            <span className="text-[11px] font-semibold opacity-80">
              Đơn vị đang kết nối:{' '}
            </span>
            <span className="font-extrabold">
              {isDefaultSpace ? 'Chưa gắn mã trường (Mặc định)' : schoolName}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setIsOpen((prev) => !prev);
            setFeedback(null);
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#D7DCCB] hover:bg-[#FAF9F5] text-[#1F3B32] font-bold text-[11px] cursor-pointer shrink-0 transition-colors"
        >
          <RefreshCw className="w-3 h-3 text-[#3E7C6B]" />
          <span>{isDefaultSpace ? 'Chọn / Dán link trường' : 'Đổi trường'}</span>
        </button>
      </div>

      {isDefaultSpace && highlightWhenDefault && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-[#7A521E]">
          Nếu bạn mở từ <b>Màn hình chính điện thoại</b> mà chưa thấy tên lớp hoặc báo sai mã PIN, hãy dán <b>Link riêng của trường</b> (hoặc gõ tên trường) vào ô bên dưới 1 lần duy nhất để lưu cố định.
        </p>
      )}

      {feedback && (
        <div
          className={`mt-2 p-2.5 rounded-lg text-[11px] font-semibold flex items-start gap-1.5 ${
            feedback.type === 'success'
              ? 'bg-[#E1EEE8] text-[#245346] border border-[#3E7C6B]/30'
              : 'bg-[#F5DED5] text-[#7A3115] border border-[#B3492F]/30'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#3E7C6B]" />
          ) : (
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          )}
          <span>{feedback.msg}</span>
        </div>
      )}

      {isOpen && (
        <form onSubmit={handleConnect} className="mt-2.5 space-y-2">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Link2 className="w-3.5 h-3.5 text-[#5B6A61] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={inputVal}
                onChange={(e) => setInputVal(e.target.value)}
                placeholder="Dán link trường (?school=...) hoặc tên trường..."
                className="w-full bg-white border-[1.5px] border-[#D7DCCB] rounded-lg pl-8 pr-3 py-2 text-xs text-[#1B241F] focus:outline-none focus:ring-2 focus:ring-[#3E7C6B]"
                disabled={isChecking}
              />
            </div>
            <button
              type="submit"
              disabled={isChecking}
              className="px-3.5 py-2 bg-[#1F3B32] hover:bg-[#274A3E] disabled:opacity-60 text-[#F4F0E4] font-bold text-xs rounded-lg inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
            >
              {isChecking ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : null}
              <span>Kết nối</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
