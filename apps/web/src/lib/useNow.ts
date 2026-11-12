import { useEffect, useState } from 'react';

/** Re-renders the caller every `intervalMs` and returns the current time. */
export function useNow(intervalMs = 1000, now: () => number = Date.now): number {
  const [value, setValue] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setValue(now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, now]);
  return value;
}
