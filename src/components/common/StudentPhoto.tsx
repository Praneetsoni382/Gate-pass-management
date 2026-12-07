import React, { useEffect, useRef, useState } from 'react';
import { User } from 'lucide-react';
import { getCachedPhotoUrl, getPhotoUrl, isLegacyImageDataUrl } from '../../services/photoService';
import { quotaDiagnosticsService } from '../../services/cache';

interface StudentPhotoProps {
  photoVersionId?: string;
  legacyPhotoUrl?: string;
  storagePath?: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  placeholderLabel?: string;
  eager?: boolean;
}

export const StudentPhoto: React.FC<StudentPhotoProps> = React.memo(({
  photoVersionId,
  legacyPhotoUrl,
  storagePath,
  alt,
  className = 'w-full h-full',
  imgClassName = 'w-full h-full object-cover',
  placeholderLabel,
  eager = false,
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

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(getInitialUrl);
  const [loadFailed, setLoadFailed] = useState(false);
  const [shouldLoad, setShouldLoad] = useState<boolean>(
    () => eager || Boolean(getInitialUrl()) || typeof IntersectionObserver === 'undefined'
  );

  useEffect(() => {
    const immediate = getInitialUrl();
    if (immediate) {
      setResolvedUrl(immediate);
      setShouldLoad(true);
      return;
    }
    if (eager || typeof IntersectionObserver === 'undefined') {
      setShouldLoad(true);
      return;
    }

    const el = containerRef.current;
    if (!el) {
      setShouldLoad(true);
      return;
    }

    setShouldLoad(false);
    let entered = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          entered = true;
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: '160px' }
    );
    observer.observe(el);

    return () => {
      observer.disconnect();
      if (!entered && photoVersionId) {
        quotaDiagnosticsService.recordPhotoLazySkip(photoVersionId);
      }
    };
  }, [photoVersionId, legacyPhotoUrl, eager]);

  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);

    const immediate = getInitialUrl();
    if (immediate) {
      setResolvedUrl(immediate);
      return;
    }

    setResolvedUrl(null);
    if (!shouldLoad || (!photoVersionId && !legacyPhotoUrl && !storagePath)) {
      return;
    }

    void getPhotoUrl({ photoVersionId, legacyPhotoUrl, storagePath }).then((url) => {
      if (!cancelled) {
        setResolvedUrl(url);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [photoVersionId, legacyPhotoUrl, storagePath, shouldLoad]);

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
      ref={containerRef}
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
});

StudentPhoto.displayName = 'StudentPhoto';
