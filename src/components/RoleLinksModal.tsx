import React, { useState, useEffect, useMemo } from 'react';
import QRCode from 'qrcode';
import * as XLSX from 'xlsx';
import {
  QrCode,
  Copy,
  Check,
  X,
  Download,
  ExternalLink,
  UserCheck,
  GraduationCap,
  ShieldCheck,
  Award,
  School,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
} from 'lucide-react';
import { UserRole } from '../types';
import {
  getSchoolId,
  getSchoolName,
  getDisplaySchoolLogo,
  getLopList,
  lopSlug,
  buildSchoolUrl,
  format24hDateTime,
} from '../utils/storage';
import systemLogoImg from '../assets/images/app-logo.jpg';

interface RoleLinksModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentRole: UserRole;
  selectedLop?: string;
  lockedLop?: string;
}

interface RoleConfigItem {
  role: UserRole;
  title: string;
  subtitle: string;
  badgeColor: string;
  icon: React.ReactNode;
}

type BulkFilterType = 'both' | 'student' | 'teacher';

interface ClassQrEntry {
  lop: string;
  studentUrl: string;
  studentQrDataUrl: string;
  teacherUrl: string;
  teacherQrDataUrl: string;
}

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function renderQrWithOptionalLogo(
  url: string,
  schoolLogoSrc: string,
  width = 320
): Promise<string> {
  const baseQr = await QRCode.toDataURL(url, {
    width,
    margin: 2,
    errorCorrectionLevel: schoolLogoSrc ? 'H' : 'M',
    color: { dark: '#000000', light: '#FFFFFF' },
  });
  if (!schoolLogoSrc || typeof document === 'undefined') {
    return baseQr;
  }

  try {
    const loadImg = (src: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
      });

    const [qrImg, logoImg] = await Promise.all([loadImg(baseQr), loadImg(schoolLogoSrc)]);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = width;
    const ctx = canvas.getContext('2d');
    if (!ctx) return baseQr;

    ctx.drawImage(qrImg, 0, 0, width, width);

    // Draw clean borderless soft white backdrop following the logo's natural proportions
    const natW = logoImg.naturalWidth || logoImg.width || 100;
    const natH = logoImg.naturalHeight || logoImg.height || 100;
    const maxCenterSize = Math.round(width * 0.21);
    const scale = Math.min(maxCenterSize / natW, maxCenterSize / natH);
    const drawW = Math.round(natW * scale);
    const drawH = Math.round(natH * scale);
    const drawX = Math.round((width - drawW) / 2);
    const drawY = Math.round((width - drawH) / 2);
    const pad = Math.max(4, Math.round(maxCenterSize * 0.1));

    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.ellipse(
      width / 2,
      width / 2,
      drawW / 2 + pad,
      drawH / 2 + pad,
      0,
      0,
      Math.PI * 2
    );
    ctx.fill();

    ctx.drawImage(logoImg, drawX, drawY, drawW, drawH);

    return canvas.toDataURL('image/png');
  } catch {
    return baseQr;
  }
}

