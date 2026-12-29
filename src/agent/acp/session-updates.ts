/** What an agent reports while it works or repeats an earlier session, passed on as the adapter's events. */
import type * as acp from '@agentclientprotocol/sdk/unstable';
import { getAdapterHooks } from './catalogue.js';
import type { NormalizedRemainingQuota } from '../../types.js';
import {
  isBackgroundNotice, isOnlyMeta, pictureFromContentBlock, picturesFromTool, SHOWS_OUTPUT, stepOutput, terminalState, upsertActivity,
  wentToBackground, writtenExitCode,
} from './content.js';
import type { AcpActivity, AcpBackgroundEnd, AcpStepOutput } from './content.js';
import { Subagents } from './subagents.js';

/** MCP servers the agent reported as not working, with the words of its message. */
export interface AcpMcpStatus {
  servers: string[];
  status: string;
  text: string;
}

export type AcpHistoryEntry =
  | { role: 'user' | 'agent' | 'thought'; text: string }
  | { role: 'user' | 'agent'; picture: string }
  | { role: 'activity'; activity: AcpActivity }
  | { role: 'output'; output: AcpStepOutput };

/** A turn of the agent's own ends without its last report when it failed, so it is also over after this much silence. */
const OWN_TURN_SILENCE_MS = 60_000;
/** How long a stopped one may take to say that it is over. */
const OWN_TURN_STOP_MS = 2_000;

/** What the updates need from the connection to their agent. */
export interface UpdateHost {
  harness?: string;
  /** The session of the agent itself, also while it is still being opened. */
  ownSession(): string | null;
  /** The agent answers a message. */
  inTurn(): boolean;
  cancelRequestsOf(sessionIds: ReadonlySet<string>): void;
  emit(event: string, ...args: unknown[]): void;
}

export class SessionUpdates {
  /** The agent is repeating an earlier session: what it says is history. */
  replaying = false;
  /** The session is open, so what the agent says belongs to the chat. */
  listening = false;
  /** The agent said or did something in this turn. */
  turnProducedMessage = false;
  readonly activities = new Map<string, AcpActivity>();
  readonly subagents: Subagents;
  /** The commands that run on while the agent does something else, with the exit code when one was written. */
  private readonly background = new Map<string, { code?: number }>();
  /** The commands of this turn whose terminal is open. */
  private readonly terminals = new Set<string>();

  /** The turn the agent began by itself, without a message. */
  private ownTurn: { timer?: ReturnType<typeof setTimeout>; over: Promise<void>; end: () => void } | null = null;

  constructor(private readonly host: UpdateHost) {
    this.subagents = new Subagents({
      ownSession: () => host.ownSession(),
      isReplaying: () => this.replaying,
      isListening: () => this.listening,
      didSomething: () => { this.turnProducedMessage = true; },
      cancelRequestsOf: (sessionIds) => host.cancelRequestsOf(sessionIds),
      emit: (event, ...args) => host.emit(event, ...args),
    });
  }

  /** Forgets the steps and helpers of a session that is over. */
  clear(): void {
    this.closeOwnTurn();
    this.replaying = false;
    this.background.clear();
    this.forgetTurn();
    this.subagents.clear();
  }

  /** Forgets the steps of a turn, except the commands that run on: what they write and how they end is still to come. */
  forgetTurn(): void {
    for (const id of [...this.activities.keys()]) if (!this.background.has(id)) this.activities.delete(id);
    this.terminals.clear();
  }

  /** The agent is done with its turn. Codex says nothing about a command it left running: its terminal is only still open. */
  keepRunningCommands(): void {
    for (const activity of this.activities.values()) {
      if (activity.kind !== 'execute' || activity.status !== 'in_progress' || !this.terminals.has(activity.id) || this.background.has(activity.id)) continue;
      this.background.set(activity.id, {});
      this.host.emit('activity', this.asShown(activity));
    }
  }

  /** Whether this begins a turn of the agent's own. The bridge's notices also come between turns, but have no message id. */
  private beginsOwnTurn(update: acp.SessionUpdate): boolean {
    if (this.ownTurn || this.replaying || !this.listening || this.host.inTurn() || !getAdapterHooks(this.host.harness)?.startsOwnTurns) return false;
    if (update.sessionUpdate === 'tool_call') return true;
    return update.sessionUpdate === 'agent_message_chunk' && Boolean((update as { messageId?: unknown }).messageId);
  }

