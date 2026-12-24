/** "Ask me first": the kinds of change an agent has to wait for, each with how often it would have asked last week. */

import { useId } from 'react';
import type { AskFirstKind, RoadsView } from '../../../../../src/shared/roads.js';
import { Switch } from '../../../design/index.js';
import { cn } from '../../../lib/utils.js';
import { HELD_KINDS } from '../../plan/heldChange.js';
import { Frame } from './RoadPanel.js';

export interface AskFirst { on: ReadonlySet<AskFirstKind>; week: RoadsView['askFirst']['week']; set: (kind: AskFirstKind, on: boolean) => void }

const BEFORE: Record<AskFirstKind, string> = {
  dropped: 'Ask me before steps are dropped',
  rewritten: 'Ask me before a step becomes about something else',
  moved: 'Ask me before steps move to another goal',
  added: 'Ask me before steps are added on the way',
};
/** More than one a day is a lot to be asked. */
const MANY = 7;

function weekText(n: number): string {
  if (!n) return 'Last week you would not have been asked';
  return `Last week you would have been asked ${n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`}${n > MANY ? ', which is a lot to read' : ''}`;
}

export function AskFirstSwitch({ kind, ask, className }: { kind: AskFirstKind; ask: AskFirst; className?: string }) {
  const id = useId();
  return (
    <div className={cn('flex items-start gap-2.5', className)}>
      <Switch checked={ask.on.has(kind)} onCheckedChange={(on) => ask.set(kind, on)} aria-labelledby={`${id}l`} aria-describedby={`${id}w`} className="mt-0.5" />
      <div className="min-w-0">
        <p id={`${id}l`} className="text-sm leading-5">{BEFORE[kind]}</p>
        <p id={`${id}w`} className="text-xs text-muted-foreground">{weekText(ask.week[kind])}</p>
      </div>
    </div>
  );
}

export function AskFirstPanel({ ask, error, onClose }: { ask: AskFirst; error?: string; onClose: () => void }) {
  return (
    <Frame label="When agents ask you first" title="When agents ask you first" meta="The app holds the change until you say yes, and the agent goes on with the rest. Few questions, and rare ones, stay worth reading." onClose={onClose} error={error}>
      <div className="mt-3 grid gap-x-8 gap-y-3 @min-[40rem]:grid-cols-2">
        {HELD_KINDS.map((kind) => <AskFirstSwitch key={kind} kind={kind} ask={ask} />)}
      </div>
    </Frame>
  );
}
