/** The model, effort and mode of an agent: what it offers, and changing them while a chat is open. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { ConversationModel } from './conversation-types.js';
import type { SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import { modelOption, optionChoices } from './acp/content.js';
import { inspectAgent } from './acp/inspect.js';
import { CHAT_HARNESSES, isConversationAgent, type ConversationAgent } from './acp/catalogue.js';
import { ConversationError, appendEntry, focusedParticipant, pauseQueueUnderLooserMode } from './conversation-room.js';
import type { ConversationRoom, ParticipantSession } from './conversation-room.js';
import type { ChatHost } from './chat-host.js';

export class ModelChangeError extends Error {
  readonly status = 502;
}

function readyParticipant(room: ConversationRoom, participantId?: string): ParticipantSession {
  const participant = participantId ? room.participants.get(participantId) : focusedParticipant(room);
  if (!participant || participant.removing || participant.status !== 'ready') {
    throw new ConversationError('The conversation is not ready. Try again when it is ready.', 409);
  }
  return participant;
}

const optionList = z.object({
  current: z.string(),
  options: z.array(z.object({ value: z.string(), label: z.string() })),
});
const choice = z.object({ model: z.string().optional(), effort: z.string().optional() });
const agentId = z.custom<ConversationAgent>(isConversationAgent);
const savedSettings = z.object({
  catalog: z.record(z.string(), z.object({
    updated: z.number(),
    model: optionList.optional(),
    effort: optionList.optional(),
  })).catch({}),
  choices: z.record(z.string(), choice).catch({}),
  last: agentId.optional().catch(undefined),
});

type AgentChoice = z.infer<typeof choice>;
type AgentCatalog = { model?: ConversationModel; effort?: ConversationModel };
const CATALOG_LIFETIME = 24 * 60 * 60 * 1000;

// ConversationRecords.forget removes this folder together with the workspace's chats.
function workspacePreferences(dir: string, cwd: string): string {
  return join(dir, 'rooms', createHash('sha256').update(cwd).digest('hex'));
}

function writePreference(dir: string, name: string, data: string): void {
  const target = join(dir, name);
  const temporary = target + '.' + randomUUID();
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(temporary, data, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, target);
  } catch {
    // A read-only directory must not turn a successful agent change into a failed one.
    try { rmSync(temporary, { force: true }); } catch { /* best effort */ }
  }
}

export class AgentSettings {
  private state: z.infer<typeof savedSettings> = { catalog: {}, choices: {} };
  private loadedFrom?: string;
  private readonly inMemoryAgents = new Map<string, ConversationAgent>();
  private readonly probes = new Map<ConversationAgent, Promise<AgentCatalog>>();

  constructor(private readonly chat: ChatHost, private readonly recordsDir?: () => string) {}

  // The app can switch its data directory while running. Keep each directory's choices separate.
  private get data() {
    const dir = this.recordsDir?.();
    if (dir && dir !== this.loadedFrom) {
      this.loadedFrom = dir;
      try {
        this.state = savedSettings.parse(JSON.parse(readFileSync(join(dir, 'agent-settings.json'), 'utf8')));
      } catch {
        this.state = { catalog: {}, choices: {} };
      }
    }
    return this.state;
  }

  private save(): void {
    if (this.loadedFrom) writePreference(this.loadedFrom, 'agent-settings.json', JSON.stringify(this.state));
  }

  known(agent: ConversationAgent): AgentCatalog | undefined {
    const cached = this.data.catalog[agent];
    if (!cached || Date.now() - cached.updated >= CATALOG_LIFETIME) return undefined;
    const { model, effort } = cached;
    return structuredClone({ ...(model && { model }), ...(effort && { effort }) });
  }

  learn(agent: ConversationAgent, model: ConversationModel | null, effort: ConversationModel | null): void {
    const { catalog } = this.data;
    if (!model && !effort) {
      delete catalog[agent];
    } else {
      catalog[agent] = structuredClone({ updated: Date.now(), ...(model && { model }), ...(effort && { effort }) });
    }
    this.save();
  }

