import { useId, useRef, useState } from 'react';
import { permissionHeading, type ConversationPermission } from '../../../../src/agent/conversation-types.js';
import { Button } from '../../design/index.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';

const answerText = {
  denied: 'You said no. It did not run.',
  stopped: 'Stopped before you answered. It did not run.',
};

export function ConversationPermissionCard({ entry, agent, name, disabled, canLetEdit = false, changing = false, onAnswer }: {
  entry: ConversationPermission;
  agent: string;
  name: string;
  disabled: boolean;
  /** The agent asks first and can be set to edit without asking. */
  canLetEdit?: boolean;
  /** Another change of this agent's settings is on its way. */
  changing?: boolean;
  /** With `letEdit`, the agent also stops asking from its next answer on. */
  onAnswer: (decision: 'allow' | 'deny', letEdit?: boolean) => Promise<boolean>;
}) {
  const titleId = useId();
  const answering = useRef(false);
  const [pending, setPending] = useState(false);

  async function answer(decision: 'allow' | 'deny', andLetEdit?: boolean) {
    if (disabled || answering.current || entry.status !== 'waiting') return;
    answering.current = true;
    setPending(true);
    // Keep both buttons disabled until the stream shows the answer.
    if (!await onAnswer(decision, andLetEdit)) {
      answering.current = false;
      setPending(false);
    }
  }

  const forTurn = entry.scope === 'turn';
  const letEdit = canLetEdit && entry.operation === 'edit' && entry.allowOnce && !entry.unknown;
  const waitingText = entry.unknown
    ? `${name} didn't say exactly what it wants to do, so it can't be allowed here. You can tell ${name} what to do instead.`
    : entry.allowOnce ? (forTurn ? 'Only for the rest of this answer.' : 'Only this once.')
    : `${name} can't ask to be allowed just once, so nothing has run. You can tell ${name} what to do instead.`;
  const resultText = entry.status === 'allowed'
    ? (forTurn ? `Allowed until ${name} finishes this answer.` : 'Allowed once.')
    : entry.status === 'denied' || entry.status === 'stopped' ? answerText[entry.status] : entry.text;
  const command = entry.detailKind === 'command' ? entry.detail : entry.command;

  return (
    <article aria-labelledby={titleId} className="flex w-full flex-col rounded-card border border-border bg-card px-3.5 py-2 text-card-foreground">
      <h3 id={titleId} className="flex items-center gap-1.5 text-xs font-semibold">
        <AgentSign agent={agent} size="md" />
        <span>{permissionHeading(entry, name)}</span>
      </h3>
      {/* One block per line with a hanging indent: a wrapped value never starts at the left edge like a line of its own. */}
      {entry.detailKind !== 'command' && (
        <div data-testid="permission-detail" className="mt-2 text-sm [overflow-wrap:anywhere]">
          {entry.detail.split('\n').map((line, index) => <p key={index} className="whitespace-pre-wrap pl-4 -indent-4">{line}</p>)}
        </div>
      )}
      {command && <pre className="mt-2 whitespace-pre-wrap rounded-md bg-muted px-2 py-1.5 font-mono text-xs [overflow-wrap:anywhere]">{command}</pre>}
      {entry.status === 'waiting' ? (
        <>
          <p className="mt-2 text-xs text-muted-foreground">
            {letEdit ? `Allow it ${forTurn ? 'for this answer' : 'this once'}, or let ${name} edit: from its next answer it no longer asks.` : waitingText}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {entry.allowOnce && (
              <Button type="button" size="sm" variant="outline" disabled={disabled || pending} onClick={() => void answer('allow')}>
                {forTurn ? 'Allow for this answer' : 'Allow once'}
              </Button>
            )}
            {letEdit && (
              <Button type="button" size="sm" variant="outline" disabled={disabled || pending || changing} onClick={() => void answer('allow', true)}>
                Let {name} edit
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" disabled={disabled || pending} onClick={() => void answer('deny')}>Deny</Button>
          </div>
        </>
      ) : (
        <p role="status" className="mt-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {resultText}
        </p>
      )}
    </article>
  );
}
