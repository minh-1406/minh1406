import React from 'react';

interface Time24InputProps {
  id?: string;
  value: string;
  onChange: (nextTime: string) => void;
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
}

const HOURS_24 = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function parseTime24(value: string): { hour: string; minute: string } {
  const match = String(value || '')
    .trim()
    .match(/^(\d{1,2}):(\d{1,2})$/);
  if (!match) {
    return { hour: '00', minute: '00' };
  }
  const h = Math.min(23, Math.max(0, parseInt(match[1], 10) || 0));
  const m = Math.min(59, Math.max(0, parseInt(match[2], 10) || 0));
  return {
    hour: String(h).padStart(2, '0'),
    minute: String(m).padStart(2, '0'),
  };
}

export const Time24Input: React.FC<Time24InputProps> = ({
  id,
  value,
  onChange,
  className = '',
  disabled = false,
  ariaLabel = 'Chọn giờ định dạng 24h',
}) => {
  const { hour, minute } = parseTime24(value);

  return (
    <div
      id={id}
      role="group"
      aria-label={ariaLabel}
      className={`inline-flex items-center justify-center gap-0.5 bg-[#FAF8F2] border border-[#D7DCCB] rounded-lg px-2 py-1.5 font-mono font-bold text-[#1B241F] focus-within:ring-2 focus-within:ring-[#3E7C6B] ${
        disabled ? 'opacity-60 pointer-events-none' : ''
      } ${className}`}
    >
      <select
        aria-label={`${ariaLabel} - Giờ (24h)`}
        title="Giờ (00–23)"
        value={hour}
        disabled={disabled}
        onChange={(e) => onChange(`${e.target.value}:${minute}`)}
        className="appearance-none bg-transparent text-center font-mono tabular-nums cursor-pointer focus:outline-none px-0.5 py-0"
      >
        {HOURS_24.map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </select>
      <span className="text-[#5B6A61] font-bold select-none">:</span>
      <select
        aria-label={`${ariaLabel} - Phút`}
        title="Phút (00–59)"
        value={minute}
        disabled={disabled}
        onChange={(e) => onChange(`${hour}:${e.target.value}`)}
        className="appearance-none bg-transparent text-center font-mono tabular-nums cursor-pointer focus:outline-none px-0.5 py-0"
      >
        {MINUTES_60.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
    </div>
  );
};
