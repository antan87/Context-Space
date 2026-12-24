import { Terminal } from 'lucide-react';
import type { ConversationSnapshot, RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { Button } from '../../../design/index.js';
import { useLaunchTerminal } from '../launchTerminal.js';
import type { RoomView } from './roomView.js';

/** An ended chat: go on with its agent, start another one, or take the session to a terminal. */
export function ChatEnd({ workspaceId, snapshot, room, disabled, onContinue, onNew }: {
  workspaceId: string;
  snapshot: ConversationSnapshot;
  room: RoomView;
  disabled: boolean;
  onContinue: (agent: RoomParticipantSnapshot) => void;
  onNew: () => void;
}) {
  const launchTerminal = useLaunchTerminal();
  const { focused, canContinue, label } = room;
  const { resume } = snapshot;
  return (
    <div className="space-y-2">
      <p role="status" className="text-sm text-muted-foreground">This conversation ended.</p>
      <div className="flex flex-wrap gap-2">
        {canContinue && focused && <Button type="button" size="sm" disabled={disabled} onClick={() => onContinue(focused)}>Continue with {label}</Button>}
        <Button type="button" size="sm" variant={canContinue ? 'outline' : undefined} disabled={disabled} onClick={onNew}>New conversation</Button>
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
