import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { getSchoolName } from './storage';

const FONT_NAME = 'Times New Roman';
const COLOR_PRIMARY = '1F3B32';
const COLOR_ACCENT = '3E7C6B';
const COLOR_TEXT = '1B241F';
const COLOR_MUTED = '5B6A61';
const COLOR_BG_HEADER = 'E1EEE8';
const COLOR_BG_ALT = 'F7F6F0';
const COLOR_BORDER = 'D7DCCB';

function titlePara(text: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { after: 80 },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 32, // 16pt
        color: COLOR_PRIMARY,
        font: FONT_NAME,
      }),
    ],
  });
}

function subtitlePara(text: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { after: 220 },
    children: [
      new TextRun({
        text,
        italics: true,
        size: 21, // 10.5pt
        color: COLOR_MUTED,
        font: FONT_NAME,
      }),
    ],
  });
}

function sectionHeading(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 220, after: 100 },
    border: {
      bottom: {
        color: COLOR_ACCENT,
        space: 4,
        style: BorderStyle.SINGLE,
        size: 8,
      },
    },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 26, // 13pt
        color: COLOR_PRIMARY,
        font: FONT_NAME,
      }),
    ],
  });
}

function subHeading(text: string): Paragraph {
  return new Paragraph({
    spacing: { before: 120, after: 60 },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 22, // 11pt
        color: COLOR_ACCENT,
        font: FONT_NAME,
      }),
    ],
  });
}

function bulletPara(leadBold: string, body: string): Paragraph {
  return new Paragraph({
    spacing: { after: 65, line: 276 },
    indent: { left: 320, hanging: 180 },
    children: [
      new TextRun({
        text: '•  ',
        bold: true,
        size: 22,
        color: COLOR_PRIMARY,
        font: FONT_NAME,
      }),
      ...(leadBold
        ? [
            new TextRun({
              text: leadBold + ' ',
              bold: true,
              size: 22,
              color: COLOR_TEXT,
              font: FONT_NAME,
            }),
          ]
        : []),
      new TextRun({
        text: body,
        size: 22,
        color: COLOR_TEXT,
        font: FONT_NAME,
      }),
    ],
  });
}

function noteBoxPara(text: string): Paragraph {
  return new Paragraph({
    spacing: { before: 100, after: 140, line: 276 },
    shading: {
      type: ShadingType.CLEAR,
      color: 'auto',
      fill: COLOR_BG_HEADER,
    },
    border: {
      left: {
        color: COLOR_PRIMARY,
        space: 8,
        style: BorderStyle.SINGLE,
        size: 16,
      },
    },
    indent: { left: 120, right: 120 },
    children: [
      new TextRun({
        text,
        size: 21,
        color: COLOR_PRIMARY,
        font: FONT_NAME,
      }),
    ],
  });
}

function makeCell(text: string, isHeader = false, shaded = false): TableCell {
  return new TableCell({
    shading: isHeader
      ? { type: ShadingType.CLEAR, color: 'auto', fill: COLOR_PRIMARY }
      : shaded
      ? { type: ShadingType.CLEAR, color: 'auto', fill: COLOR_BG_ALT }
      : undefined,
    margins: { top: 80, bottom: 80, left: 120, right: 120 },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
      left: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
      right: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
    },
    children: [
      new Paragraph({
        spacing: { after: 0, line: 240 },
        children: [
          new TextRun({
            text,
            bold: isHeader,
            size: 20, // 10pt
            color: isHeader ? 'FFFFFF' : COLOR_TEXT,
            font: FONT_NAME,
          }),
        ],
      }),
    ],
  });
}

