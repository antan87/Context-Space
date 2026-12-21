import { Eye, Gauge, Pencil, UserMinus } from 'lucide-react';
import { useState } from 'react';
import type {
  PendingAgentHop,
  RoomExchangeState,
  RoomParticipantSnapshot,
} from '../../../../src/agent/conversation-types.js';
import { Button, IconButton, questionSurface } from '../../design/index.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { recipientLimitText, usageNow } from './chatLimits.js';

const LONG_MESSAGE_CHARS = 180;

function isLongHopMessage(message: string): boolean {
  return message.length > LONG_MESSAGE_CHARS || message.includes('\n');
}

function HopMessageText({
  hop,
  expanded,
  onToggle,
}: {
  hop: PendingAgentHop;
  expanded: boolean;
  onToggle: () => void;
}) {
  const long = isLongHopMessage(hop.message);
  if (!long) {
    return <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{hop.message}</p>;
  }
  const preview = hop.message.replace(/\s+/g, ' ').slice(0, LONG_MESSAGE_CHARS).trimEnd() + '…';
  return (
    <div className="mt-1 space-y-1">
      {expanded ? (
        <div className="max-h-40 overflow-y-auto overscroll-contain rounded-md border border-border bg-background/60 p-2 whitespace-pre-wrap break-words text-muted-foreground">
          {hop.message}
        </div>
      ) : (
        <p className="break-words text-muted-foreground">{preview}</p>
      )}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        {expanded ? 'Hide full message' : 'Show full message'}
      </Button>
    </div>
  );
}

/** Only when the agent a message is for is close to its account limit or has reached it. */
function RecipientLimit({ participants, recipientId, now }: {
  participants: readonly RoomParticipantSnapshot[];
  recipientId: string;
  now: number;
}) {
  const limit = recipientLimitText(participants, recipientId, now);
  if (!limit) return null;
  return (
    <p data-recipient-limit={limit.reached ? 'reached' : 'near'} className={`mt-1.5 flex items-start gap-1.5 font-medium ${limit.reached ? 'text-destructive' : 'text-state-needs'}`}>
      <Gauge className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span aria-hidden="true" className="min-w-0 break-words">{limit.text}</span>
      <span className="sr-only">{limit.spoken}</span>
    </p>
  );
}

