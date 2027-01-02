import { useEffect, useState, type ReactNode } from 'react';

/** Says that something is loading only when it takes a while: a quick answer would otherwise flash these words past. */
export function Late({ children }: { children: ReactNode }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const wait = setTimeout(() => setLate(true), 300);
    return () => clearTimeout(wait);
  }, []);
  return late ? children : null;
}
