/** The model, effort and mode of an agent: what it offers, and changing them while a chat is open. */
import type { ConversationModel } from './conversation-types.js';
import type { ConversationAgent } from './acp/catalogue.js';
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

export class AgentSettings {
  private readonly knownAgentConfig = new Map<ConversationAgent, { model?: ConversationModel; effort?: ConversationModel }>();

  constructor(private readonly chat: ChatHost) {}

  /** What this kind of agent offered the last time it ran, so a new chat can show it before the agent has started. */
  known(agent: ConversationAgent): { model?: ConversationModel; effort?: ConversationModel } | undefined {
    const cached = this.knownAgentConfig.get(agent);
    if (!cached) return undefined;
    return {
      ...(cached.model ? { model: { current: cached.model.current, options: cached.model.options.map((option) => ({ ...option })) } } : {}),
      ...(cached.effort ? { effort: { current: cached.effort.current, options: cached.effort.options.map((option) => ({ ...option })) } } : {}),
    };
  }

  learn(
    agent: ConversationAgent,
    model: ConversationModel | null,
    effort: ConversationModel | null,
  ): void {
    if (!model && !effort) {
      this.knownAgentConfig.delete(agent);
      return;
    }
    this.knownAgentConfig.set(agent, {
      ...(model ? { model: { current: model.current, options: model.options.map((option) => ({ ...option })) } } : {}),
      ...(effort ? { effort: { current: effort.current, options: effort.options.map((option) => ({ ...option })) } } : {}),
    });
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
    participant.status = 'changing-model';
    this.chat.changed(cwd, room);
    try {
      await adapter.setConfigOption(participant.modelConfigId, value);
      if (!isSameSession()) return;
      participant.failedModelChanges.clear();
      if (participant.status === 'changing-model' && participant.pendingModel) this.applyPendingConfig(participant);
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
      if (!isSameSession()) return;
      delete participant.pendingModel;
      if (participant.status === 'changing-model') participant.status = 'ready';
      this.chat.trySave(cwd, room);
      this.chat.changed(cwd, room);
      this.chat.goOn(cwd, room);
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
    participant.status = 'changing-model';
    this.chat.changed(cwd, room);
    try {
      await adapter.setConfigOption(participant.effortConfigId, value);
      if (!isSameSession()) return;
      if (participant.status === 'changing-model' && participant.pendingModel) this.applyPendingConfig(participant);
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
      if (!isSameSession()) return;
      delete participant.pendingModel;
      if (participant.status === 'changing-model') participant.status = 'ready';
      this.chat.trySave(cwd, room);
      this.chat.changed(cwd, room);
      this.chat.goOn(cwd, room);
    }
  }

  /** Every agent has its own mode. One chosen while the agent works waits until its answer ends, and is then set with `chosenEarlier`. */
  async changeMode(cwd: string, room: ConversationRoom, value: string, participantId?: string, chosenEarlier = false): Promise<void> {
    const working = participantId ? room.participants.get(participantId) : focusedParticipant(room);
    if (working && !working.removing && (working.status === 'working' || working.status === 'stopping')) {
      if (!working.mode?.options.some((option) => option.value === value)) {
        throw new ConversationError('Choose a mode the agent offers.', 400);
      }
      working.nextMode = value === working.mode.current ? undefined : value;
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
      if (!isSameSession()) return;
      if (participant.status === 'changing-model') {
        participant.status = 'ready';
        // Only now: an agent that disconnected meanwhile gets the mode when it is back.
        if (chosenEarlier) participant.nextMode = undefined;
      }
      this.chat.trySave(cwd, room);
      this.chat.changed(cwd, room);
      this.chat.goOn(cwd, room);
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
