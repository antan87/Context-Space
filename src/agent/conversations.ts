import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import { prepareConversationAdapter, type AcpCliAdapter, type AcpActivity, type AcpApprovalRequest, type AcpHistoryEntry, type AcpMcpStatus, type AcpQuestionRequest, type AcpSignInRequest } from './AcpCliAdapter.js';
import { describeQuestion, formatQuestionAnswer, validateQuestionAnswer } from './describe-question.js';
import { classifyConversationCommands, readWorkspaceSkillDescriptions } from './conversation-commands.js';
import type {
  ConversationLimits, ConversationModel, ConversationMcpProblem, ConversationPermission, ConversationQuestion, ConversationQueued, ConversationSignIn, ConversationSnapshot,
} from './conversation-types.js';
import { CHAT_HARNESSES, isConversationAgent, type ConversationAgent } from './acp/catalogue.js';
import { isContextSpaceSessionServer } from './acp-mcp-config.js';

const CANCEL_TIMEOUT = 5_000;

/** A past session to open in the chat: the agent's own id, and the folder it was recorded in (inside the workspace). */
export interface ConversationResume {
  sessionId: string;
  cwd: string;
}

interface Conversation {
  snapshot: ConversationSnapshot & { agent: ConversationAgent };
  adapter?: AcpCliAdapter;
  turn?: Promise<void>;
  close?: Promise<void>;
  canReceive?: boolean;
  modelConfigId?: string;
  effortConfigId?: string;
  pendingModel?: { configId: string; model: NonNullable<ConversationSnapshot['model']>; effortConfigId?: string; effort: ConversationSnapshot['effort'] };
  failedModelChanges: Map<string, { previous: string; notice: { kind: 'notice'; text: string } }>;
  /** Queued messages already sent or removed, so a retried request after a reconnect never adds one again. */
  settledQueueIds?: Set<string>;
  /** Send now stopped the turn: the queue goes on instead of pausing. */
  queueAfterStop?: boolean;
  /** The plan questions this conversation's agent was already told about. */
  remindedQuestions?: Set<string>;
}

/** An open plan question the agent is reminded of, so an answer given in the chat is recorded in the plan. */
export interface OpenQuestion {
  id: string;
  title: string;
}

// The app's own envelope: a person who types the bare tag keeps their words on replay.
const NOTE_START = '<contextspace-note source="contextspace-app">';
const NOTE_END = '</contextspace-note>';
const NOTE_WAIT_MS = 500;
const MAX_REMINDED = 10;

/**
 * Owner, 18 Dec: questions answered in the chat "just lay there". The agent only closes a plan question when it
 * records the answer, so the first message after a question opens carries it, once per conversation.
 */
export function openQuestionsNote(questions: readonly OpenQuestion[]): string {
  // A title can't carry the envelope's own tags, or the replay would cut at the wrong place.
  const lines = questions.slice(0, MAX_REMINDED).map(({ id, title }) =>
    `- [${id}] ${title.replace(/<(\/?)contextspace-note/gi, '‹$1contextspace-note').replace(/\s+/g, ' ').trim().slice(0, 240)}`);
  return [
    NOTE_START,
    'Added by ContextSpace, not written by the person: these questions in this workspace\'s plan wait for their answer.',
    ...lines,
    'If the message above answers one, read the plan first: if that question is still open, record the answer before you go on (change_plan or `ctxspace plan apply`, op "answer", in the person\'s words). Leave a question that was closed meanwhile, and leave the others.',
    NOTE_END,
  ].join('\n');
}

/**
 * A replayed message shows as the person wrote it. Every note in the app's own envelope is cut, also one still
 * arriving at the end, and also when the agent replays two turns as one; a bare tag the person typed stays.
 */
export function withoutNotes(text: string): string {
  let shown = '';
  let rest = text;
  for (let at = rest.indexOf(NOTE_START); at >= 0; at = rest.indexOf(NOTE_START)) {
    shown += rest.slice(0, at).replace(/\n+$/, '');
    const end = rest.indexOf(NOTE_END, at);
    if (end < 0) return shown;
    rest = rest.slice(end + NOTE_END.length).replace(/^\n+/, '');
    if (rest) shown += '\n\n';
  }
  return shown + rest;
}

const MAX_QUEUED = 10;

export class ConversationError extends Error {
  constructor(message: string, readonly status: 400 | 409, readonly field?: string) {
    super(message);
  }
}

export class ModelChangeError extends Error {
  readonly status = 502;
}