  probe(agent: ConversationAgent): Promise<AgentCatalog> {
    const running = this.probes.get(agent);
    if (running) return running;
    const pending = this.readOptions(agent).finally(() => this.probes.delete(agent));
    this.probes.set(agent, pending);
    return pending;
  }

  private async readOptions(agent: ConversationAgent): Promise<AgentCatalog> {
    const dir = this.recordsDir?.();
    if (!dir) throw new Error('No directory available for agent discovery.');
    const previous = this.data.catalog[agent];
    const found = await CHAT_HARNESSES[agent].find({}, true);
    if (!found.ok) throw new Error(found.failure.message);
    const cwd = join(dir, 'discovery');
    let reported: SessionConfigOption[] | undefined;
    const session = await inspectAgent(agent, found.launch, cwd,
      connection => connection.newSession({ cwd, mcpServers: [] }), {
        sessionUpdate: ({ update }) => {
          if (update.sessionUpdate === 'config_option_update') reported = update.configOptions;
        },
      });
    const options = reported ?? session.configOptions ?? [];
    const model = modelOption(options);
    const effort = options.find(option => option.type === 'select' && option.category === 'thought_level');
    const config = {
      ...(model && { model: optionChoices(model) }),
      ...(effort?.type === 'select' && { effort: optionChoices(effort) }),
    };
    // A live chat may have reported newer options while the temporary session started.
    if (dir !== this.recordsDir?.()) throw new Error('The active settings directory changed.');
    if (previous !== this.data.catalog[agent]) return this.known(agent) ?? config;
    this.learn(agent, config.model ?? null, config.effort ?? null);
    return config;
  }

  preferred(agent: ConversationAgent): AgentChoice {
    return { ...this.data.choices[agent] };
  }

  rememberChoice(agent: ConversationAgent, selection: AgentChoice): void {
    // Changing models can remove the effort control or change its allowed values.
    const previous = this.preferred(agent);
    const changedModel = selection.model !== undefined && selection.model !== previous.model;
    this.data.choices[agent] = changedModel ? { ...selection } : { ...previous, ...selection };
    this.save();
  }

  rememberLastAgent(cwd: string, agent: ConversationAgent): void {
    this.data.last = agent;
    if (this.loadedFrom) {
      writePreference(workspacePreferences(this.loadedFrom, cwd), 'last-agent', agent);
      this.save();
    } else {
      this.inMemoryAgents.set(cwd, agent);
    }
  }

  lastAgent(cwd: string, installed?: ReadonlySet<string>): ConversationAgent | undefined {
    const global = this.data.last;
    let local: unknown = this.inMemoryAgents.get(cwd);
    if (this.loadedFrom) {
      try {
        local = readFileSync(join(workspacePreferences(this.loadedFrom, cwd), 'last-agent'), 'utf8');
      } catch {
        // A new workspace starts with the global preference.
      }
    }
    return [local, global].find((agent): agent is ConversationAgent =>
      isConversationAgent(agent) && (!installed || installed.has(agent)));
  }

