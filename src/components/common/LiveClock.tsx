import React, { useEffect, useState } from 'react';
import { formatISTWithSeconds } from '../../utils/date';
import { getEstimatedServerNow, subscribeServerClockSync } from '../../utils/serverTime';

interface LiveClockProps {
  prefix?: string;
  className?: string;
}

export const LiveClock: React.FC<LiveClockProps> = React.memo(({ prefix = 'IST: ', className }) => {
  const [timeText, setTimeText] = useState<string>(() =>
    formatISTWithSeconds(getEstimatedServerNow())
  );

  useEffect(() => {
    const refresh = () => {
      setTimeText(formatISTWithSeconds(getEstimatedServerNow()));
    };

    const unsubSync = subscribeServerClockSync(refresh);
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refresh();
      }
    }, 1000);

    return () => {
      unsubSync();
      clearInterval(timer);
    };
  }, []);

  return (
    <span className={className}>
      {prefix}
      {timeText}
    </span>
  );
});

LiveClock.displayName = 'LiveClock';
