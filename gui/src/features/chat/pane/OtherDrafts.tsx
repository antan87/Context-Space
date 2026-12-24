import { DraftRecovery } from '../../../components/DraftRecovery.js';
import { Button } from '../../../design/index.js';
import type { ConversationFile } from '../../../../../src/agent/conversation-types.js';
import type { MessageDraft } from './useMessageDraft.js';

const attached = (files: readonly ConversationFile[]) => `Attached: ${files.map((file) => file.name).join(', ')}`;

/** Unsent messages of chats that are gone. An ended chat shows its own among them, opened. */
export function OtherDrafts({ draft, ended, canUse }: { draft: MessageDraft; ended: boolean; canUse: boolean }) {
  return draft.others(ended).map((other) => (
    <details key={JSON.stringify([other.source, other.id])} className="rounded-card border border-border px-3 py-2 text-sm" open={ended}>
      <summary>{other.recipient ? `Unsent draft for ${other.recipient}` : 'Unsent question'}{draft.isLegacy(other) ? ' (earlier workspace)' : ''}</summary>
      <p className="mt-2 whitespace-pre-wrap break-words">{other.text}</p>
      {other.files && <p className="mt-1 break-words text-xs text-muted-foreground">{attached(other.files)}</p>}
      {canUse && <Button type="button" size="sm" variant="outline" onClick={() => draft.use(other)}>Use in this conversation</Button>}
    </details>
  ));
}

/** Messages the app kept when it could not tell which version was the last. */
export function EarlierDrafts({ draft }: { draft: MessageDraft }) {
  return draft.earlier.map(({ id, value }) => (
    <DraftRecovery key={id} label="Your earlier unsent message" text={[value.text, value.files && attached(value.files)].filter(Boolean).join('\n')}
      restoreBlocked={draft.started ? 'Clear the message box to restore the earlier draft' : undefined}
      restore={() => draft.restore(id, value)}
      discard={() => draft.discard(id, value)}
      copyError="Could not copy the message." />
  ));
}
