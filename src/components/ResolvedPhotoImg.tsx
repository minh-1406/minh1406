import React, { useEffect, useState } from 'react';
import { Image as ImageIcon, Loader2 } from 'lucide-react';
import { getCachedPhotoSync, isPhotoRef, resolvePhotoSrc } from '../utils/photoStore';

interface ResolvedPhotoImgProps {
  src?: string | null;
  alt: string;
  className?: string;
  onClick?: () => void;
  title?: string;
}

/**
 * Drop-in <img> component that seamlessly renders both legacy inline base64 images
 * and separated Firestore `photo-ref://<id>` references with automatic local caching.
 */
export const ResolvedPhotoImg: React.FC<ResolvedPhotoImgProps> = ({
  src,
  alt,
  className = '',
  onClick,
  title,
}) => {
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() => getCachedPhotoSync(src));
  const [isLoading, setIsLoading] = useState<boolean>(() => Boolean(src && isPhotoRef(src) && !getCachedPhotoSync(src)));

  useEffect(() => {
    let cancelled = false;

    if (!src) {
      setResolvedSrc(null);
      setIsLoading(false);
      return;
    }

    const immediate = getCachedPhotoSync(src);
    if (immediate) {
      setResolvedSrc(immediate);
      setIsLoading(false);
      return;
    }

    if (!isPhotoRef(src)) {
      setResolvedSrc(src);
      setIsLoading(false);
      return;
    }

    setResolvedSrc(null);
    setIsLoading(true);
    void resolvePhotoSrc(src).then((url) => {
      if (cancelled) return;
      setResolvedSrc(url);
      setIsLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [src]);

  if (!src) return null;

  if (isLoading) {
    return (
      <div
        onClick={onClick}
        title={title || 'Đang tải ảnh minh chứng...'}
        className={`flex items-center justify-center bg-[#EEF1E7] text-[#5B6A61] ${className}`}
      >
        <Loader2 className="w-4 h-4 animate-spin opacity-75" />
      </div>
    );
  }

  if (!resolvedSrc) {
    return (
      <div
        onClick={onClick}
        title={title || 'Không tải được ảnh (bấm để xem chi tiết)'}
        className={`flex items-center justify-center bg-[#EEF1E7] text-[#5B6A61] ${className}`}
      >
        <ImageIcon className="w-4 h-4 opacity-60" />
      </div>
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      title={title}
      onClick={onClick}
      className={className}
    />
  );
};
