import { useEffect, useRef, useState } from 'react';
import { Clock, CornerDownLeft, Paperclip, Pencil, Play, SendHorizontal, Trash2 } from 'lucide-react';
import { hasNextInQueue, type ConversationQueued, type RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import { Button, Composer, IconButton } from '../../design/index.js';
import { formatReset } from './chatLimits.js';
import { nameList } from './pane/messageTargets.js';

interface Props {
  queue: ConversationQueued[];
  participants: readonly RoomParticipantSnapshot[];
  now: number;
  paused: boolean;
  hold: string | null;
  /** A turn is running, so Send now has to stop it first. */
  working: boolean;
  /** Names of currently working agents in a multi-agent room. */
  workingNames?: readonly string[];
  /** The conversation ended: what waits can only go back to the message box. */
  ended: boolean;
  disabled: boolean;
  act: (body: Record<string, unknown>, after?: () => void) => void;
  /** Puts a message that can no longer be sent back into the message box; again only checks it is saved. */
  keep: (item: ConversationQueued, again: boolean) => 'saved' | 'unsaved' | 'refused';
}

/**
 * Messages written while the agent works. They go in order after each turn. Editing one or
 * confirming Send now holds the queue, so nothing is sent while someone is still deciding.
 */
export function QueuedMessages({ queue, participants, now, paused, hold, working, workingNames, ended, disabled, act, keep }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [revision, setRevision] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  // Messages already put back in the message box: a retried removal does not add them twice.
  const kept = useRef(new Set<string>());

  // A message that left the queue (sent or removed elsewhere) closes its editor here. The hold
  // itself can arrive after the request returns, so it does not decide.
  useEffect(() => {
    if (editing && !queue.some((item) => item.id === editing)) setEditing(null);
    if (confirming && !queue.some((item) => item.id === confirming)) setConfirming(null);
  }, [queue, editing, confirming]);

  if (!queue.length) return null;
  const held = hold !== null;
  const state = ended ? 'Not sent: the conversation ended' : paused || held ? 'Paused' : !hasNextInQueue(queue) ? 'Waits for a limit to reset'
      : working ? 'Will send in order after this turn' : 'Sending';
  const waitsFor = ({ waitsUntil, targetParticipantIds }: ConversationQueued) => {
    if (waitsUntil === undefined || ended) return null;
    const names = nameList(participants.filter(({ id }) => targetParticipantIds?.includes(id)));
    return `${names || 'Goes'} at ${formatReset(waitsUntil, now)}`;
  };

  // Cancel stays until the queue is really let go, so a failed request can be tried again.
  function release() {
    act({ action: 'queue-hold', queuedId: null }, () => {
      setEditing(null);
      setConfirming(null);
    });
  }
  // A hold nobody here is using (a reload mid-edit, a lost answer, another window) can be let go.
  const strayHold = held && !ended && editing === null && confirming === null;

  return (
    <section aria-label="Queued messages" className="mt-1 max-h-[24vh] overflow-auto overscroll-contain text-sm"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (editing || confirming)) {
          event.preventDefault();
          event.stopPropagation();
          release();
        }
      }}>
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <span role="status">{queue.length} queued · {state}</span>
        {strayHold && (
          <IconButton type="button" label="Let the queue go on" icon={<Play aria-hidden />} disabled={disabled} onClick={release} />
        )}
        {paused && !held && !ended && (
          <IconButton type="button" label="Resume queue" icon={<Play aria-hidden />} disabled={disabled}
            onClick={() => act({ action: 'queue-resume' })} />
        )}
      </div>
      <ol className="list-decimal pl-5 marker:text-xs marker:text-muted-foreground">
        {queue.map((item, index) => (
          <li key={item.id} className="py-1 [&+&]:border-t [&+&]:border-border">
            {editing === item.id ? (
              <div className="flex flex-col gap-1">
                <Composer rows={2} autoFocus value={revision} aria-label={`Edit queued message ${index + 1}`}
                  onChange={setRevision} className="min-h-12 resize-none text-sm" />
                <div className="flex justify-end gap-1">
                  <Button type="button" size="sm" variant="ghost" onClick={release}>Cancel</Button>
                  <Button type="button" size="sm" disabled={disabled || !(revision.trim() || item.files?.length)}
                    onClick={() => act({ action: 'queue-edit', queuedId: item.id, text: revision.trim() }, () => setEditing(null))}>Save</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-start gap-1">
                <span className="min-w-0 flex-[1_1_11em] whitespace-pre-wrap break-words">{item.text}
                  {waitsFor(item) && (
                    <span className="mt-0.5 flex items-center gap-1 text-xs tabular-nums text-state-needs">
                      <Clock className="size-3 shrink-0" aria-hidden />{waitsFor(item)}
                    </span>
                  )}
                  {item.files && (
                    <span className={`flex items-start gap-1 text-xs text-muted-foreground ${item.text ? 'mt-0.5' : ''}`}>
                      <Paperclip className="mt-0.5 size-3 shrink-0" aria-hidden />
                      <span className="min-w-0 break-words"><span className="sr-only">Attached: </span>{item.files.map((file) => file.name).join(', ')}</span>
                    </span>
                  )}
                </span>
                {confirming === item.id ? (
                  <span className="flex basis-full flex-wrap items-center justify-end gap-1">
                    <strong className="mr-auto text-xs font-medium">
                      {working
                        ? workingNames && workingNames.length > 0
                          ? `Stop ${workingNames.join(', ')} and send this instead?`
                          : 'Stop this turn and send this instead?'
                        : 'Turn finished. Send this first?'}
                    </strong>
                    <Button type="button" size="sm" variant="ghost" onClick={release}>Cancel</Button>
                    <Button type="button" size="sm" autoFocus disabled={disabled}
                      onClick={() => act({ action: 'queue-now', queuedId: item.id }, () => setConfirming(null))}>
                      {working ? 'Stop and send' : 'Send first'}
                    </Button>
                  </span>
                ) : ended ? (
                  <span className="flex shrink-0 gap-0.5">
                    <IconButton type="button" label="Back to the message box" icon={<CornerDownLeft aria-hidden />} disabled={disabled}
                      onClick={() => {
                        const again = kept.current.has(item.id);
                        const result = keep(item, again);
                        if (result === 'refused') return;
                        kept.current.add(item.id);
                        // The queued copy goes only once the message box is saved.
                        if (result === 'saved') act({ action: 'queue-remove', queuedId: item.id });
                      }} />
                    <IconButton type="button" label={`Remove queued message ${index + 1}`} icon={<Trash2 aria-hidden />} disabled={disabled}
                      onClick={() => act({ action: 'queue-remove', queuedId: item.id })} />
                  </span>
                ) : !held && (
                  <span className="flex shrink-0 gap-0.5">
                    <IconButton type="button" label={`Edit queued message ${index + 1}`} icon={<Pencil aria-hidden />} disabled={disabled}
                      onClick={() => {
                        setRevision(item.text);
                        act({ action: 'queue-hold', queuedId: item.id }, () => setEditing(item.id));
                      }} />
                    <IconButton type="button" label={`Remove queued message ${index + 1}`} icon={<Trash2 aria-hidden />} disabled={disabled}
                      onClick={() => act({ action: 'queue-remove', queuedId: item.id })} />
                    <IconButton type="button" label={working ? 'Send now (stops this turn)' : 'Send now'} icon={<SendHorizontal aria-hidden />} disabled={disabled}
                      onClick={() => {
                        if (!working) act({ action: 'queue-now', queuedId: item.id });
                        else act({ action: 'queue-hold', queuedId: item.id }, () => setConfirming(item.id));
                      }} />
                  </span>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