export function PendingHopsBar({
  pendingHops,
  participants,
  activeExchange,
  disabled,
  onHopDecision,
  onContinue,
}: {
  pendingHops: readonly PendingAgentHop[];
  participants: readonly RoomParticipantSnapshot[];
  activeExchange: RoomExchangeState | null;
  disabled: boolean;
  onHopDecision: (hopId: string, decision: 'allow' | 'deny') => void;
  onContinue: () => void;
}) {
  const now = usageNow(useClockTick(), participants);
  const [expandedHops, setExpandedHops] = useState<ReadonlySet<string>>(() => new Set());
  const waitingAsk = pendingHops.filter((hop) => hop.status === 'waiting' && hop.reason !== 'hop-limit');
  const waitingPaused = pendingHops.filter((hop) => hop.status === 'waiting' && hop.reason === 'hop-limit');
  const showPausedBanner = Boolean(activeExchange?.paused || waitingPaused.length > 0);

  if (!waitingAsk.length && !showPausedBanner) return null;

  const toggleHop = (hopId: string) => {
    setExpandedHops((current) => {
      const next = new Set(current);
      if (!next.delete(hopId)) next.add(hopId);
      return next;
    });
  };

  return (
    <div
      role="region"
      aria-label="Pending agent handoffs"
      className="mb-2 max-h-[30vh] space-y-2 overflow-y-auto overscroll-contain"
    >
      <p className="sr-only" role="status" aria-live="polite">
        {waitingAsk.length > 0 ? `${waitingAsk.length} agent handoff${waitingAsk.length === 1 ? '' : 's'} waiting for approval.` : ''}
        {showPausedBanner ? ` Agent talk paused with ${waitingPaused.length} waiting.` : ''}
      </p>
      {waitingAsk.map((hop) => (
        <div key={hop.hopId} className={`rounded-card border border-border p-2.5 text-xs ${questionSurface()}`}>
          <p className="font-medium">
            {hop.fromLabel} → {hop.toLabel}
            {hop.offerBaton ? ' · offers Edit Baton' : ''}
          </p>
          <HopMessageText hop={hop} expanded={expandedHops.has(hop.hopId)} onToggle={() => toggleHop(hop.hopId)} />
          <RecipientLimit participants={participants} recipientId={hop.toParticipantId} now={now} />
          <div className="mt-2 flex items-center gap-2">
            <Button type="button" size="sm" disabled={disabled} onClick={() => onHopDecision(hop.hopId, 'allow')}>
              Allow once
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onHopDecision(hop.hopId, 'deny')}>
              Deny
            </Button>
          </div>
        </div>
      ))}

      {showPausedBanner && (
        <div
          role="status"
          className="space-y-2 rounded-card border border-border bg-card px-3 py-2 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Agent talk paused at {activeExchange?.hopsUsed ?? 0}/{activeExchange?.hopLimit ?? 3} hops
              {waitingPaused.length ? ` (${waitingPaused.length} waiting)` : ''}.
            </span>
            <Button type="button" size="sm" disabled={disabled} onClick={onContinue}>
              Continue (+3)
            </Button>
          </div>
          {waitingPaused.length > 0 && (
            <ul aria-label="Waiting agent messages" className="space-y-1.5 border-t border-border pt-2">
              {waitingPaused.map((hop) => (
                <li key={hop.hopId} className="rounded-md bg-muted/40 p-2">
                  <p className="font-medium">
                    {hop.fromLabel} → {hop.toLabel}
                    {hop.offerBaton ? ' · offers Edit Baton' : ''}
                  </p>
                  <HopMessageText hop={hop} expanded={expandedHops.has(hop.hopId)} onToggle={() => toggleHop(hop.hopId)} />
                  <RecipientLimit participants={participants} recipientId={hop.toParticipantId} now={now} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function MessageHandoffIcons({
  authorParticipantId,
  authorLabel,
  participants,
  writerParticipantId,
  primaryParticipantId,
  disabled,
  onPrefillReview,
  onPassBaton,
  onDismiss,
}: {
  authorParticipantId: string | undefined;
  authorLabel: string;
  participants: readonly RoomParticipantSnapshot[];
  writerParticipantId: string | null;
  primaryParticipantId: string | null;
  disabled: boolean;
  onPrefillReview: (peerId: string, peerAlias: string, authorLabel: string) => void;
  onPassBaton: (participantId: string) => void;
  onDismiss: (participantId: string) => void;
}) {
  if (!authorParticipantId || participants.length < 2) return null;
  const author = participants.find((participant) => participant.id === authorParticipantId);
  if (!author) return null;
  const peer = participants.find((participant) => participant.id !== authorParticipantId && participant.status !== 'ended');
  const canPassBaton = author.status === 'ready' && writerParticipantId !== author.id;
  const canDismiss = author.id !== primaryParticipantId;

  return (
    <div className="ml-auto flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
      {peer && (
        <IconButton
          type="button"
          size="xs"
          label={`Ask ${peer.alias} to review ${authorLabel}'s message`}
          icon={<Eye className="size-3" aria-hidden="true" />}
          disabled={disabled}
          onClick={() => onPrefillReview(peer.id, peer.alias, authorLabel)}
        />
      )}
      {canPassBaton && (
        <IconButton
          type="button"
          size="xs"
          label={`Pass Edit Baton to ${author.alias}`}
          icon={<Pencil className="size-3" aria-hidden="true" />}
          disabled={disabled}
          onClick={() => onPassBaton(author.id)}
        />
      )}
      {canDismiss && (
        <IconButton
          type="button"
          size="xs"
          label={`Dismiss ${author.alias} from chat`}
          icon={<UserMinus className="size-3" aria-hidden="true" />}
          disabled={disabled}
          onClick={() => onDismiss(author.id)}
        />
      )}
    </div>
  );
}
