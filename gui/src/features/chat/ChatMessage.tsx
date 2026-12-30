import { memo, type ReactNode } from 'react';
import type { ConversationFile } from '../../../../src/agent/conversation-types.js';
import { ChatMarkdown, type MarkdownDocumentLinks } from '../../components/ChatMarkdown.js';
import { Card } from '../../design/index.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';
import { MessageHandoffIcons } from './AgentMessageHandoffs.js';
import { harnessLook, PLAIN_SIGN } from '../../harnesses/catalogue.js';
import { MessageTime } from './MessageTime.js';
import { MessageFiles } from './MessageFiles.js';
import type { MessageHandoff } from './messageHandoff.js';

export interface ChatMessageProps extends MessageHandoff {
  kind: 'user' | 'agent';
  text: string;
  files?: ConversationFile[];
  workspaceId: string;
  /** Who wrote it. */
  agent: string;
  label: string;
  modelLabel?: string | null;
  targetLabel?: string | null;
  turnMode?: string | null;
  /** When it was written (ms); none when that is not known. */
  at?: number;
  /** The agent that wrote it is no longer in the chat. */
  left: boolean;
  /** Several agents write in this chat, so each message shows whose it is. */
  several: boolean;
  /** It came while the person was looking. */
  arrive: boolean;
  links: MarkdownDocumentLinks;
  renderAfterParagraph: (hrefs: string[]) => ReactNode;
}

/**
 * One message in the chat. A chat has up to thousands, and the pane around them runs again at every key press in the message
 * box and every change of the address, so a message is drawn again only when something it shows changed. Give it plain
 * text and numbers, and functions that stay the same (useSteadyCallback): the server sends the same message as a new object.
 */
export const ChatMessage = memo(function ChatMessage({
  kind, text, files, workspaceId, agent, label, modelLabel, targetLabel, turnMode, at, left, several, arrive, links, renderAfterParagraph,
  authorId, authorAlias, peerId, peerAlias, canDismiss, disabled, onPrefillReview, onDismiss,
}: ChatMessageProps) {
  const reply = kind === 'agent' && several;
  const rise = arrive ? 'motion-safe:animate-rise' : '';
  const content = (
    <>
      {kind === 'user' ? (
        <p className="mb-1 flex flex-wrap items-center gap-1.5 text-xs font-semibold">
          <span>You</span>
          {targetLabel && (
            <span className="font-normal text-muted-foreground">
              → {targetLabel}{turnMode && turnMode !== 'single' ? ` · ${turnMode}` : ''}
            </span>
          )}
          {at ? <span className="ml-auto"><MessageTime at={at} /></span> : null}
        </p>
      ) : (
        <div className={reply ? 'mb-2 flex items-center gap-2 border-b border-border/60 pb-1.5 text-xs' : 'mb-1 flex items-center gap-1.5 text-xs'}>
          <p className={reply ? 'flex min-w-0 items-center gap-2 font-semibold text-foreground' : 'flex min-w-0 items-center gap-1.5 font-semibold'}>
            <AgentSign agent={agent} size={reply ? 'md' : 'sm'} />
            <span className="truncate">{label}</span>
          </p>
          {reply && modelLabel && !left && (
            <span className="truncate font-normal text-muted-foreground">{modelLabel}</span>
          )}
          {turnMode === 'agent-to-agent' && targetLabel && (
            <span className="text-muted-foreground">→ {targetLabel}</span>
          )}
          {left && <span className="text-muted-foreground">· Left chat</span>}
          {at ? <MessageTime at={at} /> : null}
          {!left && (
            <MessageHandoffIcons authorId={authorId} authorAlias={authorAlias} authorLabel={label} peerId={peerId} peerAlias={peerAlias}
              canDismiss={canDismiss} disabled={disabled} onPrefillReview={onPrefillReview} onDismiss={onDismiss} />
          )}
        </div>
      )}
      {kind === 'agent'
        ? <ChatMarkdown content={text} links={links} onCard localPictures renderAfterParagraph={renderAfterParagraph} />
        : text.trim() && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{text}</p>}
      {files && <MessageFiles workspaceId={workspaceId} files={files} />}
    </>
  );
  return reply ? (
    <Card
      render={<article aria-label={label} />}
      className={`group rounded-card border-l-3 ${(harnessLook(agent) ?? PLAIN_SIGN).stripe} px-3.5 py-2.5 shadow-none ${rise}`}
    >
      {content}
    </Card>
  ) : (
    <article aria-label={kind === 'user' ? 'You' : label}
      className={`group ${kind === 'user'
        ? 'rounded-card rounded-br-sm bg-primary/[0.07] px-3 py-2 ring-1 ring-primary/10 dark:bg-primary/[0.14] dark:ring-primary/20'
        : 'px-1'} ${rise}`}>
      {content}
    </article>
  );
});