export const RoleLinksModal: React.FC<RoleLinksModalProps> = ({
  isOpen,
  onClose,
  currentRole,
  selectedLop,
  lockedLop,
}) => {
  const [activeTab, setActiveTab] = useState<'single' | 'bulk'>('single');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [filterClass, setFilterClass] = useState<string>(lockedLop || selectedLop || '');
  const [bulkScope, setBulkScope] = useState<BulkFilterType>('both');

  // Generated base64 QR images for single view
  const [singleQrs, setSingleQrs] = useState<Record<string, string>>({});
  // Generated base64 QR images for all classes
  const [bulkEntries, setBulkEntries] = useState<ClassQrEntry[]>([]);
  const [isGeneratingBulk, setIsGeneratingBulk] = useState<boolean>(false);
  const [isExportingPng, setIsExportingPng] = useState<boolean>(false);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  const [brandingTick, setBrandingTick] = useState<number>(0);

  useEffect(() => {
    if (!isOpen) return;
    const onUpdate = () => setBrandingTick((t) => t + 1);
    window.addEventListener('app_storage_updated', onUpdate);
    window.addEventListener('storage', onUpdate);
    return () => {
      window.removeEventListener('app_storage_updated', onUpdate);
      window.removeEventListener('storage', onUpdate);
    };
  }, [isOpen]);

  const schoolId = useMemo(() => getSchoolId(), [brandingTick, isOpen]);
  const schoolName = useMemo(() => getSchoolName(), [brandingTick, isOpen]);
  const displaySchoolLogo = useMemo(() => getDisplaySchoolLogo(), [brandingTick, isOpen]);
  const hasCustomSchoolLogo = Boolean(displaySchoolLogo);
  const classes = useMemo(() => getLopList(), [brandingTick, isOpen]);

  const buildRoleUrl = (targetRole: UserRole, lop?: string) => {
    const cleanLop = (lop || '').trim();
    return buildSchoolUrl(schoolId, {
      role: targetRole,
      lop: cleanLop && (targetRole === 'student' || targetRole === 'teacher') ? cleanLop : undefined,
    });
  };

  const roleConfigs: RoleConfigItem[] = useMemo(
    () => [
      {
        role: 'student',
        title: 'Cổng Học Sinh',
        subtitle: 'Chỉ hiện giao diện Điểm danh GPS & Gửi đơn xin phép (Ẩn các mục quản lý)',
        badgeColor: 'bg-emerald-100 text-emerald-900 border-emerald-300',
        icon: <UserCheck className="w-5 h-5 text-emerald-700" />,
      },
      {
        role: 'teacher',
        title: 'Cổng Giáo Viên Chủ Nhiệm',
        subtitle: 'Vào thẳng trang đăng nhập & quản lý lớp của GVCN',
        badgeColor: 'bg-blue-100 text-blue-900 border-blue-300',
        icon: <GraduationCap className="w-5 h-5 text-blue-700" />,
      },
      {
        role: 'union',
        title: 'Cổng Đoàn Trường',
        subtitle: 'Vào thẳng trang theo dõi nền nếp & chuyên cần của Đoàn trường',
        badgeColor: 'bg-amber-100 text-amber-900 border-amber-300',
        icon: <Award className="w-5 h-5 text-amber-700" />,
      },
      {
        role: 'admin',
        title: 'Cổng Quản Trị (BGH)',
        subtitle: 'Vào thẳng trang Quản trị hệ thống & Thống kê toàn trường',
        badgeColor: 'bg-purple-100 text-purple-900 border-purple-300',
        icon: <ShieldCheck className="w-5 h-5 text-purple-700" />,
      },
    ],
    []
  );

  const visibleRoles = useMemo(
    () =>
      currentRole === 'teacher'
        ? roleConfigs.filter((r) => r.role === 'student' || r.role === 'teacher')
        : roleConfigs,
    [currentRole, roleConfigs]
  );

  useEffect(() => {
    if (lockedLop) {
      setFilterClass(lockedLop);
      setActiveTab('single');
    } else if (selectedLop) {
      setFilterClass(selectedLop);
    }
  }, [selectedLop, lockedLop]);

  // Generate QR codes for single view whenever modal opens or filterClass changes
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const genSingleQrs = async () => {
      const next: Record<string, string> = {};
      for (const item of visibleRoles) {
        const url = buildRoleUrl(item.role, filterClass);
        try {
          next[item.role] = await renderQrWithOptionalLogo(url, displaySchoolLogo, 320);
        } catch (err) {
          console.error('QR generation failed for', item.role, err);
        }
      }
      if (!cancelled) {
        setSingleQrs(next);
      }
    };

    genSingleQrs();
    return () => {
      cancelled = true;
    };
  }, [isOpen, filterClass, schoolId, displaySchoolLogo, visibleRoles]);

  // Generate QR codes for all classes when Bulk tab is opened
  useEffect(() => {
    if (!isOpen || activeTab !== 'bulk') return;
    let cancelled = false;

    const genBulkQrs = async () => {
      setIsGeneratingBulk(true);
      const entries: ClassQrEntry[] = [];
      for (const lop of classes) {
        const studentUrl = buildRoleUrl('student', lop);
        const teacherUrl = buildRoleUrl('teacher', lop);
        try {
          const [studentQrDataUrl, teacherQrDataUrl] = await Promise.all([
            renderQrWithOptionalLogo(studentUrl, displaySchoolLogo, 300),
            renderQrWithOptionalLogo(teacherUrl, displaySchoolLogo, 300),
          ]);
          entries.push({
            lop,
            studentUrl,
            studentQrDataUrl,
            teacherUrl,
            teacherQrDataUrl,
          });
        } catch (err) {
          console.error('Bulk QR generation error for class', lop, err);
        }
      }
      if (!cancelled) {
        setBulkEntries(entries);
        setIsGeneratingBulk(false);
      }
    };

    genBulkQrs();
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeTab, schoolId, displaySchoolLogo, classes.join('|')]);

  if (!isOpen) return null;

  const showFeedback = (msg: string) => {
    setExportFeedback(msg);
    setTimeout(() => setExportFeedback(null), 3500);
  };

  const handleCopy = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  // Copy all class links formatted cleanly for Zalo
  const handleCopyAllLinksText = () => {
    if (bulkEntries.length === 0) return;
    const schoolLabel = schoolName !== 'DEFAULT' ? ` (${schoolName})` : '';
    const lines: string[] = [`DANH SÁCH LINK ĐIỂM DANH THEO TỪNG LỚP${schoolLabel}`, ''];
    bulkEntries.forEach((entry, idx) => {
      lines.push(`${idx + 1}. Lớp ${entry.lop}:`);
      if (bulkScope === 'both' || bulkScope === 'student') {
        lines.push(`   - Cổng Học sinh: ${entry.studentUrl}`);
      }
      if (bulkScope === 'both' || bulkScope === 'teacher') {
        lines.push(`   - Cổng GVCN: ${entry.teacherUrl}`);
      }
    });
    if (currentRole !== 'teacher') {
      lines.push('');
      lines.push('CỔNG QUẢN LÝ TOÀN TRƯỜNG:');
      lines.push(`   - Cổng Đoàn trường: ${buildRoleUrl('union')}`);
      lines.push(`   - Cổng Quản trị (BGH): ${buildRoleUrl('admin')}`);
    }
    handleCopy('all-links', lines.join('\n'));
    showFeedback('Đã sao chép toàn bộ link các lớp vào bộ nhớ tạm!');
  };

  // Download Excel (.xlsx) containing all classes' links
  const handleDownloadExcel = () => {
    if (classes.length === 0) {
      showFeedback('Chưa có lớp học nào trong hệ thống để xuất Excel.');
      return;
    }

    const wb = XLSX.utils.book_new();
    const rows = classes.map((lop, idx) => {
      const row: Record<string, string | number> = {
        STT: idx + 1,
        'Tên Lớp': lop,
      };
      if (bulkScope === 'both' || bulkScope === 'student') {
        row['Link Cổng Học Sinh'] = buildRoleUrl('student', lop);
      }
      if (bulkScope === 'both' || bulkScope === 'teacher') {
        row['Link Cổng GVCN'] = buildRoleUrl('teacher', lop);
      }
      return row;
    });

    const wsClasses = XLSX.utils.json_to_sheet(rows);
    wsClasses['!cols'] = [
      { wch: 6 },
      { wch: 16 },
      { wch: 68 },
      ...(bulkScope === 'both' ? [{ wch: 68 }] : []),
    ];
    XLSX.utils.book_append_sheet(wb, wsClasses, 'Link_Theo_Lop');

    if (currentRole !== 'teacher') {
      const schoolRows = [
        {
          'Bộ phận': 'Cổng Học Sinh (Chung - tự chọn lớp)',
          'Link truy cập': buildRoleUrl('student'),
        },
        {
          'Bộ phận': 'Cổng Giáo Viên Chủ Nhiệm (Chung)',
          'Link truy cập': buildRoleUrl('teacher'),
        },
        {
          'Bộ phận': 'Cổng Đoàn Trường',
          'Link truy cập': buildRoleUrl('union'),
        },
        {
          'Bộ phận': 'Cổng Quản Trị (BGH)',
          'Link truy cập': buildRoleUrl('admin'),
        },
      ];
      const wsSchool = XLSX.utils.json_to_sheet(schoolRows);
      wsSchool['!cols'] = [{ wch: 36 }, { wch: 70 }];
      XLSX.utils.book_append_sheet(wb, wsSchool, 'Cong_Toan_Truong');
    }

    const filePrefix = schoolId !== 'default' ? `${schoolId}_` : '';
    XLSX.writeFile(wb, `TongHop_Link_DiemDanh_${filePrefix}TheoLop.xlsx`);
    showFeedback('Đã tải xuống file Excel tổng hợp Link theo từng lớp!');
  };

  // Download self-contained HTML summary sheet (with embedded base64 QR images + Print/PDF support)
  const handleDownloadPrintableHtml = async () => {
    if (bulkEntries.length === 0) return;

    const schoolLabel = schoolName !== 'DEFAULT' ? schoolName : 'HỆ THỐNG ĐIỂM DANH GPS';
    const includeUnionAdmin = currentRole !== 'teacher';
    const unionQr = includeUnionAdmin
      ? await renderQrWithOptionalLogo(buildRoleUrl('union'), displaySchoolLogo, 260)
      : '';
    const adminQr = includeUnionAdmin
      ? await renderQrWithOptionalLogo(buildRoleUrl('admin'), displaySchoolLogo, 260)
      : '';

    const classCardsHtml = bulkEntries
      .map((entry, idx) => {
        const showStudent = bulkScope === 'both' || bulkScope === 'student';
        const showTeacher = bulkScope === 'both' || bulkScope === 'teacher';

        return `
        <div class="class-card">
          <div class="class-header">
            <span class="class-badge">LỚP ${escapeHtml(entry.lop)}</span>
            <span class="class-index">#${idx + 1}</span>
          </div>
          <div class="qr-grid ${showStudent && showTeacher ? 'two-cols' : 'one-col'}">
            ${
              showStudent
                ? `
            <div class="qr-box student-box">
              <div class="role-title">🎓 CỔNG HỌC SINH</div>
              <img src="${entry.studentQrDataUrl}" alt="QR Học sinh Lớp ${escapeHtml(entry.lop)}" />
              <div class="url-text"><a href="${escapeHtml(entry.studentUrl)}" target="_blank">${escapeHtml(entry.studentUrl)}</a></div>
            </div>`
                : ''
            }
            ${
              showTeacher
                ? `
            <div class="qr-box teacher-box">
              <div class="role-title">👩‍🏫 CỔNG GVCN</div>
              <img src="${entry.teacherQrDataUrl}" alt="QR GVCN Lớp ${escapeHtml(entry.lop)}" />
              <div class="url-text"><a href="${escapeHtml(entry.teacherUrl)}" target="_blank">${escapeHtml(entry.teacherUrl)}</a></div>
            </div>`
                : ''
            }
          </div>
        </div>`;
      })
      .join('\n');

    const schoolWideHtml = includeUnionAdmin
      ? `
      <div class="section-title">CỔNG QUẢN LÝ CHUNG TOÀN TRƯỜNG</div>
      <div class="class-grid">
        <div class="class-card">
          <div class="class-header"><span class="class-badge union-badge">ĐOÀN TRƯỜNG</span></div>
          <div class="qr-box">
            <img src="${unionQr}" alt="QR Đoàn trường" />
            <div class="url-text"><a href="${escapeHtml(buildRoleUrl('union'))}" target="_blank">${escapeHtml(buildRoleUrl('union'))}</a></div>
          </div>
        </div>
        <div class="class-card">
          <div class="class-header"><span class="class-badge admin-badge">QUẢN TRỊ (BGH)</span></div>
          <div class="qr-box">
            <img src="${adminQr}" alt="QR Quản trị" />
            <div class="url-text"><a href="${escapeHtml(buildRoleUrl('admin'))}" target="_blank">${escapeHtml(buildRoleUrl('admin'))}</a></div>
          </div>
        </div>
      </div>`
      : '';

    const html = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Tổng Hợp Mã QR & Link Theo Lớp — ${escapeHtml(schoolLabel)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      background: #EEF1E7;
      color: #1B241F;
      margin: 0;
      padding: 24px;
    }
    .toolbar {
      max-width: 1080px;
      margin: 0 auto 20px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
      background: #1F3B32;
      color: #F4F0E4;
      padding: 14px 20px;
      border-radius: 12px;
    }
    .toolbar h1 { margin: 0; font-size: 18px; }
    .toolbar p { margin: 4px 0 0; font-size: 12px; opacity: 0.85; }
    .btn-print {
      background: #3E7C6B;
      color: #fff;
      border: none;
      padding: 10px 18px;
      border-radius: 8px;
      font-weight: 700;
      font-size: 13px;
      cursor: pointer;
    }
    .btn-print:hover { background: #2e6052; }
    .container { max-width: 1080px; margin: 0 auto; }
    .section-title {
      font-size: 14px;
      font-weight: 800;
      color: #1F3B32;
      margin: 22px 0 12px;
      letter-spacing: 0.04em;
      border-left: 4px solid #1F3B32;
      padding-left: 10px;
    }
    .class-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
      gap: 16px;
    }
    .class-card {
      background: #fff;
      border: 1.5px solid #D7DCCB;
      border-radius: 14px;
      padding: 14px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .class-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 1px solid #EEF1E7;
      padding-bottom: 8px;
      margin-bottom: 10px;
    }
    .class-badge {
      background: #1F3B32;
      color: #F4F0E4;
      padding: 4px 12px;
      border-radius: 999px;
      font-weight: 800;
      font-size: 13px;
    }
    .union-badge { background: #B45309; }
    .admin-badge { background: #6D28D9; }
    .class-index { font-size: 12px; font-weight: 700; color: #5B6A61; }
    .qr-grid.two-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .qr-grid.one-col { display: grid; grid-template-columns: 1fr; }
    .qr-box {
      background: #FAF9F5;
      border: 1px solid #E5E7EB;
      border-radius: 10px;
      padding: 10px;
      text-align: center;
    }
    .role-title { font-size: 11px; font-weight: 800; margin-bottom: 6px; color: #1F3B32; }
    .qr-box img { width: 136px; height: 136px; object-fit: contain; background: #fff; padding: 4px; border: 1px solid #D7DCCB; border-radius: 8px; }
    .url-text {
      margin-top: 6px;
      font-family: monospace;
      font-size: 10px;
      word-break: break-all;
      background: #fff;
      padding: 5px;
      border-radius: 6px;
      border: 1px solid #E5E7EB;
      text-align: left;
    }
    .url-text a { color: #1F3B32; text-decoration: none; }
    @media print {
      body { background: #fff; padding: 0; }
      .toolbar { display: none; }
      .class-grid { grid-template-columns: repeat(2, 1fr); gap: 12px; }
      .class-card { border: 1px solid #999; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div>
      <h1>TỔNG HỢP MÃ QR &amp; LINK ĐIỂM DANH THEO TỪNG LỚP — ${escapeHtml(schoolLabel)}</h1>
      <p>Tổng số lớp: ${bulkEntries.length} | Xuất lúc: ${escapeHtml(format24hDateTime(Date.now()))}</p>
    </div>
    <button class="btn-print" onclick="window.print()">🖨️ In / Lưu thành PDF</button>
  </div>
  <div class="container">
    <div class="section-title">DANH SÁCH MÃ QR &amp; LINK CÁC LỚP (${bulkEntries.length} LỚP)</div>
    <div class="class-grid">
      ${classCardsHtml}
    </div>
    ${schoolWideHtml}
  </div>
</body>
</html>`;

    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const filePrefix = schoolId !== 'default' ? `${schoolId}_` : '';
    a.download = `TongHop_QR_Link_${filePrefix}TheoLop.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showFeedback('Đã tải file Tổng hợp QR & Link (.html)! Bạn có thể mở file để xem, gửi hoặc bấm In / Lưu PDF.');
  };

  // Download a combined high-resolution PNG poster containing all classes' QR codes
  const handleDownloadCombinedPng = async () => {
    if (bulkEntries.length === 0) return;
    setIsExportingPng(true);

    try {
      const items: { label: string; sub: string; qrDataUrl: string; badgeColor: string }[] = [];
      bulkEntries.forEach((entry) => {
        if (bulkScope === 'both' || bulkScope === 'student') {
          items.push({
            label: `LỚP ${entry.lop}`,
            sub: 'Cổng Học Sinh',
            qrDataUrl: entry.studentQrDataUrl,
            badgeColor: '#047857',
          });
        }
        if (bulkScope === 'both' || bulkScope === 'teacher') {
          items.push({
            label: `LỚP ${entry.lop}`,
            sub: 'Cổng GVCN',
            qrDataUrl: entry.teacherQrDataUrl,
            badgeColor: '#1D4ED8',
          });
        }
      });

      const cols = Math.min(4, Math.max(2, items.length));
      const cardW = 280;
      const cardH = 320;
      const gap = 24;
      const padding = 36;
      const headerH = 90;
      const rows = Math.ceil(items.length / cols);

      const canvasW = padding * 2 + cols * cardW + (cols - 1) * gap;
      const canvasH = padding * 2 + headerH + rows * cardH + (rows - 1) * gap;

      const canvas = document.createElement('canvas');
      canvas.width = canvasW;
      canvas.height = canvasH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas not supported');

      // Background
      ctx.fillStyle = '#EEF1E7';
      ctx.fillRect(0, 0, canvasW, canvasH);

      // Header Banner
      ctx.fillStyle = '#1F3B32';
      ctx.fillRect(padding, padding, canvasW - padding * 2, 70);
      ctx.fillStyle = '#F4F0E4';
      ctx.font = 'bold 22px sans-serif';
      const schoolTitle = schoolName !== 'DEFAULT' ? ` — ${schoolName}` : '';
      ctx.fillText(`TỔNG HỢP MÃ QR ĐIỂM DANH THEO LỚP${schoolTitle}`, padding + 20, padding + 36);
      ctx.font = '14px sans-serif';
      ctx.fillStyle = '#A7F3D0';
      ctx.fillText(
        `Tổng cộng ${bulkEntries.length} lớp (${items.length} mã QR) • Quét mã để vào đúng cổng lớp`,
        padding + 20,
        padding + 58
      );

      const loadImg = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = src;
        });

      const loadedImages = await Promise.all(items.map((it) => loadImg(it.qrDataUrl)));

      items.forEach((item, idx) => {
        const c = idx % cols;
        const r = Math.floor(idx / cols);
        const x = padding + c * (cardW + gap);
        const y = padding + headerH + r * (cardH + gap);

        // Card background
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(x, y, cardW, cardH);
        ctx.strokeStyle = '#D7DCCB';
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, cardW, cardH);

        // Top badge
        ctx.fillStyle = item.badgeColor;
        ctx.fillRect(x, y, cardW, 42);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 17px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(item.label, x + cardW / 2, y + 27);

        // Role subtitle
        ctx.fillStyle = '#1B241F';
        ctx.font = 'bold 14px sans-serif';
        ctx.fillText(item.sub, x + cardW / 2, y + 66);

        // QR image
        const qrImg = loadedImages[idx];
        const qrSize = 210;
        ctx.drawImage(qrImg, x + (cardW - qrSize) / 2, y + 80, qrSize, qrSize);

        // Bottom caption
        ctx.fillStyle = '#5B6A61';
        ctx.font = '12px sans-serif';
        ctx.fillText('Quét QR để mở cổng điểm danh', x + cardW / 2, y + 305);
        ctx.textAlign = 'left';
      });

      const dataUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      const filePrefix = schoolId !== 'default' ? `${schoolId}_` : '';
      a.download = `Bang_MaQR_${filePrefix}TheoLop.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showFeedback('Đã tải ảnh tổng hợp Mã QR tất cả các lớp (.png)!');
    } catch (err) {
      console.error('Failed to render PNG sheet', err);
      showFeedback('Có lỗi khi tạo ảnh PNG tổng hợp. Vui lòng thử lại.');
    } finally {
      setIsExportingPng(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-[#FAF9F5] border-2 border-[#1F3B32] rounded-2xl max-w-4xl w-full p-5 sm:p-6 shadow-2xl max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#D7DCCB] pb-4 mb-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-[#1F3B32] text-[#F4F0E4] flex items-center justify-center shrink-0 shadow-xs">
              <QrCode className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-extrabold text-[#1B241F]">
                Chia sẻ Link &amp; Mã QR Riêng Cho Từng Bộ Phận
              </h2>
              <p className="text-xs sm:text-sm text-[#5B6A61]">
                Khi truy cập bằng Link hoặc Mã QR riêng và thêm ra Màn hình chính, điện thoại sẽ giữ nguyên đúng trường, đúng cổng và biểu tượng Logo riêng của trường.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[#5B6A61] hover:text-[#1B241F] hover:bg-[#EEF1E7] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Home Screen Icon & School Logo Binding Status Banner */}
        <div
          className={`mb-4 rounded-xl border p-3 flex items-center gap-3 ${
            hasCustomSchoolLogo
              ? 'bg-[#E1EEE8] border-[#3E7C6B]/40 text-[#1F3B32]'
              : 'bg-[#FEF7EC] border-[#C98A3B]/40 text-[#7A521E]'
          }`}
        >
          <div className="flex items-center justify-center shrink-0">
            <img
              src={displaySchoolLogo || systemLogoImg}
              alt={hasCustomSchoolLogo ? `Logo ${schoolName}` : 'Logo Hệ Thống'}
              className={`h-12 w-auto max-w-[96px] object-contain drop-shadow-xs ${
                !displaySchoolLogo ? 'mix-blend-multiply' : ''
              }`}
            />
          </div>
          <div className="text-xs leading-relaxed">
            <div className="font-extrabold">
              {hasCustomSchoolLogo
                ? `Đang gắn Logo Riêng Của Trường: ${schoolName}`
                : 'Đang tạm dùng Logo Hệ Thống (Mặc định)'}
            </div>
            <p className="opacity-90">
              {hasCustomSchoolLogo
                ? 'Mọi Mã QR và Link bên dưới đều khóa cứng cố định theo mã trường & lớp. Khi đổi tên trường, đổi logo, chỉnh giờ điểm danh hay cập nhật ứng dụng, các Mã QR & Link cũ vẫn giữ nguyên không đổi và tự động cập nhật dữ liệu mới.'
                : 'Mọi Mã QR và Link bên dưới đều khóa cứng cố định theo mã trường & lớp. Khi trường tải Logo mới, đổi tên, chỉnh giờ hay cập nhật ứng dụng, các Mã QR & Link cũ vẫn giữ nguyên không đổi và tự động cập nhật.'}
            </p>
          </div>
        </div>

        {/* Mode Tabs */}
        <div className="flex flex-wrap gap-2 mb-5">
          <button
            type="button"
            onClick={() => setActiveTab('single')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer border ${
              activeTab === 'single'
                ? 'bg-[#1F3B32] text-[#F4F0E4] border-[#1F3B32] shadow-xs'
                : 'bg-white text-[#1F3B32] border-[#D7DCCB] hover:bg-[#EEF1E7]'
            }`}
          >
            <QrCode className="w-4 h-4" />
            <span>{lockedLop ? `Link & Mã QR Lớp ${lockedLop}` : 'Từng Bộ Phận / Chọn 1 Lớp'}</span>
          </button>
          {!lockedLop && (
            <button
              type="button"
              onClick={() => setActiveTab('bulk')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer border ${
                activeTab === 'bulk'
                  ? 'bg-[#1F3B32] text-[#F4F0E4] border-[#1F3B32] shadow-xs'
                  : 'bg-white text-[#1F3B32] border-[#D7DCCB] hover:bg-[#EEF1E7]'
              }`}
            >
              <Layers className="w-4 h-4" />
              <span>Tải Tổng Hợp Tất Cả Các Lớp ({classes.length} lớp)</span>
            </button>
          )}
        </div>

        {activeTab === 'single' || lockedLop ? (
          <>
            {/* Class pre-select option */}
            <div className="bg-[#EEF1E7] border border-[#1F3B32]/20 rounded-xl p-3.5 mb-5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-[#1F3B32]">
                <School className="w-4 h-4 text-[#245346]" />
                <span>
                  {lockedLop
                    ? 'Link & Mã QR đang cố định riêng cho lớp:'
                    : 'Chọn sẵn Lớp trong Link / Mã QR (Tùy chọn cho Học sinh & GVCN):'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {lockedLop ? (
                  <span className="px-3 py-1.5 bg-[#1F3B32] text-[#F4F0E4] rounded-lg text-xs sm:text-sm font-bold">
                    Lớp {lockedLop}
                  </span>
                ) : (
                  <select
                    value={filterClass}
                    onChange={(e) => setFilterClass(e.target.value)}
                    className="px-3 py-1.5 bg-white border border-[#1F3B32]/30 rounded-lg text-xs sm:text-sm font-bold text-[#1B241F] focus:outline-none"
                  >
                    <option value="">-- Tất cả các lớp (Tự chọn lớp) --</option>
                    {classes.map((c) => (
                      <option key={c} value={c}>
                        Lớp {c}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            {/* Grid of Role Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {visibleRoles.map((item) => {
                const url = buildRoleUrl(item.role, filterClass);
                const qrUrl = singleQrs[item.role] || '';
                const isCopied = copiedKey === item.role;

                return (
                  <div
                    key={item.role}
                    className="bg-white border border-[#D7DCCB] rounded-xl p-4 shadow-xs flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-2">
                          {item.icon}
                          <h3 className="font-extrabold text-[#1B241F] text-base">
                            {item.title}
                          </h3>
                        </div>
                        <span
                          className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${item.badgeColor}`}
                        >
                          {filterClass && (item.role === 'student' || item.role === 'teacher')
                            ? `Lớp ${filterClass}`
                            : schoolName !== 'DEFAULT'
                            ? schoolName
                            : 'Cổng riêng'}
                        </span>
                      </div>
                      <p className="text-xs text-[#5B6A61] leading-relaxed">
                        {item.subtitle}
                      </p>
                    </div>

                    {/* QR Code Display */}
                    <div className="flex items-center gap-4 bg-[#FAF9F5] p-3 rounded-xl border border-[#E5E7EB]">
                      <div className="w-28 h-28 bg-white p-1.5 rounded-lg border border-[#D7DCCB] shrink-0 flex items-center justify-center">
                        {qrUrl ? (
                          <img
                            src={qrUrl}
                            alt={`QR ${item.title}`}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Loader2 className="w-5 h-5 animate-spin text-[#5B6A61]" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="text-[11px] font-mono text-slate-600 bg-white p-2 rounded border border-slate-200 break-all line-clamp-2">
                          {url}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleCopy(item.role, url)}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                              isCopied
                                ? 'bg-emerald-700 text-white'
                                : 'bg-[#1F3B32] hover:bg-[#245346] text-[#F4F0E4]'
                            }`}
                          >
                            {isCopied ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                <span>Đã chép link</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                <span>Sao chép Link</span>
                              </>
                            )}
                          </button>

                          {qrUrl && (
                            <a
                              href={qrUrl}
                              download={`QR-${item.role}${filterClass ? `-${lopSlug(filterClass)}` : ''}.png`}
                              className="flex items-center gap-1 px-2.5 py-1.5 bg-white hover:bg-slate-100 text-[#1F3B32] border border-[#1F3B32]/30 rounded-lg text-xs font-bold transition-colors"
                              title="Tải ảnh Mã QR (.png)"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Tải QR</span>
                            </a>
                          )}

                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1 px-2.5 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold transition-colors"
                            title="Mở thử cổng này"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          /* Bulk Export & Preview Tab */
          <div className="space-y-4">
            {/* Bulk Controls & Export Buttons */}
            <div className="bg-[#EEF1E7] border border-[#1F3B32]/20 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs sm:text-sm font-bold text-[#1F3B32] flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#245346]" />
                  <span>Chọn loại cổng muốn tổng hợp theo từng lớp:</span>
                </div>
                <div className="flex bg-white rounded-lg p-0.5 border border-[#D7DCCB]">
                  {(
                    [
                      { id: 'both', label: 'Cả Học sinh & GVCN' },
                      { id: 'student', label: 'Chỉ Cổng Học Sinh' },
                      { id: 'teacher', label: 'Chỉ Cổng GVCN' },
                    ] as { id: BulkFilterType; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setBulkScope(opt.id)}
                      className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                        bulkScope === opt.id
                          ? 'bg-[#1F3B32] text-[#F4F0E4]'
                          : 'text-[#5B6A61] hover:text-[#1B241F]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {classes.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#D7DCCB]">
                  <button
                    type="button"
                    disabled={isGeneratingBulk || bulkEntries.length === 0}
                    onClick={handleDownloadPrintableHtml}
                    className="flex items-center gap-1.5 px-3.5 py-2 bg-[#1F3B32] hover:bg-[#245346] disabled:opacity-50 text-[#F4F0E4] rounded-xl text-xs font-bold transition-colors cursor-pointer shadow-xs"
                  >
                    <FileText className="w-4 h-4 text-emerald-300" />
                    <span>Tải Bảng QR + Link (In / PDF - HTML)</span>
                  </button>

                  <button
                    type="button"
                    disabled={isGeneratingBulk || isExportingPng || bulkEntries.length === 0}
                    onClick={handleDownloadCombinedPng}
                    className="flex items-center gap-1.5 px-3.5 py-2 bg-[#245346] hover:bg-[#1a3d34] disabled:opacity-50 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shadow-xs"
                  >
                    {isExportingPng ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ImageIcon className="w-4 h-4" />
                    )}
                    <span>Tải Ảnh Bảng Mã QR (.PNG)</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadExcel}
                    className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold transition-colors cursor-pointer shadow-xs"
                  >
                    <FileSpreadsheet className="w-4 h-4" />
                    <span>Tải Danh Sách Link (.XLSX)</span>
                  </button>

                  <button
                    type="button"
                    disabled={isGeneratingBulk || bulkEntries.length === 0}
                    onClick={handleCopyAllLinksText}
                    className="flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-slate-50 text-[#1F3B32] border border-[#1F3B32]/30 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                  >
                    {copiedKey === 'all-links' ? (
                      <>
                        <Check className="w-4 h-4 text-emerald-600" />
                        <span>Đã chép tất cả Link</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        <span>Sao chép tất cả Link</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {exportFeedback && (
                <div className="p-2.5 bg-emerald-50 border border-emerald-300 text-emerald-900 rounded-lg text-xs font-bold flex items-center gap-2">
                  <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>{exportFeedback}</span>
                </div>
              )}
            </div>

            {/* Class List Preview */}
            {classes.length === 0 ? (
              <div className="bg-white border border-[#D7DCCB] rounded-xl p-8 text-center text-sm text-[#5B6A61]">
                Chưa có lớp học nào được tạo trong đơn vị này. Hãy tạo lớp trước để xuất mã QR và Link tổng hợp.
              </div>
            ) : isGeneratingBulk ? (
              <div className="bg-white border border-[#D7DCCB] rounded-xl p-8 flex flex-col items-center justify-center gap-2 text-sm text-[#5B6A61]">
                <Loader2 className="w-6 h-6 animate-spin text-[#1F3B32]" />
                <span>Đang tạo mã QR cho {classes.length} lớp...</span>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 max-h-[48vh] overflow-y-auto pr-1">
                {bulkEntries.map((entry, idx) => (
                  <div
                    key={entry.lop}
                    className="bg-white border border-[#D7DCCB] rounded-xl p-3.5 shadow-2xs"
                  >
                    <div className="flex items-center justify-between border-b border-[#EEF1E7] pb-2 mb-3">
                      <span className="inline-flex items-center gap-1.5 px-3 py-0.5 bg-[#1F3B32] text-[#F4F0E4] rounded-full text-xs font-extrabold">
                        <School className="w-3.5 h-3.5 text-emerald-300" />
                        Lớp {entry.lop}
                      </span>
                      <span className="text-[11px] font-bold text-[#5B6A61]">
                        #{idx + 1} / {bulkEntries.length}
                      </span>
                    </div>

                    <div
                      className={`grid gap-3 ${
                        bulkScope === 'both' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
                      }`}
                    >
                      {(bulkScope === 'both' || bulkScope === 'student') && (
                        <div className="flex items-center gap-3 bg-[#FAF9F5] p-2.5 rounded-lg border border-emerald-200">
                          <img
                            src={entry.studentQrDataUrl}
                            alt={`QR Học sinh ${entry.lop}`}
                            className="w-20 h-20 bg-white p-1 rounded border border-[#D7DCCB] shrink-0"
                          />
                          <div className="flex-1 min-w-0 space-y-1.5">
                            <div className="text-xs font-extrabold text-emerald-900 flex items-center gap-1">
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>Cổng Học Sinh</span>
                            </div>
                            <div className="text-[10px] font-mono text-slate-600 bg-white p-1.5 rounded border border-slate-200 truncate">
                              {entry.studentUrl}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleCopy(`stu-${entry.lop}`, entry.studentUrl)}
                                className="flex items-center gap-1 px-2.5 py-1 bg-[#1F3B32] hover:bg-[#245346] text-white rounded text-[11px] font-bold cursor-pointer"
                              >
                                {copiedKey === `stu-${entry.lop}` ? (
                                  <>
                                    <Check className="w-3 h-3" />
                                    <span>Đã chép</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span>Chép link</span>
                                  </>
                                )}
                              </button>
                              <a
                                href={entry.studentQrDataUrl}
                                download={`QR-HocSinh-${lopSlug(entry.lop)}.png`}
                                className="flex items-center gap-1 px-2 py-1 bg-white hover:bg-slate-100 text-[#1F3B32] border border-[#D7DCCB] rounded text-[11px] font-bold"
                              >
                                <Download className="w-3 h-3" />
                                <span>Tải QR</span>
                              </a>
                            </div>
                          </div>
                        </div>
                      )}

                      {(bulkScope === 'both' || bulkScope === 'teacher') && (
                        <div className="flex items-center gap-3 bg-[#FAF9F5] p-2.5 rounded-lg border border-blue-200">
                          <img
                            src={entry.teacherQrDataUrl}
                            alt={`QR GVCN ${entry.lop}`}
                            className="w-20 h-20 bg-white p-1 rounded border border-[#D7DCCB] shrink-0"
                          />
                          <div className="flex-1 min-w-0 space-y-1.5">
                            <div className="text-xs font-extrabold text-blue-900 flex items-center gap-1">
                              <GraduationCap className="w-3.5 h-3.5" />
                              <span>Cổng GVCN</span>
                            </div>
                            <div className="text-[10px] font-mono text-slate-600 bg-white p-1.5 rounded border border-slate-200 truncate">
                              {entry.teacherUrl}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleCopy(`tea-${entry.lop}`, entry.teacherUrl)}
                                className="flex items-center gap-1 px-2.5 py-1 bg-[#1F3B32] hover:bg-[#245346] text-white rounded text-[11px] font-bold cursor-pointer"
                              >
                                {copiedKey === `tea-${entry.lop}` ? (
                                  <>
                                    <Check className="w-3 h-3" />
                                    <span>Đã chép</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span>Chép link</span>
                                  </>
                                )}
                              </button>
                              <a
                                href={entry.teacherQrDataUrl}
                                download={`QR-GVCN-${lopSlug(entry.lop)}.png`}
                                className="flex items-center gap-1 px-2 py-1 bg-white hover:bg-slate-100 text-[#1F3B32] border border-[#D7DCCB] rounded text-[11px] font-bold"
                              >
                                <Download className="w-3 h-3" />
                                <span>Tải QR</span>
                              </a>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Footer note */}
        <div className="mt-5 pt-3 border-t border-[#D7DCCB] flex items-center justify-between flex-wrap gap-2 text-xs text-[#5B6A61]">
          <span>
            💡 <b>Mẹo triển khai:</b> Chuyển sang tab <b>Tải Tổng Hợp Tất Cả Các Lớp</b> để tải 1 lần toàn bộ Mã QR &amp; Link (file Excel, Ảnh PNG hoặc Bảng In PDF).
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-[#1F3B32] text-white rounded-lg font-bold cursor-pointer hover:bg-[#245346]"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
};