  private beginOwnTurn(): void {
    let end!: () => void;
    const over = new Promise<void>((resolve) => { end = resolve; });
    this.ownTurn = { over, end };
    this.host.emit('own_turn_started');
  }

  /** A step can be silent for long, and one that waits for a permission is a step too. */
  private endOwnTurnWhenSilent(): void {
    const turn = this.ownTurn;
    if (!turn) return;
    clearTimeout(turn.timer);
    turn.timer = setTimeout(() => {
      const busy = [...this.activities.values()].some(({ id, status }) => !this.background.has(id) && (status === 'pending' || status === 'in_progress'));
      if (busy) this.endOwnTurnWhenSilent();
      else this.endOwnTurn();
    }, OWN_TURN_SILENCE_MS);
    turn.timer.unref();
  }

  /** Ends it without a word: the session is over, or the connection to the agent is. */
  closeOwnTurn(): boolean {
    const turn = this.ownTurn;
    if (!turn) return false;
    this.ownTurn = null;
    clearTimeout(turn.timer);
    turn.end();
    return true;
  }

  endOwnTurn(): void {
    if (!this.closeOwnTurn()) return;
    this.keepRunningCommands();
    this.forgetTurn();
    this.host.emit('own_turn_ended');
  }

  /** The agent was told to stop. Resolves when its own turn is over; at once when it is in none. */
  async ownTurnStopped(): Promise<void> {
    const turn = this.ownTurn;
    if (!turn) return;
    const timer = setTimeout(() => { if (this.ownTurn === turn) this.endOwnTurn(); }, OWN_TURN_STOP_MS);
    await turn.over;
    clearTimeout(timer);
  }

  get inOwnTurn(): boolean {
    return this.ownTurn !== null;
  }

  private asShown(activity: AcpActivity, pictures: string[] = []): AcpActivity {
    return {
      ...activity,
      paths: [...activity.paths],
      ...(this.background.has(activity.id) ? { status: 'in_progress', background: true } : {}),
      ...(pictures.length ? { pictures } : {}),
    };
  }

