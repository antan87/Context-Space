import { useState } from 'react';
import { cn } from '../../lib/utils.js';
import './running-ring.css';

const TURN_MS = 1600;

/** Something is at work: a ring with a quarter that goes round. `still` is for a legend, which does not work itself. */
export function RunningRing({ size = 16, still, className }: { size?: number; still?: boolean; className?: string }) {
  // The rings turn together: one that starts later begins where the others are.
  const [delay] = useState(() => `-${Math.round(performance.now() % TURN_MS)}ms`);
  return <span className={cn('inline-flex shrink-0 text-primary', !still && 'running-ring-turn', className)} style={still ? undefined : { animationDelay: delay }}>
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" aria-hidden="true" data-state-icon="Running">
      <circle cx="12" cy="12" r="9" opacity="0.2" /><path d="M12 3a9 9 0 0 1 9 9" />
    </svg>
  </span>;
}
