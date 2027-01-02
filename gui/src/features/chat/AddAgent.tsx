import { ArrowLeft, UserPlus } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ChatAgentInfo, ConversationModel, RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import { Button, IconButton, Popover, PopoverPopup, PopoverTrigger, Tooltip, TooltipPopup, TooltipTrigger } from '../../design/index.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';
import { HarnessPopout, type JoinOptions } from './HarnessPopout.js';
import { useAgentOptions } from './useConversationAgents.js';

export const HARNESS_DRAG_TYPE = 'application/x-contextspace-harness';

export interface AddAgentProps {
  conversationPath: string;
  agents: readonly ChatAgentInfo[];
  entryCount: number;
  /** The agent whose form is open, also when it was dropped on the chat. */
  openAgentId: string | null;
  knownConfigByAgent?: Record<string, { model?: ConversationModel | null; effort?: ConversationModel | null }>;
  disabled: boolean;
  /** True only while reconnecting, so controls stay unclickable without flashing dimmed. */
  connecting?: boolean;
  onOpenChange: (agentId: string | null) => void;
  onJoin: (options: JoinOptions) => Promise<boolean>;
}

/** Which agent's form is open right now. It outlives the forms, so one that finishes late does not close another. */
function useOpenAgent(openAgentId: string | null): RefObject<string | null> {
  const openAgentRef = useRef<string | null>(openAgentId);
  useEffect(() => {
    openAgentRef.current = openAgentId;
  }, [openAgentId]);
  return openAgentRef;
}

function JoinForm({ conversationPath, agent, entryCount, openAgentRef, knownConfigByAgent, disabled, onOpenChange, onJoin }: AddAgentProps & {
  agent: ChatAgentInfo;
  openAgentRef: RefObject<string | null>;
}) {
  const options = useAgentOptions(conversationPath, agent);
  const known = knownConfigByAgent && Object.hasOwn(knownConfigByAgent, agent.id) ? knownConfigByAgent[agent.id] : undefined;
  return (
    <HarnessPopout
      agent={agent}
      entryCount={entryCount}
      hasHistory={entryCount > 0}
      knownModel={options.data ? options.data.model : known?.model ?? agent.model}
      knownEffort={options.data ? options.data.effort : known?.effort ?? agent.effort}
      preferred={options.data?.preferred ?? agent.preferred}
      loading={options.isFetching}
      loadFailed={options.isError}
      onRefresh={options.refreshOptions}
      disabled={disabled || options.isFetching}
      onJoin={async (options) => {
        const ok = await onJoin(options);
        if (ok && openAgentRef.current === agent.id) onOpenChange(null);
        return ok;
      }}
      onCancel={() => onOpenChange(null)}
    />
  );
}

/** The one button that brings another agent into the chat: a list by name, then the agent's form. */
export function AddAgentButton(props: AddAgentProps & { participants: readonly RoomParticipantSnapshot[] }) {
  const { agents, participants, openAgentId, disabled, connecting = false, onOpenChange } = props;
  const [listOpen, setListOpen] = useState(false);
  const openAgentRef = useOpenAgent(openAgentId);
  if (!agents.length) return null;
  const chosen = agents.find((agent) => agent.id === openAgentId);
  const setOpen = (open: boolean) => {
    setListOpen(open);
    if (!open) onOpenChange(null);
  };
  return (
    <Popover
      open={listOpen || Boolean(chosen)}
      onOpenChange={setOpen}
    >
      <PopoverTrigger
        render={
          <IconButton type="button" size="sm" label="Add an agent" disabled={disabled}
            className={connecting ? 'disabled:opacity-100' : undefined}
            icon={<UserPlus className="size-4" aria-hidden="true" />} />
        }
      />
      <PopoverPopup side="top" align="start">
        {chosen ? (
          <div className="space-y-1">
            <Button type="button" size="sm" variant="ghost" onClick={() => { setListOpen(true); onOpenChange(null); }}>
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              All agents
            </Button>
            <JoinForm key={chosen.id} {...props} agent={chosen} openAgentRef={openAgentRef} onOpenChange={() => setOpen(false)} />
          </div>
        ) : (
          <ul aria-label="Agents to add" className="w-72 max-w-[calc(100vw-32px)]">
            {agents.map((agent) => (
              <li key={agent.id}>
                <button
                  type="button"
                  data-harness-launcher={agent.id}
                  onClick={() => onOpenChange(agent.id)}
                  className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <AgentSign agent={agent.id} size="lg" className={agent.installed ? undefined : 'opacity-60'} />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{agent.name}</span>
                    {!agent.installed
                      ? <span className="block text-xs text-muted-foreground">Not installed</span>
                      : participants.some((participant) => participant.agent === agent.id)
                        && <span className="block text-xs text-muted-foreground">Already here. This adds another one.</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverPopup>
    </Popover>
  );
}

/** In a chat without agents: every agent side by side, to click or to drag into the chat. */
export function EmptyRoomLauncher(props: AddAgentProps) {
  const { agents, openAgentId, onOpenChange } = props;
  const openAgentRef = useOpenAgent(openAgentId);
  if (!agents.length) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-start justify-center gap-3 py-4" role="group" aria-label="Add an agent">
      {agents.map((agent) => (
        <Popover key={agent.id} open={openAgentId === agent.id} onOpenChange={(open) => onOpenChange(open ? agent.id : null)}>
          <Tooltip>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      draggable={agent.installed}
                      data-harness-launcher={agent.id}
                      aria-label={`Add ${agent.name}`}
                      onDragStart={(event) => {
                        event.dataTransfer.setData(HARNESS_DRAG_TYPE, agent.id);
                        event.dataTransfer.effectAllowed = 'copy';
                      }}
                      className={`flex min-w-20 flex-col items-center gap-1.5 rounded-card border border-border bg-card px-3 py-2.5 text-xs font-medium transition-colors hover:border-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${agent.installed ? 'cursor-pointer' : 'opacity-60'}`}
                    />
                  }
                >
                  <AgentSign agent={agent.id} size="lg" />
                  <span>{agent.name}</span>
                </PopoverTrigger>
              }
            />
            <TooltipPopup>Add {agent.name}</TooltipPopup>
          </Tooltip>
          <PopoverPopup side="bottom" align="start" className="p-3">
            <JoinForm {...props} agent={agent} openAgentRef={openAgentRef} />
          </PopoverPopup>
        </Popover>
      ))}
    </div>
  );
}
