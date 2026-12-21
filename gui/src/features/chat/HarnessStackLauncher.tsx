import { useEffect, useRef } from 'react';
import type { ChatAgentInfo, ConversationModel, RoomAgentRole, RoomContextScope } from '../../../../src/agent/conversation-types.js';
import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import { Popover, PopoverPopup, PopoverTrigger, Tooltip, TooltipPopup, TooltipTrigger } from '../../design/index.js';
import { HarnessPopout } from './HarnessPopout.js';

export const HARNESS_DRAG_TYPE = 'application/x-contextspace-harness';

export function HarnessStackLauncher({
  agents,
  entryCount,
  isEmptyRoom,
  openAgentId,
  knownConfigByAgent,
  disabled,
  onOpenChange,
  onJoin,
}: {
  agents: readonly ChatAgentInfo[];
  entryCount: number;
  isEmptyRoom: boolean;
  openAgentId: string | null;
  knownConfigByAgent?: Record<string, { model?: ConversationModel | null; effort?: ConversationModel | null }>;
  disabled: boolean;
  onOpenChange: (agentId: string | null) => void;
  onJoin: (options: {
    agent: string;
    contextScope: RoomContextScope;
    role: RoomAgentRole;
    model?: string;
    effort?: string;
    firstMessage?: string;
  }) => Promise<boolean>;
}) {
  const openAgentRef = useRef<string | null>(openAgentId);
  useEffect(() => {
    openAgentRef.current = openAgentId;
  }, [openAgentId]);

  if (!agents.length) return null;

  return (
    <div
      className={`flex shrink-0 items-center ${isEmptyRoom ? 'justify-center gap-3 py-4' : '-space-x-1.5'}`}
      role="group"
      aria-label="Add agent harness"
    >
      {agents.map((agent, index) => {
        const known = knownConfigByAgent && Object.hasOwn(knownConfigByAgent, agent.id)
          ? knownConfigByAgent[agent.id]
          : undefined;
        return (
        <Popover
          key={agent.id}
          open={openAgentId === agent.id}
          onOpenChange={(open) => onOpenChange(open ? agent.id : null)}
        >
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
                      className={`group relative flex items-center justify-center rounded-full border border-border bg-card transition-transform hover:z-20 hover:scale-105 focus-visible:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        isEmptyRoom
                          ? 'size-11'
                          : 'size-7'
                      } ${agent.installed ? 'cursor-pointer' : 'opacity-60'}`}
                    />
                  }
                >
                  <span
                    style={isEmptyRoom ? { animationDelay: `${index * 120}ms` } : undefined}
                    className={isEmptyRoom ? 'inline-flex motion-safe:animate-bounce group-hover:animate-none group-focus-visible:animate-none' : 'inline-flex'}
                  >
                    <HarnessIcon harness={agent.id} className={isEmptyRoom ? 'size-5' : 'size-3.5'} />
                  </span>
                </PopoverTrigger>
              }
            />
            <TooltipPopup>Add {agent.name}</TooltipPopup>
          </Tooltip>
          <PopoverPopup side={isEmptyRoom ? 'bottom' : 'top'} align="start" className="p-3">
            <HarnessPopout
              agent={agent}
              entryCount={entryCount}
              hasHistory={entryCount > 0}
              knownModel={known ? (known.model ?? null) : (agent.model ?? null)}
              knownEffort={known ? (known.effort ?? null) : (agent.effort ?? null)}
              disabled={disabled}
              onJoin={async (options) => {
                const submittedAgent = agent.id;
                const ok = await onJoin(options);
                if (ok && openAgentRef.current === submittedAgent) onOpenChange(null);
                return ok;
              }}
              onCancel={() => onOpenChange(null)}
            />
          </PopoverPopup>
        </Popover>
        );
      })}
    </div>
  );
}
