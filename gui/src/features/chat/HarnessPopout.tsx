import { useState } from 'react';
import type { ChatAgentInfo, RoomAgentRole, RoomContextScope } from '../../../../src/agent/conversation-types.js';
import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import {
  Button,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '../../design/index.js';

const CONTEXT_OPTIONS: { value: RoomContextScope; label: string }[] = [
  { value: 'short', label: 'Short' },
  { value: 'all', label: 'All' },
  { value: 'fresh', label: 'Fresh (0)' },
];

const ROLE_OPTIONS: { value: RoomAgentRole; label: string }[] = [
  { value: 'ordinary', label: 'Ordinary' },
  { value: 'builder', label: 'Builder' },
  { value: 'reviewer', label: 'Reviewer' },
  { value: 'architect', label: 'Architect' },
];

export function HarnessPopout({
  agent,
  entryCount,
  hasHistory,
  disabled,
  onJoin,
  onCancel,
}: {
  agent: ChatAgentInfo;
  entryCount: number;
  hasHistory: boolean;
  disabled: boolean;
  onJoin: (options: {
    agent: string;
    contextScope: RoomContextScope;
    role: RoomAgentRole;
    firstMessage?: string;
  }) => Promise<boolean> | void;
  onCancel: () => void;
}) {
  const [contextScope, setContextScope] = useState<RoomContextScope>('short');
  const [role, setRole] = useState<RoomAgentRole>('ordinary');
  const [firstMessage, setFirstMessage] = useState('');

  const trimmed = firstMessage.trim();
  const longThreadWarning = hasHistory && contextScope === 'all' && entryCount >= 12;

  return (
    <div className="w-72 max-w-[calc(100vw-32px)] space-y-3 p-1">
      <div className="space-y-0.5">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          <HarnessIcon harness={agent.id} className="size-4 shrink-0" />
          <span>{agent.name}</span>
        </p>
        {agent.installed ? (
          <p className="text-xs text-muted-foreground">
            {agent.permissionNote ?? 'Ready to join this conversation.'}
          </p>
        ) : (
          <div className="space-y-1 text-xs text-destructive">
            <p>{agent.problem ?? `${agent.name} is not installed.`}</p>
            {agent.recoveryCommand && <code className="block break-words text-muted-foreground">{agent.recoveryCommand}</code>}
          </div>
        )}
      </div>

      {hasHistory && (
        <div className="space-y-1.5">
          <span className="block text-xs font-medium text-muted-foreground">Share context</span>
          <div className="flex gap-1" role="group" aria-label="Share context">
            {CONTEXT_OPTIONS.map((option) => {
              const selected = contextScope === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setContextScope(option.value)}
                  className={`flex-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    selected
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border bg-card text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          {longThreadWarning && (
            <p className="text-xs text-state-needs">
              This thread has {entryCount} messages. Sharing All uses more of {agent.name}&apos;s context window.
            </p>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <label className="text-xs font-medium text-muted-foreground">Role</label>
        <Select value={role} onValueChange={(value) => { if (value !== null) setRole(value as RoomAgentRole); }}>
          <SelectTrigger aria-label="Role" variant="default" size="sm" className="h-7 w-40 text-xs">
            <SelectValue>{ROLE_OPTIONS.find((item) => item.value === role)?.label ?? 'Ordinary'}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {ROLE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>

      <div className="space-y-1">
        <Input
          value={firstMessage}
          onChange={(event) => setFirstMessage(event.target.value)}
          placeholder="Optional first message…"
          aria-label={`First message for ${agent.name}`}
          className="h-8 text-xs"
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (agent.installed && !disabled) {
              event.preventDefault();
              void onJoin({
                agent: agent.id,
                contextScope,
                role,
                ...(trimmed ? { firstMessage: trimmed } : {}),
              });
            }
          }}
        />
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button
          type="button"
          size="sm"
          disabled={!agent.installed || disabled}
          onClick={() => void onJoin({
            agent: agent.id,
            contextScope,
            role,
            ...(trimmed ? { firstMessage: trimmed } : {}),
          })}
        >
          {trimmed ? 'Bring in & send' : 'Bring into chat'}
        </Button>
      </div>
    </div>
  );
}
