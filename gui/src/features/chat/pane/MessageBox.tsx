import { ArrowUp, Clock, Square } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { Composer, IconButton } from '../../../design/index.js';
import { AddAgentButton, type AddAgentProps } from '../AddAgent.js';
import { AttachButton, AttachedFiles } from '../MessageFiles.js';
import { AgentSettings } from './AgentSettings.js';
import { nameList, type messageAvailability, type Recipients } from './messageTargets.js';
import { formatReset } from '../chatLimits.js';
import type { RoomView } from './roomView.js';
import type { ConversationActions } from './useConversationActions.js';
import type { MessageDraft } from './useMessageDraft.js';

/** The message being written, with the settings of the agent it is for, and Send, Queue and Stop. */
export function MessageBox({ workspaceId, room, recipients, draft, availability, openAvailability, connected, connecting = false, archived = false, canAttach, actions, launcher, composer, describedBy, agents, tools, now }: {
  workspaceId: string;
  room: RoomView;
  recipients: Recipients;
  draft: MessageDraft;
  availability: ReturnType<typeof messageAvailability>;
  /** Availability once connected, used only to avoid dimming actionable controls during reconnect. */
  openAvailability?: ReturnType<typeof messageAvailability>;
  connected: boolean;
  connecting?: boolean;
  archived?: boolean;
  canAttach: boolean;
  actions: ConversationActions;
  launcher: AddAgentProps;
  composer: RefObject<HTMLTextAreaElement | null>;
  describedBy: string | undefined;
  /** The agents of the chat, and who of them gets the message. */
  agents: ReactNode;
  /** What the agent in focus can use. */
  tools: ReactNode;
  now: number;
}) {
  const { pending, changingIds } = actions;
  const { targets, leftOut } = recipients;
  const isEveryone = targets.length > 1 && targets.length === room.live.length && !leftOut.length;
  const { canSend, canQueue, waits, afterReset, sendsAt } = availability;
  const { focused, stopTarget, empty } = room;
  const disabled = !connected || pending;
  const quietConnect = Boolean(connecting) && !pending;
  const quietQueue = quietConnect && Boolean(openAvailability?.canQueue) && draft.hasMessage;
  const quietSend = quietConnect && Boolean(openAvailability && (openAvailability.canSend || (openAvailability.afterReset && openAvailability.canQueue))) && draft.hasMessage && !empty;
  const several = room.participants.length > 1;
  return (
    <div className="@container rounded-card border border-border bg-background px-2 py-1">
      <AttachedFiles workspaceId={workspaceId} files={draft.files} uploads={draft.uploads} onRemove={draft.detach} />
      <Composer ref={composer} value={draft.text} onChange={draft.edit} onPaste={draft.paste}
        data-conversation-composer="" aria-label="Message"
        placeholder={empty ? 'Bring in an agent to send a message' : isEveryone ? 'Write to all agents' : `Write to ${nameList(targets) || room.label}`}
        aria-describedby={describedBy}
        rows={2} className="min-h-12 resize-none border-0 px-2 py-1.5 focus-visible:ring-2 focus-visible:ring-ring"
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          if (!(canSend || canQueue) || pending || !draft.hasMessage || empty) return;
          event.currentTarget.form?.requestSubmit();
        }} />
      <div className="flex flex-wrap items-center justify-end gap-1.5 pb-1">
        <div className="mr-auto flex min-w-0 max-w-full flex-wrap items-center gap-1">
          <AttachButton disabled={!canAttach || empty} connecting={Boolean(connecting) && !archived && !empty} onFiles={draft.attach} />
          {!empty && <AddAgentButton {...launcher} participants={room.participants} />}
          {!empty && <span className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />}
          {agents}
          {focused?.status === 'starting' && !focused.model && <span className="px-2 text-xs text-muted-foreground">Starting {room.label}…</span>}
          {focused && !several && <AgentSettings agent={focused} disabled={changingIds.has(focused.id) || disabled} connecting={quietConnect && !changingIds.has(focused.id)} onChange={actions.changeConfig} />}
        </div>
        {tools}
        {!empty && stopTarget && (
          <IconButton type="button" size="sm" variant="outline" label={room.several ? `Stop ${stopTarget.participant.alias}` : 'Stop'}
            icon={<Square className="size-3.5" aria-hidden="true" />}
            disabled={!connected || actions.stopPending || !stopTarget.canStop}
            className={connecting && !actions.stopPending && stopTarget.canStop ? 'disabled:opacity-100' : undefined}
            onClick={() => void actions.stop(stopTarget.participant.id, stopTarget.turnId)} />
        )}
        {!empty && !canSend && (canQueue || waits) && (!afterReset || waits) ? (
          <IconButton type="submit" size="sm" variant="outline" label={sendsAt === null ? 'Queue' : `Send at ${formatReset(sendsAt, now)}`} icon={<Clock className="size-3.5" aria-hidden="true" />}
            disabled={!canQueue || pending || !draft.hasMessage}
            className={quietQueue ? 'disabled:opacity-100' : undefined} />
        ) : (
          <IconButton type="submit" size="sm" variant="outline" label="Send" icon={<ArrowUp className="size-4" aria-hidden="true" />}
            disabled={!(canSend || (afterReset && canQueue)) || pending || !draft.hasMessage || empty}
            className={`border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground${quietSend ? ' disabled:opacity-100' : ''}`} />
        )}
      </div>
    </div>
  );
}
