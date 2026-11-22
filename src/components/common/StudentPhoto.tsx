import React, { useEffect, useState } from 'react';
import { User } from 'lucide-react';
import { getCachedPhotoUrl, getPhotoUrl, isLegacyImageDataUrl } from '../../services/photoService';

interface StudentPhotoProps {
  photoVersionId?: string;
  legacyPhotoUrl?: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  placeholderLabel?: string;
}

export const StudentPhoto: React.FC<StudentPhotoProps> = ({
  photoVersionId,
  legacyPhotoUrl,
  alt,
  className = 'w-full h-full',
  imgClassName = 'w-full h-full object-cover',
  placeholderLabel,
}) => {
  const getInitialUrl = (): string | null => {
    if (photoVersionId) {
      const cached = getCachedPhotoUrl(photoVersionId);
      if (cached) return cached;
    }
    if (isLegacyImageDataUrl(legacyPhotoUrl)) {
      return legacyPhotoUrl;
    }
    return null;
  };

  const [resolvedUrl, setResolvedUrl] = useState<string | null>(getInitialUrl);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);

    const immediate = getInitialUrl();
    if (immediate) {
      setResolvedUrl(immediate);
      return;
    }

    setResolvedUrl(null);
    if (!photoVersionId && !legacyPhotoUrl) {
      return;
    }

    void getPhotoUrl({ photoVersionId, legacyPhotoUrl }).then((url) => {
      if (!cancelled) {
        setResolvedUrl(url);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [photoVersionId, legacyPhotoUrl]);

  if (resolvedUrl && !loadFailed) {
    return (
      <img
        src={resolvedUrl}
        alt={alt}
        loading="lazy"
        className={imgClassName}
        onError={() => setLoadFailed(true)}
      />
    );
  }

  return (
    <div
      className={`${className} flex flex-col items-center justify-center bg-slate-100 text-slate-400 select-none`}
      aria-label={alt}
    >
      <User className="w-6 h-6 shrink-0" />
      {placeholderLabel && (
        <span className="mt-1 text-[10px] font-bold text-slate-500 text-center px-1">
          {placeholderLabel}
        </span>
      )}
    </div>
  );
};
