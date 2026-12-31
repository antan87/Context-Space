import { Fragment, memo, type ReactNode } from 'react';
import {
  agentAccess, joinFiles, type ConversationFile, type ConversationSnapshot,
} from '../../../../../src/agent/conversation-types.js';
import type { StepWait } from '../../../../../src/shared/step-wait.js';
import type { MarkdownDocumentLinks } from '../../../components/ChatMarkdown.js';
import { needsSurface } from '../../../design/index.js';
import { AgentSign } from '../../../components/sessions/AgentSign.js';
import { ChatMessage } from '../ChatMessage.js';
import type { MadeFile } from '../chatFiles.js';
import type { ChatItem, TurnWork } from '../chatWork.js';
import { ConversationPermissionCard } from '../ConversationPermissionCard.js';
import { ConversationQuestionCard } from '../ConversationQuestionCard.js';
import { ConversationSignInCard } from '../ConversationSignInCard.js';
import { MessageTime } from '../MessageTime.js';
import { MadeFiles, MessageFiles } from '../MessageFiles.js';
import { messageHandoff } from '../messageHandoff.js';
import { StepsLine } from '../StepsLine.js';
import type { RoomView } from './roomView.js';
import type { ConversationActions } from './useConversationActions.js';

export interface MessageEntriesProps {
  workspaceId: string;
  snapshot: ConversationSnapshot;
  room: RoomView;
  items: ChatItem[];
  /** Items before this one are not drawn yet. */
  from: number;
  /** Entries from here on came while the person was looking: they rise into place. */
  arrivedFrom: number;
  /** Pages, pictures and documents, by the step that made them or the reply that named them. */
  filesMade: ReadonlyMap<number, MadeFile[]>;
  /** Turns that get a line under their last words. */
  turns: readonly TurnWork[];
  openTurnKey: string | undefined;
  /** The chat is connected. */
  open: boolean;
  changingIds: ReadonlySet<string>;
  handoffDisabled: boolean;
  links: MarkdownDocumentLinks;
  renderAfterParagraph: (hrefs: string[]) => ReactNode;
  renderChecks: (wait: StepWait) => ReactNode;
  onOpenFile: (path: string) => void;
  onOpenInBrowser?: (url: string, title?: string) => void;
  onToggleSteps: (turn: TurnWork) => void;
  onPermission: ConversationActions['answerPermission'];
  onQuestion: ConversationActions['answerQuestion'];
  onSignIn: ConversationActions['answerSignIn'];
  onPrefillReview: (peerId: string, peerAlias: string, authorLabel: string) => void;
  onDismiss: (participantId: string) => void;
}

/**
 * Everything that was said and done in the chat, in order. The pane around it runs again at every key press in the message
 * box; this list runs again only when one of its parts changed. So give it functions that stay the same (useSteadyCallback).
 */
export const MessageEntries = memo(function MessageEntries(props: MessageEntriesProps) {
  const { workspaceId, room, items, from, filesMade, turns, openTurnKey } = props;

  const turnLines = (first: number, last = first) => turns
    .filter((turn) => turn.lastIndex >= first && turn.lastIndex <= last)
    .map((turn) => (
      <StepsLine key={turn.key} turn={turn} name={room.several ? turn.agentLabel : undefined}
        open={turn.key === openTurnKey} onToggle={() => props.onToggleSteps(turn)} renderChecks={props.renderChecks} />
    ));

  return items.slice(from).map((item) => {
    if (item.type === 'work') {
      const last = item.index + item.steps.length - 1;
      const made = item.steps.flatMap((_, offset) => filesMade.get(item.index + offset) ?? []);
      const pictures = item.steps.reduce<ConversationFile[]>((all, step) => joinFiles(all, step.files), []);
      return (
        <Fragment key={item.key}>
          {/* The steps themselves are in the turn's one line; what they made stays where it was made. */}
          {pictures.length > 0 && <MessageFiles workspaceId={workspaceId} files={pictures} />}
          {made.length > 0 && <MadeFiles workspaceId={workspaceId} files={made} onOpen={props.onOpenFile} onOpenInBrowser={props.onOpenInBrowser} />}
          {turnLines(item.index, last)}
        </Fragment>
      );
    }
    const { entry, index } = item;
    const asks = entry.kind === 'permission' || entry.kind === 'question' || entry.kind === 'sign-in';
    return (
      <Fragment key={asks ? entry.requestId : index}>
        <Entry {...props} item={item} />
        {filesMade.has(index) && <MadeFiles workspaceId={workspaceId} files={filesMade.get(index)!} onOpen={props.onOpenFile} onOpenInBrowser={props.onOpenInBrowser} />}
        {turnLines(index)}
      </Fragment>
    );
  });
});