  handle(params: acp.SessionNotification): void {
    const update = params?.update;
    if (!update) return;
    const rawUpdate = update as Record<string, unknown>;

    if (update.sessionUpdate === 'subagent_update') {
      this.subagents.update(params.sessionId, rawUpdate);
      return;
    }

    if (update.sessionUpdate === 'session_message' || update.sessionUpdate === 'session_message_chunk') {
      this.subagents.message(params.sessionId, update.sessionUpdate, rawUpdate);
      return;
    }

    const onlyMeta = update.sessionUpdate === 'tool_call_update' && isOnlyMeta(update);

    // Isolate child-session (and any foreign-session) updates before parent handlers run.
    const expectedRoot = this.host.ownSession();
    if (expectedRoot && params.sessionId !== expectedRoot) {
      if (this.replaying || this.listening) this.subagents.ownUpdate(params.sessionId, update);
      return;
    }

    if (update.sessionUpdate === 'available_commands_update') {
      this.host.emit('commands', update.availableCommands);
      return;
    }
    if (this.beginsOwnTurn(update)) this.beginOwnTurn();
    this.endOwnTurnWhenSilent();
    if (update.sessionUpdate === 'agent_message_chunk' && !this.replaying) {
      // A status report rides on a message: it still shows as text, and the panel learns which server.
      const meta = (update as { _meta?: unknown })._meta;
      let status;
      try {
        status = meta && typeof meta === 'object' && !Array.isArray(meta)
          ? getAdapterHooks(this.host.harness)?.readMcpStatus?.(meta as Record<string, unknown>) : undefined;
      } catch {
        status = undefined;
      }
      if (status) {
        const content = (update as { content?: { type?: string; text?: unknown } }).content;
        const text = content?.type === 'text' && typeof content.text === 'string' ? content.text : '';
        this.host.emit('mcp_status', { ...status, text } satisfies AcpMcpStatus);
      }
    }
    if (update.sessionUpdate === 'usage_update') {
      const usageUpdate = update as { used?: unknown; size?: unknown; _meta?: unknown };
      const meta = usageUpdate._meta;
      // The limits are extra: a report the harness cannot read never stops the memory counts below.
      let limits;
      try {
        limits = meta && typeof meta === 'object' && !Array.isArray(meta)
          ? getAdapterHooks(this.host.harness)?.readLimits?.(meta as Record<string, unknown>)
          : undefined;
      } catch {
        limits = undefined;
      }
      if (limits) this.host.emit('limits', limits);
      if ((update as { cost?: unknown }).cost) this.endOwnTurn();
      const rawUsed = usageUpdate.used;
      const rawSize = usageUpdate.size;
      this.host.emit('memory', typeof rawUsed === 'number' && Number.isFinite(rawUsed) && rawUsed >= 0 ? rawUsed : null);
      // An amount the agent did not report is unknown, not zero: emitting 0 would show an empty
      // context window ("0%" or "0 of 0 tokens") when nobody knows how full it is.
      if (typeof rawUsed !== 'number' || !Number.isFinite(rawUsed)
        || typeof rawSize !== 'number' || !Number.isFinite(rawSize)) return;
      const used = rawUsed;
      const size = rawSize;
      const quota: NormalizedRemainingQuota = {
        contextWindow: {
          usedTokens: used,
          maxTokens: size,
          ...(size > 0 && Number.isFinite(used) ? { utilizationPercent: (used / size) * 100 } : {}),
        },
      };
      this.host.emit('quota', quota);
      return;
    }

    if (
      (this.replaying || this.listening)
      && (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')
    ) {
      const output = stepOutput(update);
      const { opened, exit } = terminalState(update);
      if (opened) this.terminals.add(update.toolCallId);
      if (exit) this.terminals.delete(update.toolCallId);
      if (!this.replaying && wentToBackground(update)) this.background.set(update.toolCallId, {});
      const running = this.background.get(update.toolCallId);
      if (running && output) running.code = writtenExitCode(output.text) ?? running.code;
      const tellOutput = () => {
        if (!output || (running && isBackgroundNotice(output.text)) || !SHOWS_OUTPUT.has(this.activities.get(output.id)?.kind ?? '')) return;
        if (this.replaying) this.host.emit('history', { role: 'output', output } satisfies AcpHistoryEntry);
        else this.host.emit('step_output', output);
      };
      if (running && exit) {
        tellOutput();
        this.background.delete(update.toolCallId);
        const code = exit.code ?? running.code;
        this.host.emit('background_ended', {
          id: update.toolCallId, status: code === undefined ? 'stopped' : code === 0 ? 'completed' : 'failed',
        } satisfies AcpBackgroundEnd);
        return;
      }
      if (onlyMeta) return tellOutput();
      const activity = upsertActivity(this.activities, update);
      if (!activity) return;
      const pictures = picturesFromTool(activity.kind, (update as { content?: unknown }).content);
      const snapshot = this.asShown(activity, pictures);
      if (this.replaying) {
        this.host.emit('history', { role: 'activity', activity: snapshot } satisfies AcpHistoryEntry);
      } else {
        this.turnProducedMessage = true;
        this.host.emit('activity', snapshot);
      }
      tellOutput();
      return;
    }

    const content = (update as { content?: unknown }).content as { type?: unknown; text?: unknown } | undefined;
    const picture = pictureFromContentBlock(content);
    if (picture) {
      if (this.replaying) {
        if (update.sessionUpdate === 'user_message_chunk') this.host.emit('history', { role: 'user', picture } satisfies AcpHistoryEntry);
        else if (update.sessionUpdate === 'agent_message_chunk') this.host.emit('history', { role: 'agent', picture } satisfies AcpHistoryEntry);
      } else if (this.listening && update.sessionUpdate === 'agent_message_chunk') {
        this.turnProducedMessage = true;
        this.host.emit('picture', picture);
      }
      return;
    }
    const text = content?.type === 'text' && typeof content.text === 'string' && content.text.length > 0
      ? content.text
      : null;
    if (!text) return;

    if (this.replaying) {
      if (update.sessionUpdate === 'user_message_chunk') {
        this.host.emit('history', { role: 'user', text } satisfies AcpHistoryEntry);
      } else if (update.sessionUpdate === 'agent_message_chunk') {
        this.host.emit('history', { role: 'agent', text } satisfies AcpHistoryEntry);
      } else if (update.sessionUpdate === 'agent_thought_chunk') {
        this.host.emit('history', { role: 'thought', text } satisfies AcpHistoryEntry);
      }
      return;
    }

    if (
      this.listening
      && (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk')
    ) {
      this.turnProducedMessage = true;
      this.host.emit('data', text);
      if (update.sessionUpdate === 'agent_message_chunk') this.host.emit('message', text);
    }
  }
}
