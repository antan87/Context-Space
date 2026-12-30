import { ArrowRightLeft, Bell, Check, Clock, Play, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ConversationLimitResume, RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import { Button, Checkbox, IconButton, Menu, MenuItem, MenuPopup, MenuTrigger } from '../../design/index.js';
import { apiFetch } from '../../lib/api/client.js';
import { useConfig } from '../../lib/api/config.js';
import { accessLook, chosenMode } from './agentLook.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';
import { formatReset, type HandoverOptions } from './chatLimits.js';
import { planName, resetWords } from './resetNotification.js';
import { formatIn } from '../../lib/time.js';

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

function accessWords(agent: RoomParticipantSnapshot) {
  const mode = chosenMode(agent);
  return mode ? accessLook({ current: mode }).words : 'Access unknown';
}

/** A saved backup applies to future stops in this chat only. */
export function LimitBackup({ handover, disabled, onBackup }: {
  handover: HandoverOptions;
  disabled: boolean;
  onBackup: (id: string | null) => void;
}) {
  const { severalKinds, backups, backup } = handover;
  return (
    <section aria-label="When a limit stops an agent" className="space-y-1.5 border-t border-border pt-3 text-xs">
      <p className="font-semibold">When a limit stops an agent</p>
      {!severalKinds && !backup && <p className="text-muted-foreground">Add a different AI to this chat to choose a backup.</p>}
      {(severalKinds || backup) && (
        <>
          <p className="text-muted-foreground">In this chat only, the backup automatically gets the request and attachments. It uses its own access setting.</p>
          <div className="flex flex-wrap gap-1">
            <Button type="button" size="sm" variant={!backup ? 'secondary' : 'outline'} aria-pressed={!backup}
              disabled={disabled} onClick={() => onBackup(null)}>{!backup && <Check aria-hidden="true" />}Wait</Button>
            {backups.map((agent) => (
              <Button key={agent.id} type="button" size="sm" className="max-w-full" aria-pressed={agent === backup}
                variant={agent === backup ? 'secondary' : 'outline'} disabled={disabled} onClick={() => onBackup(agent.id)}>
                {agent === backup && <Check aria-hidden="true" />}
                <AgentSign agent={agent.agent} />
                <span className="truncate">{agent.alias}</span>
                <span className="font-normal text-muted-foreground">{accessWords(agent)}</span>
              </Button>
            ))}
          </div>
          {backup && !backups.includes(backup) && <p className="text-state-needs">{backup.alias} is unavailable right now.</p>}
          {!backup && !backups.length && <p className="text-muted-foreground">No backup is ready right now.</p>}
        </>
      )}
    </section>
  );
}

interface ResetProps {
  candidate: RoomParticipantSnapshot | null;
  now: number;
  participants: readonly RoomParticipantSnapshot[];
  focusedId: string | null;
  plan: ConversationLimitResume | undefined;
  queued: number;
  busy: boolean;
  disabled: boolean;
  act: (body: Record<string, unknown>) => void;
}

/** A one-time handover works even when the agent has no known reset time. */
export function LimitResume({ handover, onHandover, ...props }: ResetProps & {
  handover: HandoverOptions;
  onHandover: (from: string, to: string) => void;
}) {
  const from = props.busy ? undefined : handover.from;
  const only = handover.destinations.length === 1 ? handover.destinations[0] : undefined;
  const explain = (to: RoomParticipantSnapshot) => `Hand over once. Send ${from?.alias}’s request, available attachments and changed file names to ${to.alias}. ${to.alias} gets the next messages too.${props.plan ? ' This replaces the reset plan.' : ''}`;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 empty:hidden">
      <ResetActions {...props} />
      {from && only && (
        <Button type="button" variant="ghost" size="sm" disabled={props.disabled}
          aria-label={`Let ${only.alias} continue`} className="max-w-full text-primary" title={explain(only)}
          onClick={() => onHandover(from.id, only.id)}>
          <AgentSign agent={only.agent} />
          <span className="truncate">Let {only.alias} continue</span>
          <span className="font-normal text-muted-foreground">{accessWords(only)}</span>
        </Button>
      )}
      {from && handover.destinations.length > 1 && (
        <Menu>
          <MenuTrigger disabled={props.disabled} render={<Button type="button" variant="ghost" size="sm" className="text-primary" />}>
            <ArrowRightLeft aria-hidden="true" />Hand over
          </MenuTrigger>
          <MenuPopup side="top" align="end">
            {handover.destinations.map((to) => (
              <MenuItem key={to.id} title={explain(to)} onClick={() => onHandover(from.id, to.id)}>
                <AgentSign agent={to.agent} />
                <span className="flex-1">Let {to.alias} continue</span>
                <span className="text-xs text-muted-foreground">{accessWords(to)}</span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
      {from && !handover.destinations.length && (
        <span className="text-xs text-muted-foreground">Add a different AI with usage left to continue now.</span>
      )}
    </div>
  );
}

function ResetActions({ participants, focusedId, plan, queued, busy, disabled, act, candidate, now }: ResetProps) {
  const told = resetWords(plan, planName(plan, participants));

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

  if (!candidate) return null;
  const choose = (then: 'continue' | 'notify') => act({ action: 'limit-resume', participantId: candidate.id, then });
  return (
    <div data-limit-resume="offer" className="mr-auto flex min-w-0 items-center gap-1">
      <Button type="button" size="sm" variant="ghost" disabled={disabled} className="text-primary" onClick={() => choose('continue')}
        title={`${candidate.alias} goes on by itself when the limit resets, while the app is open`}>
        <Clock aria-hidden="true" />
        <span className="truncate">{candidate.id === focusedId ? 'Continue at reset' : `Continue ${candidate.alias} at reset`}</span>
      </Button>
      <IconButton type="button" size="sm" label="Only tell me at the reset" icon={<Bell className="size-3.5" aria-hidden="true" />} disabled={disabled}
        onClick={() => {
          if (typeof Notification !== 'undefined' && Notification.permission === 'default') void Notification.requestPermission();
          choose('notify');
        }} />
    </div>
  );
}
