import { useEffect, useState } from 'react';
import { elapsedText } from '../state/fetchText';

/** How long something has been running, second by second; `since` is a `performance.now()`. */
export function Elapsed({ since, className }: { since: number; className?: string }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className={className}>{elapsedText(now - since)}</span>;
}