  async changeModel(cwd: string, room: ConversationRoom, value: string, participantId?: string): Promise<void> {
    const participant = readyParticipant(room, participantId);
    const previous = participant.model;
    const choice = previous?.options.find((option) => option.value === value);
    if (!participant.modelConfigId || !previous || !choice) {
      throw new ConversationError('Choose a model reported by the agent.', 400);
    }
    const adapter = participant.adapter!;
    const changeGeneration = participant.sessionGeneration;
    const isSameSession = () => this.chat.isOpen(cwd, room)
      && participant.adapter === adapter
      && participant.sessionGeneration === changeGeneration;
    const change = participant.settingChange = Symbol('setting change');
    participant.status = 'changing-model';
    this.chat.changed(cwd, room);
    try {
      await adapter.setConfigOption(participant.modelConfigId, value);
      if (!isSameSession()) return;
      participant.failedModelChanges.clear();
      if (participant.settingChange === change && participant.pendingModel) this.applyPendingConfig(participant);
      if (participant.model?.current === value) {
        this.rememberChoice(participant.agent, { model: value, effort: participant.effort?.current });
      }
    } catch (cause) {
      const current = participant.model ?? previous;
      const currentLabel = current.options.find((option) => option.value === current.current)?.label ?? current.current;
      if (current.current === value && current.current !== previous.current) {
        throw new ModelChangeError(`Couldn't confirm the retry. Still using ${currentLabel}.`, { cause });
      }
      const text = `Couldn't switch to ${choice.label}; still using ${currentLabel}.`;
      if (isSameSession()) {
        const failure = participant.failedModelChanges.get(value);
        if (failure && room.entries.at(-1) === failure.notice) {
          failure.previous = current.current;
          failure.notice.text = text;
        } else {
          const notice = { kind: 'notice', text } as const;
          participant.failedModelChanges.set(value, { previous: current.current, notice });
          appendEntry(room, notice, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
        }
      }
      throw new ModelChangeError(text, { cause });
    } finally {
      if (participant.settingChange === change) participant.settingChange = undefined;
      if (isSameSession()) {
        delete participant.pendingModel;
        if (participant.status === 'changing-model') participant.status = 'ready';
        this.chat.trySave(cwd, room);
        this.chat.changed(cwd, room);
        // Chosen while the agent was in a turn of its own that ended before this change did.
        this.takeNextMode(cwd, room, participant);
        this.chat.goOn(cwd, room);
      }
    }
  }

  async changeEffort(cwd: string, room: ConversationRoom, value: string, participantId?: string): Promise<void> {
    const participant = readyParticipant(room, participantId);
    const previous = participant.effort;
    const choice = previous?.options.find((option) => option.value === value);
    if (!participant.effortConfigId || !previous || !choice) {
      throw new ConversationError('Choose an effort the agent offers.', 400);
    }
    const adapter = participant.adapter!;
    const changeGeneration = participant.sessionGeneration;
    const isSameSession = () => this.chat.isOpen(cwd, room)
      && participant.adapter === adapter
      && participant.sessionGeneration === changeGeneration;
    const change = participant.settingChange = Symbol('setting change');
    participant.status = 'changing-model';
    this.chat.changed(cwd, room);
    try {
      await adapter.setConfigOption(participant.effortConfigId, value);
      if (!isSameSession()) return;
      if (participant.settingChange === change && participant.pendingModel) this.applyPendingConfig(participant);
      if (participant.effort?.current === value) {
        this.rememberChoice(participant.agent, { model: participant.model?.current, effort: value });
      }
    } catch (cause) {
      const current = participant.effort ?? previous;
      const label = (option: ConversationModel, currentValue: string) => option.options.find((item) => item.value === currentValue)?.label ?? currentValue;
      const text = cause instanceof Error && /timed out/.test(cause.message)
        ? `Couldn't confirm effort ${choice.label} yet; the menu shows the effort ${participant.agentName} reports.`
        : `Couldn't set effort to ${choice.label}; still ${label(current, current.current)}.`;
      if (isSameSession()) {
        appendEntry(room, { kind: 'notice', text }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
      }
      throw new ModelChangeError(text, { cause });
    } finally {
      if (participant.settingChange === change) participant.settingChange = undefined;
      if (isSameSession()) {
        delete participant.pendingModel;
        if (participant.status === 'changing-model') participant.status = 'ready';
        this.chat.trySave(cwd, room);
        this.chat.changed(cwd, room);
        // Chosen while the agent was in a turn of its own that ended before this change did.
        this.takeNextMode(cwd, room, participant);
        this.chat.goOn(cwd, room);
      }
    }
  }

  /** Every agent has its own mode. One chosen while the agent works waits until its answer ends, and is then set with `chosenEarlier`. */
  async changeMode(cwd: string, room: ConversationRoom, value: string, participantId?: string, chosenEarlier = false): Promise<void> {
    const working = participantId ? room.participants.get(participantId) : focusedParticipant(room);
    if (working && !working.removing && (working.status === 'working' || working.status === 'stopping')) {
      if (!working.mode?.options.some((option) => option.value === value)) {
        throw new ConversationError('Choose a mode the agent offers.', 400);
      }
      // While another mode is being set, the current one is a choice too: it is what the person wants afterwards.
      working.nextMode = value === working.mode.current && !working.settingChange ? undefined : value;
      this.chat.trySave(cwd, room);
      this.chat.changed(cwd, room);
      return;
    }
    const participant = readyParticipant(room, participantId);
    const previous = participant.mode;
    const choice = previous?.options.find((option) => option.value === value);
    if (!previous || !choice) throw new ConversationError('Choose a mode the agent offers.', 400);
    const adapter = participant.adapter!;
    const changeGeneration = participant.sessionGeneration;
    const isSameSession = () => this.chat.isOpen(cwd, room)
      && participant.adapter === adapter
      && participant.sessionGeneration === changeGeneration;
    const change = participant.settingChange = Symbol('setting change');
    participant.status = 'changing-model';
    this.chat.changed(cwd, room);
    try {
      await adapter.setMode(value);
    } catch (cause) {
      const timedOut = cause instanceof Error && /timed out/i.test(cause.message);
      const current = participant.mode ?? previous;
      const label = current.options.find((option) => option.value === current.current)?.label ?? current.current;
      const text = timedOut
        ? `Couldn't confirm the switch to ${choice.label} yet; the menu shows the mode ${participant.agentName} reports.`
        : `Couldn't switch to ${choice.label}; still ${label}.`;
      if (isSameSession()) {
        if (chosenEarlier) pauseQueueUnderLooserMode(room, participant, value);
        appendEntry(room, { kind: 'notice', text }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
      }
      throw new ModelChangeError(text, { cause });
    } finally {
      // What the agent said meanwhile about its model and effort holds, whatever became of the mode.
      if (isSameSession() && participant.settingChange === change && participant.pendingModel) this.applyPendingConfig(participant);
      if (participant.settingChange === change) participant.settingChange = undefined;
      if (isSameSession()) {
        delete participant.pendingModel;
        // Only now: an agent that disconnected meanwhile gets the mode when it is back.
        if (chosenEarlier && participant.canReceive && participant.nextMode === value) participant.nextMode = undefined;
        if (participant.status === 'changing-model') participant.status = 'ready';
        this.chat.trySave(cwd, room);
        this.chat.changed(cwd, room);
        this.takeNextMode(cwd, room, participant);
        this.chat.goOn(cwd, room);
      }
    }
  }

  /** The mode the person chose while the agent was at work. */
  /** Applies a mode chosen while the agent worked. Whatever waits for this agent goes on once the change is done. */
  takeNextMode(cwd: string, room: ConversationRoom, participant: ParticipantSession): void {
    const mode = participant.nextMode;
    if (!mode || participant.status !== 'ready') return;
    if (!participant.mode?.options.some((option) => option.value === mode)) {
      participant.nextMode = undefined;
      pauseQueueUnderLooserMode(room, participant, mode);
      appendEntry(
        room,
        { kind: 'notice', text: `${participant.agentName} no longer offers the mode chosen for its next answer. It is still in the mode ${participant.modeName ?? participant.mode?.current ?? 'unknown'}.` },
        { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent },
      );
      this.chat.trySave(cwd, room);
      this.chat.changed(cwd, room);
      return;
    }
    if (this.chat.isEnding(cwd)) return;
    // A failed change already left its notice in the chat.
    void this.changeMode(cwd, room, mode, participant.id, true).catch(() => undefined);
  }

  private applyPendingConfig(participant: ParticipantSession): void {
    const pending = participant.pendingModel!;
    participant.modelConfigId = pending.configId;
    participant.model = pending.model;
    participant.effortConfigId = pending.effortConfigId;
    participant.effort = pending.effort;
    this.learn(participant.agent, participant.model, participant.effort);
  }
}
