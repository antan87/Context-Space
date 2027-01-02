import { ArrowRight } from 'lucide-react';
import { useEffect, useEffectEvent, useId, type ReactNode, type RefObject } from 'react';
import type { ChatAgentInfo } from '../../../../../src/agent/conversation-types.js';
import { Button, Composer } from '../../../design/index.js';
import { AgentSign } from '../../../components/sessions/AgentSign.js';
import { Late } from '../../../components/Late.js';
import { AttachedFiles } from '../MessageFiles.js';
import type { useConversationAgents } from '../useConversationAgents.js';
import type { MessageDraft } from './useMessageDraft.js';

function settingLabels(agent: ChatAgentInfo): string {
  const values = (['model', 'effort'] as const).map(key => {
    const value = agent.preferred?.[key];
    if (!value) return undefined;
    const catalog = agent[key];
    if (!catalog) return value;
    return catalog.options.find(option => option.value === value)?.label ?? 'Saved ' + key + ' unavailable';
  });
  return values.filter(Boolean).join(' · ') || 'Choose a model in chat';
}

/** Chooses the agent for a new chat, with the question the person already has for it. */
export function AgentPicker({ workspaceId, agents, draft, showQuestion, composer, startsLater, connecting, onStart, onCheckAgain, children }: {
  workspaceId: string;
  agents: ReturnType<typeof useConversationAgents>;
  draft: MessageDraft;
  showQuestion: boolean;
  composer: RefObject<HTMLTextAreaElement | null>;
  /** An agent can be started, but not at this moment. */
  startsLater: boolean;
  /** Only until the server answers, which is too short to dim the agents for. */
  connecting: boolean;
  onStart: (agent: ChatAgentInfo) => void;
  onCheckAgain: () => void;
  /** What else waits here: unsent drafts, and the way back. */
  children: ReactNode;
}) {
  const questionId = useId();
  const hintId = useId();
  const detailsId = useId();
  // The sidebar may still have the list from before the last model change.
  const refreshPreferences = useEffectEvent(() => {
    if (agents.data && !agents.isFetching && !agents.isError) void agents.refetch();
  });
  useEffect(() => { refreshPreferences(); }, [workspaceId]);
  const ordered = agents.data?.slice().sort((a, b) => Number(Boolean(b.suggested)) - Number(Boolean(a.suggested)));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
      <div className="mx-auto max-w-lg space-y-4">
        <h3 className="text-sm font-semibold">Choose an agent</h3>
        {showQuestion && (
          <div className="space-y-1.5">
            <label htmlFor={questionId} className="block text-xs font-medium text-muted-foreground">Your question</label>
            <Composer id={questionId} ref={composer} value={draft.text} onChange={draft.edit}
              data-conversation-composer="" aria-label="Draft for a new conversation" aria-describedby={hintId}
              placeholder="Your unsent question" rows={3} className="min-h-24" onPaste={draft.paste} />
            <AttachedFiles workspaceId={workspaceId} files={draft.files} uploads={draft.uploads} onRemove={draft.detach} />
            <p id={hintId} className="text-xs text-muted-foreground">
              Pick an agent to start. Your question goes into the message box; nothing is sent yet.
            </p>
          </div>
        )}
        {agents.isError && !agents.isFetching && (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">Could not load agents.</p>
            <Button type="button" size="sm" variant="outline" data-conversation-agent="" onClick={onCheckAgain}>Retry</Button>
          </div>
        )}
        {agents.isFetching && !agents.data && <Late><p role="status" className="text-sm text-muted-foreground">Checking installed agents…</p></Late>}
        {!agents.isError && ordered && <div className="grid gap-2" role="group" aria-label="Agent">
          {ordered.map((agent) => {
            const { id, name, installed, problem, recoveryCommand, permissionNote } = agent;
            return (
              <div key={id}>
                <Button type="button" variant="outline" data-conversation-agent="" aria-label={`Start ${name} conversation`}
                  aria-describedby={`${detailsId}-${id}`}
                  className={`h-auto min-h-12 w-full justify-start gap-3 rounded-card px-3 py-2 text-left shadow-none ${!installed ? 'disabled:opacity-100' : connecting ? '' : 'aria-disabled:cursor-default aria-disabled:opacity-40'}`}
                  disabled={!installed}
                  // Only for a moment, as when the connection drops: `disabled` would take the keyboard off the button for good.
                  aria-disabled={startsLater || undefined}
                  onClick={() => { if (!startsLater) onStart(agent); }}>
                  <AgentSign agent={id} size="lg" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{name}</span>
                    <span id={`${detailsId}-${id}`} className="block whitespace-normal text-xs font-normal text-muted-foreground">
                      {installed && <span className="block">
                        {agent.suggested === 'last' && 'Last used · '}
                        {agent.suggested === 'default' && 'Default · '}
                        {settingLabels(agent)}
                      </span>}
                      {!installed && problem && <span className="block">{problem}</span>}
                      {!installed && recoveryCommand && <code className="block whitespace-pre-wrap break-words">{recoveryCommand}</code>}
                      {installed && permissionNote && <span className="block">{permissionNote}</span>}
                    </span>
                  </span>
                  {installed && <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                </Button>
                {!installed && <Button type="button" size="sm" variant="ghost" disabled={agents.isFetching} onClick={onCheckAgain}>Check again</Button>}
              </div>
            );
          })}
        </div>}
        {children}
      </div>
    </div>
  );
}