export function buildUserGuideDocument(options?: {
  schoolName?: string;
  appUrl?: string;
}): Document {
  const rawSchool = options?.schoolName ?? (typeof window !== 'undefined' ? getSchoolName() : 'DEFAULT');
  const hasSchool = rawSchool && rawSchool !== 'DEFAULT';
  const schoolLabel = hasSchool ? rawSchool.toUpperCase() : 'NHÀ TRƯỜNG';
  const appUrl =
    options?.appUrl ??
    (typeof window !== 'undefined' ? window.location.origin + window.location.pathname : '');

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateLabel = `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;

  const roleTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        tableHeader: true,
        children: [
          makeCell('Vai trò', true),
          makeCell('Cách truy cập / Đăng nhập', true),
          makeCell('Chức năng & Quyền hạn chính', true),
        ],
      }),
      new TableRow({
        children: [
          makeCell('Ban Giám Hiệu (BGH)', false, false),
          makeCell('Link Quản trị (?role=admin)\nPIN mặc định: Admin@2026!', false, false),
          makeCell(
            'Quản trị toàn trường: tạo trường/logo, nạp DS học sinh toàn trường, tạo link & QR hàng loạt, cài đặt số ngày nợ đơn, xem & xuất báo cáo, dọn ảnh cũ (>30/60/90 ngày).',
            false,
            false
          ),
        ],
      }),
      new TableRow({
        children: [
          makeCell('Đoàn Trường', false, true),
          makeCell('Link Đoàn trường (?role=union)\nPIN mặc định: DoanTruong@2026!', false, true),
          makeCell(
            'Giám sát chuyên cần toàn trường theo thời gian thực, xem đơn xin phép, cờ báo bất thường và xuất báo cáo PDF/CSV (không có quyền xóa dữ liệu hay đổi cài đặt BGH).',
            false,
            true
          ),
        ],
      }),
      new TableRow({
        children: [
          makeCell('Giáo Viên Chủ Nhiệm (GVCN)', false, false),
          makeCell('Link GVCN theo lớp (?role=teacher&lop=...)\nNhập Mã PIN riêng của lớp', false, false),
          makeCell(
            'Định vị GPS & giờ điểm danh lớp, cấp quyền Ban Cán Sự, duyệt đơn xin phép & ảnh điểm danh hộ, xử lý khi HS đổi quá 5 máy, chốt/xuất báo cáo lớp.',
            false,
            false
          ),
        ],
      }),
      new TableRow({
        children: [
          makeCell('Học Sinh & Ban Cán Sự (BCS)', false, true),
          makeCell('Link hoặc Quét QR của lớp (?role=student&lop=...)\nNhập Mã số học sinh (MSHS)', false, true),
          makeCell(
            'Tự điểm danh GPS 1 lần/ngày, gửi đơn xin phép (Có đơn hoặc Nợ đơn) và bổ sung ảnh đơn. Riêng BCS có thêm khung chụp ảnh điểm danh hộ bạn không có máy.',
            false,
            true
          ),
        ],
      }),
    ],
  });

  return new Document({
    sections: [
      {
        properties: {
          page: {
            margin: { top: 900, bottom: 900, left: 1000, right: 1000 },
          },
        },
        children: [
          titlePara(`HƯỚNG DẪN SỬ DỤNG HỆ THỐNG ĐIỂM DANH GPS`),
          subtitlePara(
            `Đơn vị: ${schoolLabel} • Tài liệu tóm tắt cho BGH, Đoàn trường, GVCN & Học sinh • Cập nhật ngày ${dateLabel}`
          ),
          ...(appUrl
            ? [
                noteBoxPara(
                  `Địa chỉ truy cập hệ thống: ${appUrl} (Mỗi vai trò và từng lớp nên dùng đúng đường link hoặc mã QR riêng do BGH xuất để đảm bảo vào đúng không gian dữ liệu của trường).`
                ),
              ]
            : []),

          sectionHeading('I. TỔNG QUAN PHÂN QUYỀN & MÃ PIN'),
          roleTable,
          new Paragraph({ spacing: { after: 100 }, children: [] }),

          sectionHeading('II. HƯỚNG DẪN CHO BAN GIÁM HIỆU (BGH)'),
          bulletPara(
            '1. Thiết lập trường & Bảo mật:',
            'Đăng nhập Quản trị (PIN mặc định Admin@2026!), nhập Tên trường, tải Logo trường và đổi Mã PIN Quản trị mới. Sao chép "Link riêng của trường" để dùng chung cho toàn trường.'
          ),
          bulletPara(
            '2. Nạp danh sách toàn trường nhanh:',
            'Vào "Quản lý Lớp & DS" → tải 1 file Excel/CSV gồm 3 cột (Mã HS, Họ và tên, Lớp) để tự động tạo toàn bộ các lớp và mã PIN ban đầu trong 1 lần.'
          ),
          bulletPara(
            '3. Xuất Link & Mã QR hàng loạt:',
            'Bấm "Link & Mã QR" trên thanh tiêu đề → chọn tab "Tải Tổng Hợp Tất Cả Các Lớp" để tải 1 lần Bảng In PDF/HTML, Ảnh PNG hoặc file Excel chứa đầy đủ link & QR cho từng lớp (tách riêng cổng Học sinh và cổng GVCN).'
          ),
          bulletPara(
            '4. Cài đặt quy định Nợ đơn (N ngày):',
            'Trong "Cài đặt BGH", chỉnh số ngày cho phép học sinh bổ sung ảnh đơn và GVCN duyệt phép trễ (mặc định 2 ngày). Quá hạn này, đơn nợ chưa bổ sung ảnh sẽ tự động chuyển Vắng không phép.'
          ),
          bulletPara(
            '5. Giám sát, Xuất báo cáo & Dọn ảnh cũ:',
            'Xem tiến độ từng lớp theo thời gian thực; xuất báo cáo PDF (kèm ảnh đơn xin phép & giờ xuất) hoặc CSV theo Ngày/Tuần/Tháng/Học kỳ. Định kỳ bấm "Dọn ảnh cũ" (>30/60/90 ngày) để giải phóng dung lượng mà vẫn giữ nguyên 100% kết quả điểm danh và lịch sử.'
          ),

          sectionHeading('III. HƯỚNG DẪN CHO GIÁO VIÊN CHỦ NHIỆM (GVCN)'),
          bulletPara(
            '1. Cấu hình lớp lần đầu:',
            'Mở đúng link GVCN của lớp mình và nhập PIN lớp. Đứng ngay tại phòng học/khu vực lớp, bấm "Lấy vị trí GPS hiện tại", đặt bán kính cho phép (khuyến nghị 80m), giờ mở điểm danh, giờ khóa và hạn chót duyệt phép trong ngày.'
          ),
          bulletPara(
            '2. Cấp quyền Ban Cán Sự (BCS):',
            'Trong danh sách lớp, gắn dấu sao (BCS) cho 1–2 học sinh tin cậy (lớp trưởng/lớp phó) để các em hỗ trợ chụp ảnh điểm danh hộ bạn quên điện thoại.'
          ),
          bulletPara(
            '3. Duyệt đơn xin phép & Điểm danh hộ:',
            'Kiểm tra mục chờ duyệt hàng ngày: xem ảnh chụp đơn xin phép hoặc ảnh BCS chụp kèm giờ chụp EXIF thực tế, sau đó bấm "Duyệt" hoặc "Từ chối". Nếu GVCN quên duyệt trong ngày, đơn có thể được xử lý trong hạn N ngày do BGH quy định.'
          ),
          bulletPara(
            '4. Xuất sổ lớp & Xử lý thiết bị mới:',
            'Bấm "Xuất CSV" hoặc "In / PDF" để lưu báo cáo ngày (có giờ điểm danh từng giây, giờ gửi/duyệt đơn và giờ xuất báo cáo). Nếu học sinh đổi quá 5 điện thoại, GVCN xem thông báo và bấm duyệt thiết bị mới cho em đó.'
          ),

          sectionHeading('IV. HƯỚNG DẪN CHO HỌC SINH & BAN CÁN SỰ'),
          subHeading('A. Học sinh tự điểm danh & Xin phép'),
          bulletPara(
            '1. Tự điểm danh GPS (1 lần/ngày):',
            'Quét mã QR hoặc mở link lớp → Chọn đúng Lớp và nhập Mã số HS → Bấm "Điểm danh ngay" và chọn "Cho phép" truy cập vị trí (GPS). Điểm danh trong giờ mở được tính "Có mặt"; trong thời gian đi muộn do BGH cài đặt cho từng ca (mặc định 10 phút sau giờ kết thúc) tính "Đi muộn"; quá hạn này hệ thống khóa và tính "Vắng không phép".'
          ),
          bulletPara(
            '2. Gửi đơn xin phép nghỉ:',
            'Nếu nghỉ học, vào mục "Xin nghỉ phép", chọn ngày nghỉ và lý do. Chọn "Có đơn" (chụp ảnh giấy xin phép rõ chữ) hoặc "Nợ đơn" (nộp lý do trước, bổ sung ảnh đơn sau trong thời hạn BGH cho phép tại mục Lịch sử đơn).'
          ),
          subHeading('B. Ban Cán Sự (BCS) chụp ảnh điểm danh hộ'),
          bulletPara(
            'Quy trình 1 ảnh = 1 học sinh:',
            'BCS đăng nhập bằng MSHS của mình → Kéo xuống khu vực "Cổng Điểm Danh Ban Cán Sự" → Chọn 1 học sinh cần điểm danh hộ → Chụp ảnh trực tiếp bạn đó tại lớp → Bấm "Gửi điểm danh hộ kèm ảnh". Hệ thống tự động ghi nhận ngay Có mặt (không cần GVCN xác nhận) kèm ảnh minh chứng để lưu hồ sơ.'
          ),
          bulletPara(
            'Khi trùng thời điểm với học sinh:',
            'Nếu học sinh tự điểm danh GPS cùng thời điểm (trùng cả giờ, giây) với lượt BCS gửi hộ, hệ thống tự động ưu tiên ghi nhận kết quả tự điểm danh GPS của chính học sinh.'
          ),

          sectionHeading('V. QUY TẮC CHỐNG GIAN LẬN & ĐỔI THIẾT BỊ'),
          bulletPara(
            'Chống giả lập vị trí (Fake GPS):',
            'Hệ thống tự động phát hiện tọa độ bất thường từ phần mềm giả lập GPS và từ chối điểm danh ngay lập tức.'
          ),
          bulletPara(
            'Chống dùng chung 1 máy điểm danh hộ:',
            'Trong cùng 1 ngày, nếu 1 điện thoại đã tự điểm danh cho bạn A mà lại dùng để tự điểm danh cho bạn B, hệ thống tự động xử lý vi phạm và khóa cứng Vắng không phép (không ai sửa được).'
          ),
          bulletPara(
            'Chống dùng lại ảnh cũ / ảnh trùng:',
            'Mọi ảnh tải lên đều được kiểm tra ngày chụp gốc (EXIF phải là ảnh chụp trong ngày) và vân tay ảnh (1 ảnh chỉ dùng cho 1 học sinh duy nhất).'
          ),
          bulletPara(
            'Đổi điện thoại / máy tính:',
            'Toàn bộ dữ liệu được đồng bộ trên đám mây Firebase nên khi đổi máy, chỉ cần mở đúng đường link trường/lớp và nhập lại MSHS hoặc mã PIN là dữ liệu tự động khôi phục đầy đủ.'
          ),
        ],
      },
    ],
  });
}

export async function downloadUserGuideDocx(): Promise<void> {
  const doc = buildUserGuideDocument();
  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const rawSchool = getSchoolName();
  const safeName =
    rawSchool && rawSchool !== 'DEFAULT'
      ? `_${rawSchool.trim().replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF]+/g, '_')}`
      : '';
  link.href = url;
  link.download = `Huong_Dan_Su_Dung_Diem_Danh_GPS${safeName}.docx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
