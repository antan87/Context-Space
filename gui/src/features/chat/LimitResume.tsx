import { Bell, Clock, Play, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { ConversationLimitResume, RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import { Button, Checkbox, IconButton } from '../../design/index.js';
import { apiFetch } from '../../lib/api/client.js';
import { useConfig } from '../../lib/api/queries.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { formatIn, formatReset, resumeCandidate, usageNow } from './chatLimits.js';

/** Told outside the window too when the browser or desktop allows it; the line in the chat says it either way. */
function notify(text: string) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    new Notification('ContextSpace', { body: text });
  } catch {
    // Some browsers only allow this from a service worker.
  }
}

/** In the usage popup: one setting for every chat, off until the person turns it on. */
export function AlwaysContinue({ onTurnedOn }: { onTurnedOn: () => void }) {
  const queryClient = useQueryClient();
  const { data } = useConfig();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async (on: boolean) => {
    setSaving(true);
    setFailed(false);
    try {
      await apiFetch('/api/config', { method: 'POST', body: JSON.stringify({ continueAtReset: on }) });
      await queryClient.invalidateQueries({ queryKey: ['config'] });
      if (on) onTurnedOn();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="border-t border-border pt-3 text-xs">
      <label className="flex items-start gap-2">
        <Checkbox checked={data?.config.continueAtReset ?? false} disabled={!data || saving} onCheckedChange={(on) => void save(Boolean(on))}
          aria-label="Always continue when a limit resets" />
        <span>
          <span className="font-medium">Always continue when a limit resets</span>
          <span className="block text-muted-foreground">In every chat, while the app is open.</span>
        </span>
      </label>
      {failed && <p role="alert" className="mt-1 text-destructive">Couldn't save this. Try again.</p>}
    </div>
  );
}

/**
 * Beside the usage line, only once a limit has stopped an agent: continue by itself at the reset, or only be told.
 */
export function LimitResume({ participants, focusedId, plan, queued, busy, disabled, act }: {
  participants: readonly RoomParticipantSnapshot[];
  focusedId: string | null;
  plan: ConversationLimitResume | undefined;
  queued: number;
  busy: boolean;
  disabled: boolean;
  act: (body: Record<string, unknown>) => void;
}) {
  const now = usageNow(useClockTick(), participants);
  const name = participants.find((each) => each.id === plan?.participantId)?.alias ?? 'The agent';
  const limit = plan?.limit?.toLowerCase() ?? 'usage limit';
  const before = useRef(plan?.state);
  const told = plan?.state === 'reset' ? `${name}'s ${limit} has reset.`
    : plan?.state === 'missed' ? `${name}'s ${limit} has reset, but the chat could not continue by itself.` : '';
  useEffect(() => {
    if (before.current === 'waiting' && told) notify(told);
    before.current = plan?.state;
  }, [plan?.state, told]);

  if (plan) {
    const waiting = plan.state === 'waiting';
    const at = formatReset(plan.resetsAt, now);
    const text = !waiting ? told
      : plan.action === 'notify' ? `Tells you at ${at}`
        : queued ? `Sends ${queued} queued ${queued === 1 ? 'message' : 'messages'} at ${at}`
          : `Continues at ${at}${plan.resetsAt > now ? `, in ${formatIn(plan.resetsAt, now)}` : ''}`;
    return (
      <div data-limit-resume={plan.state} className="mr-auto flex min-w-0 items-center gap-1.5 text-xs">
        {plan.action === 'notify' ? <Bell className="size-3.5 shrink-0 text-primary" aria-hidden="true" /> : <Clock className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
        <span className="min-w-0 break-words tabular-nums">{text}</span>
        {!waiting && (
          <Button type="button" size="sm" variant="ghost" disabled={disabled || busy} onClick={() => act({ action: 'limit-resume-now' })}>
            <Play aria-hidden="true" />Continue now
          </Button>
        )}
        <IconButton type="button" size="xs" label={waiting ? 'Cancel' : 'Dismiss'} icon={<X className="size-3" aria-hidden="true" />}
          disabled={disabled} onClick={() => act({ action: 'limit-resume-cancel' })} />
      </div>
    );
  }

  const candidate = busy ? null : resumeCandidate(participants, focusedId, now);
  if (!candidate) return null;
  const choose = (then: 'continue' | 'notify') => act({ action: 'limit-resume', participantId: candidate.id, then });
  return (
    <div data-limit-resume="offer" className="mr-auto flex items-center gap-1">
      <Button type="button" size="sm" variant="ghost" disabled={disabled} className="text-primary" onClick={() => choose('continue')}
        title={`${candidate.alias} goes on by itself when the limit resets, while the app is open`}>
        <Clock aria-hidden="true" />Continue at reset
      </Button>
      <IconButton type="button" size="sm" label="Only tell me at the reset" icon={<Bell className="size-3.5" aria-hidden="true" />} disabled={disabled}
        onClick={() => {
          if (typeof Notification !== 'undefined' && Notification.permission === 'default') void Notification.requestPermission();
          choose('notify');
        }} />
    </div>
  );
}