/** One message, or one card that asks the person something. */
function Entry({ workspaceId, snapshot, room, item, arrivedFrom, open, changingIds, handoffDisabled, links, renderAfterParagraph,
  onPermission, onQuestion, onSignIn, onPrefillReview, onDismiss }: MessageEntriesProps & { item: Extract<ChatItem, { type: 'entry' }> }) {
  const { entry, index } = item;
  const meta = snapshot.room?.entryMeta[index];
  const owner = meta?.participantId ? room.participants.find(({ id }) => id === meta.participantId) : undefined;
  const agent = meta?.authorHarness ?? owner?.agent ?? snapshot.agent;
  const label = meta?.authorLabel || owner?.alias || room.name;
  const status = owner ? owner.status : snapshot.status;
  const arrives = index >= arrivedFrom;
  const writtenAt = meta?.replayed ? undefined : meta?.createdAt;
  const rise = arrives ? 'motion-safe:animate-rise' : '';
  switch (entry.kind) {
    case 'permission':
    case 'question': {
      // A helper can still ask after the answer of the agent that started it.
      const canAnswer = open && (status === 'working' || (Boolean(entry.childSessionId) && status === 'ready'));
      if (entry.kind === 'question') return (
        <ConversationQuestionCard entry={entry} agent={agent} name={label} disabled={!canAnswer}
          onAnswer={(decision, content) => onQuestion(entry.requestId, decision, content)} />
      );
      return (
        <ConversationPermissionCard entry={entry} agent={agent} name={label} disabled={!canAnswer}
          canLetEdit={Boolean(owner?.accessModes?.edits && !owner.nextMode && agentAccess(owner.mode) === 'asks')}
          changing={Boolean(owner && changingIds.has(owner.id))}
          onAnswer={(decision, letEdit) => onPermission(entry.requestId, decision, letEdit ? owner?.id : undefined)} />
      );
    }
    case 'sign-in': return (
      <ConversationSignInCard entry={entry} agent={agent} name={label} disabled={!open || status === 'ended'}
        onAnswer={(decision) => onSignIn(entry.requestId, decision)} />
    );
    case 'notice': return room.several && meta?.authorHarness ? (
      <div className={`${needsSurface()} px-3 py-2 text-xs text-muted-foreground ${rise}`}>
        <div className="flex items-start gap-2">
          <AgentSign agent={agent} />
          <p className="min-w-0 flex-1 break-words">{entry.text}</p>
          {writtenAt ? <MessageTime at={writtenAt} /> : null}
        </div>
      </div>
    ) : (
      <div className={`flex items-baseline justify-between gap-3 text-sm text-muted-foreground ${rise}`}>
        <p className="min-w-0 break-words">{entry.text}</p>
        {writtenAt ? <span className="text-xs"><MessageTime at={writtenAt} /></span> : null}
      </div>
    );
    default: return (
      <ChatMessage kind={entry.kind} text={entry.text} files={entry.files} workspaceId={workspaceId}
        agent={agent} label={label} modelLabel={meta?.authorModelLabel} targetLabel={meta?.targetLabel} turnMode={meta?.turnModeLabel}
        at={writtenAt} left={Boolean(meta?.participantId && room.leftIds.has(meta.participantId))} several={room.several} arrive={arrives}
        links={links} renderAfterParagraph={renderAfterParagraph}
        {...messageHandoff(meta?.participantId, room.participants)} disabled={handoffDisabled} onPrefillReview={onPrefillReview} onDismiss={onDismiss} />
    );
  }
}