/** The words of an MCP status message, without the quote and bold marks the bridge wraps them in. */
export function mcpDetail(text: string): string {
  return text.split(/\r?\n/).map((line) => line.replace(/^\s*>\s?/, '')).join(' ')
    .replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

export class Conversations {
  private readonly sessions = new Map<string, Conversation>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly closing = new Map<Promise<void>, string>();
  private readonly ending = new Set<string>();
  private disposed = false;

  constructor(
    private readonly makeAdapter: (agent: ConversationAgent) => AcpCliAdapter | Promise<AcpCliAdapter> = prepareConversationAdapter,
    private readonly cancelTimeout = CANCEL_TIMEOUT,
    private readonly recordsDir?: () => string,
    private readonly openQuestions?: (cwd: string) => Promise<readonly OpenQuestion[]>,
  ) {}

  /**
   * The open plan questions this conversation's agent has not been told about yet, as a note; none on failure. The
   * caller marks `ids` as told only once the note is really sent, so a stopped turn leaves them for the next message.
   */
  private async questionNote(cwd: string, session: Conversation): Promise<{ notes: string[]; ids: string[] }> {
    if (!this.openQuestions) return { notes: [], ids: [] };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const questions = await Promise.race([
      this.openQuestions(cwd).catch(() => []),
      new Promise<readonly OpenQuestion[]>((resolve) => { timer = setTimeout(() => resolve([]), NOTE_WAIT_MS); }),
    ]).finally(() => clearTimeout(timer));
    const reminded = session.remindedQuestions ?? new Set<string>();
    const fresh = questions.filter(({ id }) => !reminded.has(id)).slice(0, MAX_REMINDED);
    if (!fresh.length) return { notes: [], ids: [] };
    return { notes: [openQuestionsNote(fresh)], ids: fresh.map(({ id }) => id) };
  }

  get(cwd: string): ConversationSnapshot | null {
    const live = this.sessions.get(cwd)?.snapshot;
    if (live) return live;
    const record = this.recordPath(cwd);
    if (!record) return null;
    try {
      const { id, agent } = JSON.parse(readFileSync(record, 'utf8'));
      if (typeof id === 'string' && isConversationAgent(agent)) {
        return { id, agent, agentName: CHAT_HARNESSES[agent].name, status: 'ended',
          entries: [], commands: null, model: null, effort: null, modeName: null, mode: null, memoryTokens: null, memorySize: null,
          queue: [], queuePaused: false, queueHold: null, limits: null, limitsReported: Boolean(CHAT_HARNESSES[agent].readLimits) };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return null;
  }

  private recordPath(cwd: string): string | undefined {
    return this.recordsDir && join(this.recordsDir(), createHash('sha256').update(cwd).digest('hex') + '.json');
  }

  subscribe(cwd: string, listener: () => void): () => void {
    const listeners = this.listeners.get(cwd) ?? new Set();
    this.listeners.set(cwd, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(cwd);
    };
  }

  private publish(cwd: string): void {
    for (const listener of this.listeners.get(cwd) ?? []) listener();
  }

  start(cwd: string, agent: ConversationAgent, previous: string | null, resume?: ConversationResume): string {
    if (this.disposed) throw new ConversationError('The app is shutting down.', 409);
    if (this.ending.has(cwd)) throw new ConversationError('The workspace is closing.', 409);
    const old = this.sessions.get(cwd);
    const current = this.get(cwd);
    if ((current?.id ?? null) !== previous || (current && !['ready', 'ended'].includes(current.status))) {
      throw new ConversationError('The conversation changed. Wait for it to be ready and try again.', 409);
    }
    // Waiting messages stay until sent, kept or removed, also after the agent disconnected.
    if (current?.queue?.length) {
      throw new ConversationError('Send or remove the waiting messages before starting another conversation.', 409);
    }
    const session: Conversation = {
      snapshot: { id: randomUUID(), agent, agentName: CHAT_HARNESSES[agent].name, status: 'starting',
        entries: [], commands: null, model: null, effort: null, modeName: null, mode: null, memoryTokens: null, memorySize: null,
        queue: [], queuePaused: false, queueHold: null, limits: null, limitsReported: Boolean(CHAT_HARNESSES[agent].readLimits),
        ...(resume ? { resume: { sessionId: resume.sessionId } } : {}) },
      failedModelChanges: new Map(),
    };
    this.writeRecord(cwd, session.snapshot.id, agent, resume?.sessionId);
    this.sessions.set(cwd, session);
    this.publish(cwd);
    void this.connect(cwd, session, old, resume);
    return session.snapshot.id;
  }

  /** The record keeps the agent's own session id once known, so the conversation can be opened again later. */
  private writeRecord(cwd: string, id: string, agent: ConversationAgent, sessionId?: string): void {
    const record = this.recordPath(cwd);
    if (!record) return;
    mkdirSync(dirname(record), { recursive: true, mode: 0o700 });
    const temporary = record + '.' + id;
    writeFileSync(temporary, JSON.stringify({ id, agent, ...(sessionId ? { sessionId } : {}) }), { mode: 0o600 });
    renameSync(temporary, record);
  }

  private async connect(cwd: string, session: Conversation, old?: Conversation, resume?: ConversationResume): Promise<void> {
    const view = session.snapshot;
    const isStarting = () => !this.disposed && view.status === 'starting' && this.sessions.get(cwd) === session;
    const notify = () => this.publish(cwd);
    const notice = (text: string) => {
      view.entries.push({ kind: 'notice', text });
      notify();
    };

    try {
      if (old) await this.close(cwd, old);
      const skills = await readWorkspaceSkillDescriptions(cwd, view.agent);
      if (!isStarting()) return;
      const adapter = await this.makeAdapter(view.agent);
      if (!isStarting()) return;
      session.adapter = adapter;
      session.canReceive = true;
      adapter.on('connection_error', () => {
        this.markEnded(session);
        notify();
      });
      adapter.on('error', (error: Error) => notice(error.message));
      adapter.on('system', (text: string, context?: { approvalRequestId: string }) => {
        if (!context?.approvalRequestId) notice(text);
      });
      adapter.on('approval_request', ({ requestId, card }: AcpApprovalRequest) => {
        if (!session.canReceive || view.status !== 'working') {
          adapter.respondToApproval(requestId, 'deny');
          return;
        }
        view.entries.push({ kind: 'permission', requestId, status: 'waiting', ...card });
        notify();
      });
      adapter.on('approval_withdrawn', (requestId: string) => {
        if (!session.canReceive) return;
        const entry = view.entries.find((candidate): candidate is ConversationPermission =>
          candidate.kind === 'permission' && candidate.requestId === requestId && candidate.status === 'waiting');
        if (!entry) return;
        entry.status = 'stopped';
        notify();
      });
      adapter.on('question_request', ({ requestId, request }: AcpQuestionRequest) => {
        if (!session.canReceive || view.status !== 'working') {
          adapter.respondToQuestion(requestId, { action: 'decline' });
          return;
        }
        view.entries.push({
          kind: 'question', requestId, status: 'waiting',
          ...describeQuestion(request),
        });
        notify();
      });
      adapter.on('question_withdrawn', (requestId: string) => {
        if (!session.canReceive) return;
        const entry = view.entries.find((candidate): candidate is ConversationQuestion =>
          candidate.kind === 'question' && candidate.requestId === requestId && candidate.status === 'waiting');
        if (!entry) return;
        entry.status = 'withdrawn';
        notify();
      });
      // A page to open is not tied to a turn: Claude asks after its `/mcp reconnect` reply, and at the start.
      adapter.on('sign_in_request', ({ requestId, message, url, host }: AcpSignInRequest) => {
        if (!session.canReceive) {
          adapter.respondToSignIn(requestId, 'decline');
          return;
        }
        view.entries.push({ kind: 'sign-in', requestId, message, host, url, status: 'waiting' });
        notify();
      });
      const signIn = (requestId: string) => view.entries.find((candidate): candidate is ConversationSignIn =>
        candidate.kind === 'sign-in' && candidate.requestId === requestId);
      adapter.on('sign_in_withdrawn', (requestId: string) => {
        const entry = signIn(requestId);
        if (!session.canReceive || !entry || (entry.status !== 'waiting' && entry.status !== 'opened')) return;
        entry.status = entry.status === 'waiting' ? 'withdrawn' : 'stopped';
        delete entry.url;
        notify();
      });
      adapter.on('sign_in_complete', (requestId: string) => {
        const entry = signIn(requestId);
        if (!session.canReceive || !entry || (entry.status !== 'waiting' && entry.status !== 'opened')) return;
        entry.status = 'finished';
        delete entry.url;
        notify();
      });
      adapter.on('mcp_status', ({ servers, status, text }: AcpMcpStatus) => {
        if (!session.canReceive) return;
        const detail = mcpDetail(text);
        const kind: ConversationMcpProblem['status'] = status === 'failed' || status === 'needs-auth' ? status : 'other';
        const reported = servers.map((server): ConversationMcpProblem => ({
          server, contextSpace: isContextSpaceSessionServer(server), status: kind, ...(detail ? { detail } : {}),
        }));
        view.mcpProblems = [...(view.mcpProblems ?? []).filter(({ server }) => !servers.includes(server)), ...reported];
        notify();
      });
      adapter.on('commands', (commands: AvailableCommand[]) => {
        if (!session.canReceive) return;
        view.commands = classifyConversationCommands(commands, view.agent, skills);
        notify();
      });
      adapter.on('config', (options: SessionConfigOption[], lateModelValue?: string) => {
        if (!session.canReceive) return;
        const config = options.find((option) => option.type === 'select' && (option.category === 'model' || option.id === 'model'));
        if (config?.type !== 'select') return;
        const choices = (option: Extract<SessionConfigOption, { type: 'select' }>) => ({
          current: option.currentValue,
          options: option.options.flatMap((item) => 'options' in item ? item.options : [item])
            .map(({ value, name }) => ({ value, label: name })),
        });
        const model = choices(config);
        // Every agent reports effort as a thought_level choice; a model without one offers none.
        const effortConfig = options.find((option) => option.type === 'select' && option.category === 'thought_level');
        const effort = effortConfig?.type === 'select' ? choices(effortConfig) : null;
        if (view.status === 'changing-model' && lateModelValue === undefined) {
          session.pendingModel = { configId: config.id, model, effortConfigId: effortConfig?.id, effort };
          return;
        }
        session.modelConfigId = config.id;
        session.effortConfigId = effortConfig?.id;
        view.model = model;
        view.effort = effort;
        if (lateModelValue !== undefined) {
          const failure = session.failedModelChanges.get(lateModelValue);
          if (failure && model.current !== failure.previous) {
            const label = model.options.find((option) => option.value === model.current)?.label ?? model.current;
            failure.notice.text = `Switched to ${label} after all.`;
          }
          session.failedModelChanges.delete(lateModelValue);
        }
        notify();
      });
      adapter.on('memory', (used: number | null) => {
        if (!session.canReceive) return;
        view.memoryTokens = used;
        // The size comes with the same report (as 'quota' right after): an update without one never keeps an old size.
        view.memorySize = null;
        notify();
      });
      adapter.on('quota', (quota: { contextWindow?: { usedTokens?: number; maxTokens?: number } }) => {
        if (!session.canReceive) return;
        const size = quota.contextWindow?.maxTokens;
        view.memorySize = typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : null;
        notify();
      });
      adapter.on('limits', (limits: ConversationLimits) => {
        if (!session.canReceive) return;
        view.limits = limits;
        notify();
      });
      adapter.on('modes', (choices: ConversationModel | null) => {
        if (session.canReceive) view.mode = choices;
      });
      adapter.on('mode', (name: string | null) => {
        if (!session.canReceive) return;
        view.modeName = name;
        notify();
      });
      adapter.on('message', (text: string) => {
        if (!session.canReceive || view.status !== 'working') return;
        const last = view.entries.at(-1);
        if (last?.kind === 'agent') last.text += text;
        else view.entries.push({ kind: 'agent', text });
        notify();
      });
      const activities = new Map<string, number>();
      adapter.on('activity', ({ title, id, status, paths, kind }: AcpActivity) => {
        if (!session.canReceive || view.status !== 'working') return;
        // Only tool calls in this turn may update the existing row.
        const index = activities.get(id) ?? view.entries.length;
        activities.set(id, index);
        view.entries[index] = { kind: 'activity', id, title, status, paths, tool: kind };
        notify();
      });
      adapter.on('idle', () => activities.clear());
      // A loaded session replays its turns before the conversation is ready. They become entries as they were.
      const replayed = new Map<string, number>();
      // What the agent replays for each user entry, the app's note included; the entry shows it without the note.
      const replayedUser = new Map<number, string>();
      adapter.on('history', (entry: AcpHistoryEntry) => {
        if (!session.canReceive || view.status !== 'starting' || entry.role === 'thought') return;
        if (entry.role === 'activity') {
          const { title, id, status, paths, kind } = entry.activity;
          const index = replayed.get(id) ?? view.entries.length;
          replayed.set(id, index);
          view.entries[index] = { kind: 'activity', id, title, status, paths, tool: kind };
        } else {
          const last = view.entries.at(-1);
          if (last?.kind === entry.role) last.text += entry.text;
          else view.entries.push({ kind: entry.role, text: entry.text });
          const index = view.entries.length - 1;
          const current = view.entries[index];
          if (entry.role === 'user' && current?.kind === 'user') {
            const raw = (last === current ? replayedUser.get(index) ?? '' : '') + entry.text;
            replayedUser.set(index, raw);
            current.text = withoutNotes(raw);
          }
        }
        notify();
      });
      adapter.on('history_end', () => {
        if (!session.canReceive) return;
        this.finishEntries(view);
        notify();
      });
      adapter.on('session', (sessionId: string) => {
        if (session.canReceive && this.sessions.get(cwd) === session) this.writeRecord(cwd, view.id, view.agent, sessionId);
      });
      await adapter.start(resume?.cwd ?? cwd, resume ? { id: resume.sessionId, resume: true, required: true } : undefined, 'workspace-write', cwd);
      if (isStarting()) {
        view.status = 'ready';
        notify();
      }
    } catch (error) {
      if (!isStarting()) return;
      this.markEnded(session);
      notice(error instanceof Error ? error.message : String(error));
    }
  }

  private requireReady(cwd: string, id: string): Conversation {
    const session = this.sessions.get(cwd);
    if (this.ending.has(cwd) || !session || session.snapshot.id !== id || session.snapshot.status !== 'ready') {
      throw new ConversationError('The conversation is not ready. Try again when it is ready.', 409);
    }
    return session;
  }

  send(cwd: string, id: string, text: string): void {
    const session = this.requireReady(cwd, id);
    const adapter = session.adapter!;
    const view = session.snapshot;
    view.status = 'working';
    view.turnId = randomUUID();
    view.entries.push({ kind: 'user', text });
    const replyStart = view.entries.length;
    this.publish(cwd);
    const quotaReply = CHAT_HARNESSES[view.agent].quotaReply;
    let failed = false;
    const replaceQuotaReply = () => {
      if (view.status !== 'working') return;
      const messages = view.entries.slice(replyStart).flatMap((entry, index) =>
        entry.kind === 'agent' ? [{ index: replyStart + index, text: entry.text }] : []);
      const notice = quotaReply?.(messages.map(({ text }) => text).join(''));
      if (!notice) return;
      const last = messages.pop();
      if (!last) return;
      view.entries[last.index] = { kind: 'notice', text: notice };
      failed = true;
      // The agent said its quota is reached, though not when it resets.
      view.limits = { status: 'reached', resetsAt: null, windows: [] };
      for (const { index } of messages.reverse()) view.entries.splice(index, 1);
    };
    if (quotaReply) adapter.once('reply_complete', replaceQuotaReply);
    const markFailed = () => { failed = true; };
    adapter.on('turn_failed', markFailed);
    let completed = false;
    const markCompleted = () => { completed = true; };
    adapter.on('reply_complete', markCompleted);
    const turnId = view.turnId;
    // A slash command must reach the agent as it is; anything after it could change what it does.
    const sent = !this.openQuestions || text.trimStart().startsWith('/') ? adapter.send(text)
      : this.questionNote(cwd, session).then(({ notes, ids }) => {
        // Stopped while the questions were read: nothing was sent, so nothing is cancelled and nothing was told.
        if (view.status !== 'working' || view.turnId !== turnId) return;
        const reminded = session.remindedQuestions ??= new Set();
        for (const id of ids) reminded.add(id);
        return adapter.send(text, notes);
      });
    session.turn = sent.catch((error: unknown) => {
      failed = true;
      throw error;
    }).finally(() => {
      adapter.off('reply_complete', replaceQuotaReply);
      adapter.off('turn_failed', markFailed);
      adapter.off('reply_complete', markCompleted);
      if (view.status === 'working') {
        this.finishEntries(view);
        view.status = 'ready';
        // A failed turn holds the rest: the next message may depend on this one.
        if (failed && view.queue?.length) view.queuePaused = true;
        // An agent that never reports limits had "reached" only from its quota reply: a whole good reply
        // ends it, and a cancelled turn proves nothing.
        if (completed && !failed && !CHAT_HARNESSES[view.agent].readLimits && view.limits) view.limits = null;
        this.publish(cwd);
        this.advanceQueue(cwd, session);
      }
    });
  }

  /** Sends the next queued message once the conversation is ready, unless the queue is paused or held. */
  private advanceQueue(cwd: string, session: Conversation): void {
    const view = session.snapshot;
    if (this.sessions.get(cwd) !== session || this.ending.has(cwd) || view.status !== 'ready'
      || view.queuePaused || view.queueHold || !view.queue?.length) return;
    const next = view.queue.shift()!;
    (session.settledQueueIds ??= new Set()).add(next.id);
    this.send(cwd, view.id, next.text);
  }

  private queueOf(cwd: string, id: string, live = true): Conversation & { snapshot: { queue: ConversationQueued[] } } {
    const session = this.sessions.get(cwd);
    if (!session || session.snapshot.id !== id || (live && (this.ending.has(cwd) || session.snapshot.status === 'ended'))) {
      throw new ConversationError('This conversation is no longer running.', 409);
    }
    session.snapshot.queue ??= [];
    return session as Conversation & { snapshot: { queue: ConversationQueued[] } };
  }

  private queuedItem(session: { snapshot: { queue: ConversationQueued[] } }, queuedId: string): ConversationQueued {
    const item = session.snapshot.queue.find((entry) => entry.id === queuedId);
    if (!item) throw new ConversationError('This message is no longer waiting.', 409);
    return item;
  }

  /** Adds a message to send after the current turn. A repeated request with the same ID changes nothing. */
  enqueue(cwd: string, id: string, queuedId: string, text: string): void {
    const session = this.queueOf(cwd, id);
    const view = session.snapshot;
    if (session.settledQueueIds?.has(queuedId) || view.queue.some((entry) => entry.id === queuedId)) return;
    if (view.queue.length >= MAX_QUEUED) {
      throw new ConversationError(`Up to ${MAX_QUEUED} messages can wait. Send or remove one first.`, 409);
    }
    view.queue.push({ id: queuedId, text });
    this.publish(cwd);
    this.advanceQueue(cwd, session);
  }

  editQueued(cwd: string, id: string, queuedId: string, text: string): void {
    const session = this.queueOf(cwd, id);
    this.queuedItem(session, queuedId).text = text;
    if (session.snapshot.queueHold === queuedId) session.snapshot.queueHold = null;
    this.publish(cwd);
    this.advanceQueue(cwd, session);
  }

  /** Works after the conversation ended too, once the person has kept the text. */
  removeQueued(cwd: string, id: string, queuedId: string): void {
    const session = this.queueOf(cwd, id, false);
    const view = session.snapshot;
    view.queue.splice(view.queue.indexOf(this.queuedItem(session, queuedId)), 1);
    (session.settledQueueIds ??= new Set()).add(queuedId);
    if (view.queueHold === queuedId) view.queueHold = null;
    if (!view.queue.length) view.queuePaused = false;
    this.publish(cwd);
    this.advanceQueue(cwd, session);
  }

  /** Holds the queue while someone edits a message or confirms Send now; null lets it go on. */
  holdQueue(cwd: string, id: string, queuedId: string | null): void {
    const session = this.queueOf(cwd, id);
    if (queuedId !== null) this.queuedItem(session, queuedId);
    session.snapshot.queueHold = queuedId;
    this.publish(cwd);
    this.advanceQueue(cwd, session);
  }

  resumeQueue(cwd: string, id: string): void {
    const session = this.queueOf(cwd, id);
    session.snapshot.queuePaused = false;
    this.publish(cwd);
    this.advanceQueue(cwd, session);
  }

  /** Moves a message to the front and sends it, stopping the current turn first if one runs. */
  async sendQueuedNow(cwd: string, id: string, queuedId: string): Promise<void> {
    const session = this.queueOf(cwd, id);
    const view = session.snapshot;
    const item = this.queuedItem(session, queuedId);
    view.queue.splice(view.queue.indexOf(item), 1);
    view.queue.unshift(item);
    view.queuePaused = false;
    view.queueHold = null;
    this.publish(cwd);
    if (view.status === 'stopping') {
      // A Stop already on its way ends the turn; it goes on with this message instead of pausing.
      session.queueAfterStop = true;
    } else if (view.status === 'working' && view.turnId) {
      session.queueAfterStop = true;
      await this.stopTurn(cwd, id, view.turnId);
      session.queueAfterStop = false;
    } else {
      this.advanceQueue(cwd, session);
    }
  }

  answerPermission(cwd: string, id: string, requestId: string, decision: 'allow' | 'deny'): void {
    const session = this.sessions.get(cwd);
    const view = session?.snapshot;
    const entry = view?.entries.find((entry): entry is ConversationPermission =>
      entry.kind === 'permission' && entry.requestId === requestId && entry.status === 'waiting');
    if (this.ending.has(cwd) || view?.id !== id || view.status !== 'working' || !session?.adapter || !entry) {
      throw new ConversationError('This permission request is no longer waiting for an answer.', 409);
    }
    if (decision === 'allow' && entry.unknown) {
      throw new ConversationError('This permission request does not describe what would be allowed.', 409);
    }
    // The adapter removes the request synchronously before settling it.
    const result = session.adapter.respondToApproval(requestId, decision);
    if (!result) throw new ConversationError('This permission request is no longer waiting for an answer.', 409);
    Object.assign(entry, result);
    this.publish(cwd);
  }

  answerQuestion(
    cwd: string,
    id: string,
    requestId: string,
    decision: 'accept' | 'decline',
    content?: unknown,
  ): void {
    const session = this.sessions.get(cwd);
    const view = session?.snapshot;
    const entry = view?.entries.find((candidate): candidate is ConversationQuestion =>
      candidate.kind === 'question' && candidate.requestId === requestId && candidate.status === 'waiting');
    if (this.ending.has(cwd) || view?.id !== id || view.status !== 'working' || !session?.adapter || !entry) {
      throw new ConversationError('This question is no longer waiting for an answer.', 409);
    }
    if (decision === 'decline') {
      if (!session.adapter.respondToQuestion(requestId, { action: 'decline' })) {
        throw new ConversationError('This question is no longer waiting for an answer.', 409);
      }
      entry.status = 'skipped';
      this.publish(cwd);
      return;
    }
    const validated = validateQuestionAnswer(entry, content);
    if (!validated.ok) throw new ConversationError(validated.error, 400, validated.field);
    if (!session.adapter.respondToQuestion(requestId, { action: 'accept', content: validated.content })) {
      throw new ConversationError('This question is no longer waiting for an answer.', 409);
    }
    entry.status = 'answered';
    entry.answer = formatQuestionAnswer(entry, validated.content);
    this.publish(cwd);
  }

  /** Accept once the person opened the page (the agent then waits for the sign-in), or decline to cancel it. */
  answerSignIn(cwd: string, id: string, requestId: string, decision: 'accept' | 'decline'): void {
    const session = this.sessions.get(cwd);
    const view = session?.snapshot;
    const entry = view?.entries.find((candidate): candidate is ConversationSignIn =>
      candidate.kind === 'sign-in' && candidate.requestId === requestId && candidate.status === 'waiting');
    if (this.ending.has(cwd) || view?.id !== id || view.status === 'ended' || !session?.adapter || !entry
      || !session.adapter.respondToSignIn(requestId, decision)) {
      throw new ConversationError('This sign-in is no longer waiting.', 409);
    }
    // While the agent waits for the sign-in, the page can be opened again; a cancelled one cannot.
    entry.status = decision === 'accept' ? 'opened' : 'cancelled';
    if (decision === 'decline') delete entry.url;
    this.publish(cwd);
  }

  async changeModel(cwd: string, id: string, value: string): Promise<void> {
    const session = this.requireReady(cwd, id);
    const view = session.snapshot;
    const previous = view.model;
    const choice = previous?.options.find((option) => option.value === value);
    if (!session.modelConfigId || !previous || !choice) {
      throw new ConversationError('Choose a model reported by the agent.', 400);
    }
    view.status = 'changing-model';
    this.publish(cwd);
    try {
      await session.adapter!.setConfigOption(session.modelConfigId, value);
      session.failedModelChanges.clear();
      // Config updates can arrive before ACP acknowledges the request.
      if (view.status === 'changing-model' && session.pendingModel) this.applyPendingConfig(session);
    } catch (cause) {
      const current = view.model ?? previous;
      const currentLabel = current.options.find((option) => option.value === current.current)?.label ?? current.current;
      if (current.current === value && current.current !== previous.current) {
        // The original request already reached the selected model and corrected its notice.
        throw new ModelChangeError(`Couldn't confirm the retry. Still using ${currentLabel}.`, { cause });
      }
      const text = `Couldn't switch to ${choice.label}; still using ${currentLabel}.`;
      const failure = session.failedModelChanges.get(value);
      // Reuse the notice only while it is still the last line; otherwise the new failure would be out of sight.
      if (failure && view.entries.at(-1) === failure.notice) {
        failure.previous = current.current;
        failure.notice.text = text;
      } else {
        const notice = { kind: 'notice', text } as const;
        session.failedModelChanges.set(value, { previous: current.current, notice });
        view.entries.push(notice);
      }
      throw new ModelChangeError(text, { cause });
    } finally {
      delete session.pendingModel;
      if (view.status === 'changing-model') view.status = 'ready';
      this.publish(cwd);
      this.advanceQueue(cwd, session);
    }
  }

  /** Sets how hard the agent thinks for the next turns. Only effort changes: model and permission mode stay. */
  async changeEffort(cwd: string, id: string, value: string): Promise<void> {
    const session = this.requireReady(cwd, id);
    const view = session.snapshot;
    const previous = view.effort;
    const choice = previous?.options.find((option) => option.value === value);
    if (!session.effortConfigId || !previous || !choice) {
      throw new ConversationError('Choose an effort the agent offers.', 400);
    }
    view.status = 'changing-model';
    this.publish(cwd);
    try {
      await session.adapter!.setConfigOption(session.effortConfigId, value);
      if (view.status === 'changing-model' && session.pendingModel) this.applyPendingConfig(session);
    } catch (cause) {
      const current = view.effort ?? previous;
      const label = (option: ConversationModel, value: string) => option.options.find((item) => item.value === value)?.label ?? value;
      // A slow agent may still make the change, so only a refusal can say which effort stays.
      const text = cause instanceof Error && /timed out/.test(cause.message)
        ? `Couldn't confirm effort ${choice.label} yet; the menu shows the effort ${view.agentName} reports.`
        : `Couldn't set effort to ${choice.label}; still ${label(current, current.current)}.`;
      view.entries.push({ kind: 'notice', text });
      throw new ModelChangeError(text, { cause });
    } finally {
      delete session.pendingModel;
      if (view.status === 'changing-model') view.status = 'ready';
      this.publish(cwd);
      this.advanceQueue(cwd, session);
    }
  }

  /** Switches what the agent may do without asking. Only modes the agent offers; model and effort stay. */
  async changeMode(cwd: string, id: string, value: string): Promise<void> {
    const session = this.requireReady(cwd, id);
    const view = session.snapshot;
    const previous = view.mode;
    const choice = previous?.options.find((option) => option.value === value);
    if (!previous || !choice) throw new ConversationError('Choose a mode the agent offers.', 400);
    view.status = 'changing-model';
    this.publish(cwd);
    try {
      await session.adapter!.setMode(value);
    } catch (cause) {
      const current = view.mode ?? previous;
      const label = current.options.find((option) => option.value === current.current)?.label ?? current.current;
      // A slow agent may still make the switch, so only a refusal can say which mode stays.
      const text = cause instanceof Error && /timed out/.test(cause.message)
        ? `Couldn't confirm the switch to ${choice.label} yet; the menu shows the mode ${view.agentName} reports.`
        : `Couldn't switch to ${choice.label}; still ${label}.`;
      view.entries.push({ kind: 'notice', text });
      throw new ModelChangeError(text, { cause });
    } finally {
      if (view.status === 'changing-model') view.status = 'ready';
      this.publish(cwd);
      this.advanceQueue(cwd, session);
    }
  }

  private applyPendingConfig(session: Conversation): void {
    const pending = session.pendingModel!;
    session.modelConfigId = pending.configId;
    session.snapshot.model = pending.model;
    session.effortConfigId = pending.effortConfigId;
    session.snapshot.effort = pending.effort;
  }

  async stopTurn(cwd: string, id: string, turnId: string): Promise<void> {
    const session = this.sessions.get(cwd);
    if (!session || session.snapshot.id !== id) return;
    const view = session.snapshot;
    if (view.status !== 'working' || view.turnId !== turnId) return;
    view.status = 'stopping';
    this.stopPermissions(view);
    this.publish(cwd);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([session.adapter!.cancelTurn(), session.turn]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('The agent did not finish stopping.')), this.cancelTimeout);
        }),
      ]);
      if (view.status === 'stopping') {
        view.status = 'ready';
        // Stop pauses what waits; Send now asked for the queue to go on.
        if (!session.queueAfterStop && view.queue?.length) view.queuePaused = true;
      }
    } catch {
      try {
        await this.close(cwd, session);
        view.entries.push({ kind: 'notice', text: 'The agent did not finish stopping.' });
      } catch {
        view.entries.push({ kind: 'notice', text: 'The app could not confirm that the agent stopped. Check the agent process before starting again.' });
      }
      this.markEnded(session);
    } finally {
      clearTimeout(timer);
      session.queueAfterStop = false;
      this.finishEntries(view);
      this.publish(cwd);
      this.advanceQueue(cwd, session);
    }
  }

  private stopPermissions(view: ConversationSnapshot): void {
    for (const entry of view.entries) {
      if ((entry.kind === 'permission' || entry.kind === 'question') && entry.status === 'waiting') {
        entry.status = 'stopped';
      }
    }
  }

  private finishEntries(view: ConversationSnapshot): void {
    this.stopPermissions(view);
    for (const entry of view.entries) {
      if (entry.kind === 'activity' && (entry.status === 'pending' || entry.status === 'in_progress')) entry.status = 'stopped';
    }
  }

  private markEnded(session: Conversation): void {
    session.canReceive = false;
    session.snapshot.status = 'ended';
    this.finishEntries(session.snapshot);
    for (const entry of session.snapshot.entries) {
      if (entry.kind === 'sign-in' && (entry.status === 'waiting' || entry.status === 'opened')) {
        entry.status = 'stopped';
        delete entry.url;
      }
    }
  }

  async endWorkspace(cwd: string, forget = false): Promise<void> {
    const session = this.sessions.get(cwd);
    if (session) {
      this.markEnded(session);
      this.publish(cwd);
      void this.close(cwd, session).catch(() => undefined);
    }
    await Promise.all([...this.closing].filter(([, workspace]) => workspace === cwd).map(([close]) => close));
    if (forget) {
      const record = this.recordPath(cwd);
      if (record) rmSync(record, { force: true });
      this.sessions.delete(cwd);
      this.publish(cwd);
    }
  }

  async whileClosingWorkspace<T>(cwd: string, operation: () => Promise<T>): Promise<T> {
    if (this.ending.has(cwd)) throw new ConversationError('The workspace is closing.', 409);
    this.ending.add(cwd);
    try {
      return await operation();
    } finally {
      this.ending.delete(cwd);
      // A close that failed leaves the conversation running: what waits goes on.
      const session = this.sessions.get(cwd);
      if (session) this.advanceQueue(cwd, session);
    }
  }

  private close(cwd: string, session: Conversation): Promise<void> {
    if (session.snapshot.status !== 'ended') {
      this.markEnded(session);
      if (this.sessions.get(cwd) === session) this.publish(cwd);
    }
    if (!session.close) {
      const close = Promise.resolve().then(() => session.adapter?.stop());
      this.closing.set(close, cwd);
      session.close = close.finally(() => this.closing.delete(close));
    }
    return session.close;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.allSettled([
      ...[...this.sessions].map(([cwd, session]) => this.close(cwd, session)),
      ...this.closing.keys(),
    ]);
  }
}
