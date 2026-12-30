import { useState, type ReactNode } from 'react';
import { PencilLine } from 'lucide-react';
import { RunningRing } from '../components/icons/RunningRing.js';
import { cn } from '../lib/utils.js';
import type { WorkState } from './workState.js';
import './menu-state.css';

type State = WorkState['icon'];

/** Waits for the person: a filled disc, the heaviest of the icons, so the eye finds it first. */
const Disc = ({ children }: { children: ReactNode }) => <>
  <circle cx="12" cy="12" r="11" fill="currentColor" stroke="none" />
  <g stroke="var(--background)" strokeWidth="2.25">{children}</g>
</>;

/** All on the ring of the Context Ring, in lucide's 24 units: full disc, open ring, thin ring. */
const SHAPES: Record<Exclude<State, 'Unsent' | 'Running'>, [colour: string, shape: ReactNode]> = {
  Question: ['text-[var(--state-needs)]', <Disc><path d="M9 9.2a3 3 0 0 1 5.9 1c0 2-2.9 2.6-2.9 4" /><path d="M12 17.4h.01" /></Disc>],
  'Asks to push, merge or release': ['text-[var(--state-needs)]', <Disc><path d="M12 17.2V7" /><path d="m7.6 11.2 4.4-4.4 4.4 4.4" /></Disc>],
  'Command request': ['text-[var(--state-needs)]', <Disc><path d="m7.5 8.5 3.5 3.5-3.5 3.5" /><path d="M13 15.5h3.5" /></Disc>],
  'Sign-in': ['text-[var(--state-needs)]', <Disc><circle cx="9" cy="14.6" r="2.6" /><path d="m11 12.7 5.3-5.3" /><path d="m14 9.7 2.2 2.2" /></Disc>],
  'Goal reached': ['text-[var(--state-done)]', <Disc><path d="m7.4 12.4 3.2 3.2 6-6.6" /></Disc>],
  'Waiting for CI': ['text-muted-foreground', <><circle cx="12" cy="12" r="9.5" /><path d="M12 6.8V12l3.4 2" /></>],
  Stopped: ['text-muted-foreground', <><circle cx="12" cy="12" r="9.5" strokeWidth="1.75" opacity="0.65" /><rect x="9" y="9" width="6" height="6" rx="1.25" fill="currentColor" stroke="none" /></>],
};

/**
 * What goes on in a row of the menu, as an icon. Each state has its own shape, so colour is never the only signal. The
 * words are in the tooltip and stay there for a screen reader. `still` is for a legend, which does not work itself.
 */
export function MenuState({ state, words = state, still, className }: { state: State; words?: string; still?: boolean; className?: string }) {
  // Only a state that changes on screen moves in, not every icon of a list that is drawn for the first time.
  const [last, setLast] = useState({ state, changed: false });
  if (last.state !== state) setLast({ state, changed: true });
  const [colour, shape] = state === 'Unsent' || state === 'Running' ? ['text-muted-foreground', null] : SHAPES[state];
  const icon = state === 'Running' ? <RunningRing still={still} />
    : state === 'Unsent' ? <PencilLine size={14} className="m-px" aria-hidden="true" data-state-icon={state} />
      : <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"
        aria-hidden="true" data-state-icon={state}>{shape}</svg>;
  const waits = state !== 'Unsent' && state !== 'Running' && state !== 'Waiting for CI' && state !== 'Stopped' && state !== 'Goal reached';
  return <span title={words} className={cn('relative inline-flex size-4 shrink-0', colour, last.changed && waits && 'menu-state-call', className)}>
    <span key={state} className={cn('inline-flex', last.changed && 'menu-state-change')}>{icon}</span>
    <span className="sr-only">{words}</span>
  </span>;
}
