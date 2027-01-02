import { Terminal } from 'lucide-react';
import type { ConversationSnapshot, RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { Button } from '../../../design/index.js';
import { useLaunchTerminal } from '../launchTerminal.js';
import type { RoomView } from './roomView.js';

/** An ended chat: go on with its agent, start another one, or take the session to a terminal. */
export function ChatEnd({ workspaceId, snapshot, room, disabled, connecting = false, onContinue, onContinueAll, onNew }: {
  workspaceId: string;
  snapshot: ConversationSnapshot;
  room: RoomView;
  disabled: boolean;
  /** True only while reconnecting, so action buttons stay unclickable without flashing dimmed. */
  connecting?: boolean;
  onContinue: (agent: RoomParticipantSnapshot) => void;
  onContinueAll?: (agents: readonly RoomParticipantSnapshot[]) => void;
  onNew: () => void;
}) {
  const launchTerminal = useLaunchTerminal();
  const { focused, canContinue, label } = room;
  const { resume } = snapshot;
  const endedAgents = room.participants.filter((participant) => participant.status === 'ended');
  const showContinueAll = Boolean(canContinue && endedAgents.length > 1 && onContinueAll);
  const hasHistory = snapshot.entries.some((entry) => entry.kind === 'user' || entry.kind === 'agent');
  const resendingAgents = endedAgents.filter((participant) => participant.contextScope !== 'fresh');
  const resendsFullHistory = resendingAgents.some((participant) => participant.contextScope === 'all');
  const showResendNote = Boolean(canContinue && focused && hasHistory && resendingAgents.length > 0);
  const quiet = connecting ? 'disabled:opacity-100' : undefined;
  return (
    <div className="space-y-2">
      <p role="status" className="text-sm text-muted-foreground">This conversation ended.</p>
      {showResendNote && (
        <p className="text-xs text-muted-foreground">
          {resendsFullHistory
            ? 'Continuing starts a fresh session and resends earlier messages, which may use extra tokens if the provider has to reread them.'
            : 'Continuing starts a fresh session and resends recent messages, which may use extra tokens if the provider has to reread them.'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {showContinueAll && (
          <Button type="button" size="sm" disabled={disabled} className={quiet} onClick={() => onContinueAll!(endedAgents)}>
            Continue all
          </Button>
        )}
        {canContinue && focused && (
          <Button type="button" size="sm" variant={showContinueAll ? 'outline' : undefined} disabled={disabled} className={quiet} onClick={() => onContinue(focused)}>
            Continue with {label}
          </Button>
        )}
        <Button type="button" size="sm" variant={canContinue ? 'outline' : undefined} disabled={disabled} className={quiet} onClick={onNew}>New conversation</Button>
        {resume && (
          <Button type="button" size="icon-sm" variant="outline" aria-label="Resume in terminal" title="Resume in terminal"
            onClick={() => launchTerminal.mutate({ workspaceId, assistant: snapshot.agent, sessionId: resume.sessionId })}>
            <Terminal className="size-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}
