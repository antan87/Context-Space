import { ArrowUp, Clock, Square } from 'lucide-react';
import type { RefObject } from 'react';
import { Composer, IconButton } from '../../../design/index.js';
import { AddAgentButton, type AddAgentProps } from '../AddAgent.js';
import { AgentSign } from '../AgentSign.js';
import { AttachButton, AttachedFiles } from '../MessageFiles.js';
import { AgentSettings } from './AgentSettings.js';
import { AgentTalkMenu } from './AgentTalkMenu.js';
import type { messageAvailability } from './messageTargets.js';
import type { RoomView } from './roomView.js';
import type { ConversationActions } from './useConversationActions.js';
import type { MessageDraft } from './useMessageDraft.js';

/** The message being written, with the settings of the agent it is for, and Send, Queue and Stop. */
export function MessageBox({ workspaceId, room, all, draft, availability, connected, canAttach, actions, launcher, composer, describedBy }: {
  workspaceId: string;
  room: RoomView;
  /** The message is for all agents. */
  all: boolean;
  draft: MessageDraft;
  availability: ReturnType<typeof messageAvailability>;
  connected: boolean;
  canAttach: boolean;
  actions: ConversationActions;
  launcher: AddAgentProps;
  composer: RefObject<HTMLTextAreaElement | null>;
  describedBy: string | undefined;
}) {
  const { act, pending, changingIds } = actions;
  const { canSend, canQueue, waits } = availability;
  const { focused, stopTarget, empty } = room;
  const disabled = !connected || pending;
  const several = room.participants.length > 1;
  return (
    <div className="rounded-card border border-border bg-background px-2 py-1">
      <AttachedFiles workspaceId={workspaceId} files={draft.files} uploads={draft.uploads} onRemove={draft.detach} />
      <Composer ref={composer} value={draft.text} onChange={draft.edit} onPaste={draft.paste}
        data-conversation-composer="" aria-label="Message"
        placeholder={empty ? 'Bring in an agent to send a message' : all ? 'Write to all agents' : `Write to ${room.label}`}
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
          <AttachButton disabled={!canAttach || empty} onFiles={draft.attach} />
          {!empty && <AddAgentButton {...launcher} participants={room.participants} />}
          {focused && several && (
            <span title={`Settings of ${room.label}`} className="ml-0.5 inline-flex border-l border-border pl-2">
              <AgentSign agent={focused.agent} />
            </span>
          )}
          {focused?.status === 'starting' && !focused.model && <span className="px-2 text-xs text-muted-foreground">Starting {room.label}…</span>}
          {focused && <AgentSettings agent={focused} disabled={changingIds.has(focused.id) || disabled} onChange={actions.changeConfig} />}
          {several && (
            <AgentTalkMenu mode={room.agentTalkMode} disabled={disabled}
              onChange={(agentTalkMode) => void act({ action: 'room-settings', agentTalkMode })} />
          )}
        </div>
        {!empty && stopTarget && (
          <IconButton type="button" size="sm" variant="outline" label={room.several ? `Stop ${stopTarget.participant.alias}` : 'Stop'}
            icon={<Square className="size-3.5" aria-hidden="true" />}
            disabled={!connected || actions.stopPending || !stopTarget.canStop}
            onClick={() => void actions.stop(stopTarget.participant.id, stopTarget.turnId)} />
        )}
        {!empty && !canSend && (canQueue || waits) ? (
          <IconButton type="submit" size="sm" variant="outline" label="Queue" icon={<Clock className="size-3.5" aria-hidden="true" />}
            disabled={!canQueue || pending || !draft.hasMessage} />
        ) : (
          <IconButton type="submit" size="sm" variant="outline" label="Send" icon={<ArrowUp className="size-4" aria-hidden="true" />}
            disabled={!canSend || pending || !draft.hasMessage || empty}
            className="border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground" />
        )}
      </div>
    </div>
  );
}
