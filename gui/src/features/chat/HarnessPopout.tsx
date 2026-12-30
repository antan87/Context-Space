import { useState } from 'react';
import type { ChatAgentInfo, ConversationModel, RoomAgentRole, RoomContextScope } from '../../../../src/agent/conversation-types.js';
import {
  Button,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '../../design/index.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';

export interface JoinOptions {
  agent: string;
  contextScope: RoomContextScope;
  role: RoomAgentRole;
  /** Whether the agent may edit without asking. The person can change it at any time in the header. */
  canEdit: boolean;
  model?: string;
  effort?: string;
  firstMessage?: string;
}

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

const EDIT_OPTIONS: { value: 'edit' | 'ask'; label: string }[] = [
  { value: 'edit', label: 'Can edit' },
  { value: 'ask', label: 'Asks first' },
];

const AGENT_DEFAULT_VALUE = '__agent_default__';

/** A few short choices side by side, one of them on. */
function ChoiceGroup<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="space-y-1.5">
      <span className="block text-xs font-medium text-muted-foreground">{label}</span>
      <div className="flex gap-1" role="group" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={value === option.value}
            onClick={() => onChange(option.value)}
            className={`flex-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              value === option.value
                ? 'border-primary bg-primary/10 text-foreground'
                : 'border-border bg-card text-muted-foreground hover:text-foreground'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function HarnessPopout({
  agent,
  entryCount,
  hasHistory,
  knownModel,
  knownEffort,
  preferred,
  loading,
  loadFailed,
  onRefresh,
  disabled,
  onJoin,
  onCancel,
}: {
  agent: ChatAgentInfo;
  entryCount: number;
  hasHistory: boolean;
  knownModel?: ConversationModel | null;
  knownEffort?: ConversationModel | null;
  preferred?: ChatAgentInfo['preferred'];
  loading: boolean;
  loadFailed: boolean;
  onRefresh: () => void;
  disabled: boolean;
  onJoin: (options: JoinOptions) => Promise<boolean> | void;
  onCancel: () => void;
}) {
  const [contextScope, setContextScope] = useState<RoomContextScope>('short');
  const [role, setRole] = useState<RoomAgentRole>('ordinary');
  const [editing, setEditing] = useState<'edit' | 'ask'>('edit');
  const [modelOverride, setSelectedModel] = useState<string>();
  const [effortOverride, setSelectedEffort] = useState<string>();
  const [firstMessage, setFirstMessage] = useState('');

  const selectedModel = modelOverride ?? preferred?.model ?? AGENT_DEFAULT_VALUE;
  const savedEffort = modelOverride === undefined || modelOverride === preferred?.model ? preferred?.effort : undefined;
  const selectedEffort = effortOverride ?? savedEffort ?? AGENT_DEFAULT_VALUE;
  const activeModel = selectedModel !== AGENT_DEFAULT_VALUE
    && knownModel?.options.some((option) => option.value === selectedModel)
    ? selectedModel
    : AGENT_DEFAULT_VALUE;
  const activeEffort = selectedEffort !== AGENT_DEFAULT_VALUE
    && knownEffort?.options.some((option) => option.value === selectedEffort)
    ? selectedEffort
    : AGENT_DEFAULT_VALUE;
  const hasModelOptions = Boolean(agent.installed && knownModel?.options.length);
  const hasEffortOptions = Boolean(agent.installed && knownEffort?.options.length);

  const trimmed = firstMessage.trim();
  const unavailable = selectedModel !== activeModel || selectedEffort !== activeEffort;
  const needsDefault = unavailable || (loadFailed && !hasModelOptions && modelOverride === undefined);
  const canJoin = agent.installed && !disabled && !needsDefault;
  let optionStatus = '';
  if (loading) optionStatus = 'Checking available models…';
  else if (loadFailed) optionStatus = hasModelOptions ? 'Showing saved options.' : 'Couldn’t load models.';
  else if (unavailable) optionStatus = 'A saved choice is unavailable.';
  else if (!hasModelOptions) optionStatus = 'This agent uses its default model.';

  const buildJoinPayload = (): JoinOptions => ({
    agent: agent.id,
    contextScope,
    role,
    canEdit: editing === 'edit',
    ...(hasModelOptions && activeModel !== AGENT_DEFAULT_VALUE ? { model: activeModel } : {}),
    ...(hasEffortOptions && activeEffort !== AGENT_DEFAULT_VALUE ? { effort: activeEffort } : {}),
    ...(trimmed ? { firstMessage: trimmed } : {}),
  });

  return (
    <div className="w-72 max-w-[calc(100vw-32px)] space-y-3 p-1">
      <div className="space-y-0.5">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          <AgentSign agent={agent.id} size="md" />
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
          <ChoiceGroup label="Share context" options={CONTEXT_OPTIONS} value={contextScope} onChange={setContextScope} />
          {contextScope !== 'fresh' && (
            <p className="text-xs text-muted-foreground">
              {contextScope === 'all' ? `Sharing all ${entryCount} messages` : 'Sharing recent messages'} may use extra tokens if {agent.name} needs to reread them.
            </p>
          )}
        </div>
      )}

      {agent.installed && (
        <div className="space-y-1.5">
          <ChoiceGroup label="Files" options={EDIT_OPTIONS} value={editing} onChange={setEditing} />
          <p className="text-xs text-muted-foreground">
            {editing === 'edit' ? 'Changes files without asking you.' : 'Asks you each time before it changes a file.'}
          </p>
        </div>
      )}

      {hasModelOptions && knownModel && (
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted-foreground">Model</label>
          <Select value={activeModel} onValueChange={(value) => {
            if (value === null || value === activeModel) return;
            setSelectedModel(value);
            setSelectedEffort(undefined);
          }}>
            <SelectTrigger aria-label="Model" variant="default" size="sm" className="h-7 w-40 text-xs">
              <SelectValue>
                {activeModel === AGENT_DEFAULT_VALUE
                  ? 'Agent default'
                  : (knownModel.options.find((item) => item.value === activeModel)?.label ?? activeModel)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={AGENT_DEFAULT_VALUE}>Agent default</SelectItem>
              {knownModel.options.map((option) => (
                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      )}

      {hasEffortOptions && knownEffort && (
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted-foreground">Effort</label>
          <Select value={activeEffort} onValueChange={(value) => { if (value !== null) setSelectedEffort(value); }}>
            <SelectTrigger aria-label="Effort" variant="default" size="sm" className="h-7 w-40 text-xs">
              <SelectValue>
                {activeEffort === AGENT_DEFAULT_VALUE
                  ? 'Agent default'
                  : (knownEffort.options.find((item) => item.value === activeEffort)?.label ?? activeEffort)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={AGENT_DEFAULT_VALUE}>Agent default</SelectItem>
              {knownEffort.options.map((option) => (
                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      )}

      {agent.installed && (
        <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground">
          <span role="status">{optionStatus}</span>
          {!loading && needsDefault && (
            <Button type="button" size="sm" variant="outline" onClick={() => {
              setSelectedModel(AGENT_DEFAULT_VALUE);
              setSelectedEffort(AGENT_DEFAULT_VALUE);
            }}>
              Use defaults
            </Button>
          )}
          {!loading && (
            <Button type="button" size="sm" variant="ghost" onClick={onRefresh}>
              {loadFailed ? 'Retry' : 'Refresh models'}
            </Button>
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
            if (canJoin) {
              event.preventDefault();
              void onJoin(buildJoinPayload());
            }
          }}
        />
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button
          type="button"
          size="sm"
          disabled={!canJoin}
          onClick={() => void onJoin(buildJoinPayload())}
        >
          {trimmed ? 'Bring in & send' : 'Bring into chat'}
        </Button>
      </div>
    </div>
  );
}
