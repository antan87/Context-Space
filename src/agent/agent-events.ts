/**
 * What an agent says and does, turned into the entries and the state of its chat.
 *
 * `listenToAgent` is the only entry point. Nothing here saves the chat, or starts or stops anything: a listener
 * changes the chat and calls `changed`, and `conversations.ts` decides what follows.
 */
import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import type { AcpCliAdapter } from './AcpCliAdapter.js';
import { modelOption, optionChoices } from './acp/content.js';
import type { AcpActivity, AcpBackgroundEnd, AcpStepOutput } from './acp/content.js';
import type { AcpApprovalRequest, AcpQuestionRequest, AcpSignInRequest } from './acp/pending-requests.js';
import type { AcpHistoryEntry, AcpMcpStatus } from './acp/session-updates.js';
import type { AcpSubagentSnapshot } from './acp/subagents.js';
import { describeQuestion } from './describe-question.js';
import { filesFromNote, saveAgentPicture } from './conversation-files.js';
import { classifyConversationCommands } from './conversation-commands.js';
import { formatAuthorLabel, stripContextSpaceEnvelopes } from './conversation-room-relay.js';
import { isLeftRunning, joinFiles } from './conversation-types.js';
import type {
  ConversationActivity, ConversationEntry, ConversationFile, ConversationLimits, ConversationMcpProblem, ConversationModel,
  ConversationPermission, ConversationQuestion, ConversationSignIn,
  ConversationSubagentTraceEntry, RoomEntryMeta, StepOutput,
} from './conversation-types.js';
import { isContextSpaceSessionServer } from './acp-mcp-config.js';
import {
  appendEntry, finishEntries, noteChangedFiles, participantModelLabel, spliceEntry,
} from './conversation-room.js';
import type { ConversationRoom, ParticipantSession } from './conversation-room.js';
import { stepTimes } from './step-clock.js';
import { testCommand, testCounts, type TestTimes } from './test-runs.js';
import { TRY_AGAIN_MS } from './usage-limits.js';

const TELL_OUTPUT_EVERY_MS = 500;
const FILE_CHANGE_TOOLS: ReadonlySet<string> = new Set(['edit', 'delete', 'move']);

/** One agent in one chat, as its listeners see it. */
export interface AgentInRoom {
  cwd: string;
  room: ConversationRoom;
  participant: ParticipantSession;
  adapter: AcpCliAdapter;
  /** The workspace's own skills with their descriptions, to tell them from the agent's commands. */
  skills: Map<string, string[]>;
  /** The agent replays a chat that is already on the screen, so what it replays is not added again. */
  ignoreReplayedHistory: boolean;
  /** Tells everyone who watches this chat that it changed. */
  changed: () => void;
  /** Saves the chat. The end of a turn does that too, but not everything happens in one. */
  save: () => void;
  /** Keeps what a step wrote. */
  writeOutput: (entryId: string, text: string, replaces: boolean) => void;
  /** What a step wrote so far, as text to read. */
  readOutput: (entryId: string) => StepOutput | null;
  testTimes: TestTimes;
  /** The agent named its models and efforts. */
  learnedConfig: () => void;
}

function filesOf(entry: ConversationEntry | undefined): ConversationFile[] | undefined {
  return entry?.kind === 'activity' ? entry.files : undefined;
}

function outputOf(entry: ConversationEntry | undefined): Pick<ConversationActivity, 'output'> {
  return entry?.kind === 'activity' && entry.output ? { output: entry.output } : {};
}

/** Says of a command that runs tests how long they took before, and once it is over how they came out. Output can come after the end. */
function noteTests({ cwd, readOutput, testTimes }: AgentInRoom, step: ConversationActivity, outputId: string): void {
  // A step can turn out to be another command than it seemed at first.
  delete step.tests;
  delete step.lastSeconds;
  const tests = step.tool === 'execute' ? testCommand(step.title) : undefined;
  // The same words in another folder run other tests.
  const command = tests && step.folder && step.folder !== cwd ? `cd ${step.folder} && ${tests}` : tests;
  if (!command || step.status === 'stopped') return;
  if (step.status === 'pending' || step.status === 'in_progress') {
    const last = testTimes.last(cwd, command);
    if (last) step.lastSeconds = last;
    return;
  }
  const output = step.output ? readOutput(outputId) : null;
  // The part of a long output that is no longer kept can have had failures in it.
  const counts = output && !output.cut ? testCounts(output.text) : undefined;
  if (counts) step.tests = counts;
  // One that broke before any test ran says nothing about how long they take.
  if (step.startedAt === undefined || step.endedAt === undefined || (step.status === 'failed' && !counts)) return;
  const seconds = Math.round((step.endedAt - step.startedAt) / 1000);
  if (seconds > 0) testTimes.took(cwd, command, seconds, step.endedAt);
}

/** The same for the steps of a helper, which come anew with everything it does: only what changed is looked at again. */
function noteHelperTests(agent: AgentInRoom, trace: ConversationSubagentTraceEntry[], before: ConversationSubagentTraceEntry[] = []): void {
  const known = new Map(before.flatMap((step) => step.kind === 'activity' ? [[step.outputId, step] as const] : []));
  for (const step of trace) {
    if (step.kind !== 'activity') continue;
    const same = known.get(step.outputId);
    if (same?.title === step.title && same.tool === step.tool && same.folder === step.folder && same.status === step.status && same.output === step.output) {
      if (same.tests) step.tests = same.tests;
      if (same.lastSeconds) step.lastSeconds = same.lastSeconds;
    } else noteTests(agent, step, step.outputId);
  }
}

/** Keeps what a step wrote, and marks the step as having more to read. False when the chat has no such step. */
function takeOutput(agent: AgentInRoom, entryId: string | undefined, { text, replaces }: AcpStepOutput): boolean {
  const { room, writeOutput } = agent;
  const entry = entryId ? room.entries[room.entryMeta.findIndex((meta) => meta.entryId === entryId)] : undefined;
  if (entry?.kind !== 'activity') return false;
  writeOutput(entryId!, text, replaces);
  entry.output = (entry.output ?? 0) + 1;
  if (entry.status === 'completed' || entry.status === 'failed') noteTests(agent, entry, entryId!);
  return true;
}

/**
 * A replayed message shows as the person wrote it. Every note in the app's own envelope is cut, also one still
 * arriving at the end, and also when the agent replays two turns as one; a bare tag the person typed stays.
 */
export function withoutNotes(text: string): string {
  return stripContextSpaceEnvelopes(text);
}

/** The words of an MCP status message, without the quote and bold marks the bridge wraps them in. */
export function mcpDetail(text: string): string {
  return text.split(/\r?\n/).map((line) => line.replace(/^\s*>\s?/, '')).join(' ')
    .replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** Adds a line from the app about this agent to its chat. */
export function noticeAbout(
  { room, participant, changed }: Pick<AgentInRoom, 'room' | 'participant' | 'changed'>,
  text: string,
): void {
  appendEntry(room, { kind: 'notice', text }, { authorLabel: participant.alias, participantId: participant.id, authorHarness: participant.agent });
  changed();
}

/** Listens to everything an agent reports, from its start until it is closed. */
export function listenToAgent(agent: AgentInRoom): void {
  listenForErrors(agent);
  listenForRequests(agent);
  listenForState(agent);
  listenForReplies(agent);
  listenForHistory(agent);
}

/** What went wrong. Some agents also write the error as their answer; it is then shown once, as a notice. */
function listenForErrors(agent: AgentInRoom): void {
  const { room, participant, adapter, changed } = agent;
  adapter.on('error', (error: Error) => {
    if (participant.inFlightTurn) {
      const start = Math.max(0, participant.inFlightTurn.replyStart);
      const ownedIndices: number[] = [];
      for (let idx = start; idx < room.entries.length; idx += 1) {
        const candidate = room.entries[idx];
        const candidateMeta = room.entryMeta[idx];
        if (
          candidate?.kind === 'agent'
          && candidateMeta?.participantId === participant.id
          && candidateMeta.turnModeLabel !== 'agent-to-agent'
        ) {
          ownedIndices.push(idx);
        }
      }
      const matchesError = (text: string) =>
        Boolean(text) && (error.message === text || error.message.endsWith(`failed: ${text}`));
      if (ownedIndices.length > 0) {
        const combined = ownedIndices.map((idx) => (room.entries[idx] as { text: string }).text).join('').trim();
        if (matchesError(combined)) {
          const targetIdx = ownedIndices.pop()!;
          room.entries[targetIdx] = { kind: 'notice', text: error.message };
          for (const extraIdx of ownedIndices.reverse()) spliceEntry(room, extraIdx);
          changed();
          return;
        }
        const lastIdx = ownedIndices.at(-1)!;
        const lastTrimmed = (room.entries[lastIdx] as { text: string }).text.trim();
        if (matchesError(lastTrimmed)) {
          room.entries[lastIdx] = { kind: 'notice', text: error.message };
          changed();
          return;
        }
      }
    }
    noticeAbout(agent, error.message);
  });
  adapter.on('system', (text: string, context?: { approvalRequestId: string }) => {
    if (!context?.approvalRequestId) noticeAbout(agent, text);
  });
}

/** What the agent asks the person: a permission, a question, or a page to sign in on. */
function listenForRequests(agent: AgentInRoom): void {
  const { room, participant, adapter, changed } = agent;
  const ownedEntry = <T extends ConversationEntry>(
    predicate: (entry: ConversationEntry, index: number) => entry is T,
  ): T | undefined => {
    for (let i = 0; i < room.entries.length; i += 1) {
      const entry = room.entries[i]!;
      if (room.entryMeta[i]?.participantId === participant.id && predicate(entry, i)) return entry;
    }
    return undefined;
  };

  adapter.on('approval_request', ({ requestId, card, childSessionId }: AcpApprovalRequest) => {
    const allowChildReady = Boolean(childSessionId) && participant.status === 'ready';
    if (!participant.canReceive || (participant.status !== 'working' && !allowChildReady)) {
      adapter.respondToApproval(requestId, 'deny');
      return;
    }
    appendEntry(
      room,
      { kind: 'permission', requestId, status: 'waiting', ...card, ...(childSessionId ? { childSessionId } : {}) },
      { participantId: participant.id, authorLabel: formatAuthorLabel(participant.alias, participant.role), authorHarness: participant.agent, authorRole: participant.role },
    );
    changed();
  });
  adapter.on('approval_withdrawn', (requestId: string) => {
    if (!participant.canReceive) return;
    const entry = ownedEntry((candidate): candidate is ConversationPermission =>
      candidate.kind === 'permission' && candidate.requestId === requestId && candidate.status === 'waiting');
    if (!entry) return;
    entry.status = 'stopped';
    changed();
  });
  adapter.on('question_request', ({ requestId, request, childSessionId }: AcpQuestionRequest) => {
    const allowChildReady = Boolean(childSessionId) && participant.status === 'ready';
    if (!participant.canReceive || (participant.status !== 'working' && !allowChildReady)) {
      adapter.respondToQuestion(requestId, { action: 'decline' });
      return;
    }
    appendEntry(
      room,
      { kind: 'question', requestId, status: 'waiting', ...describeQuestion(request), ...(childSessionId ? { childSessionId } : {}) },
      { participantId: participant.id, authorLabel: formatAuthorLabel(participant.alias, participant.role), authorHarness: participant.agent, authorRole: participant.role },
    );
    changed();
  });
  adapter.on('question_withdrawn', (requestId: string) => {
    if (!participant.canReceive) return;
    const entry = ownedEntry((candidate): candidate is ConversationQuestion =>
      candidate.kind === 'question' && candidate.requestId === requestId && candidate.status === 'waiting');
    if (!entry) return;
    entry.status = 'withdrawn';
    changed();
  });
  // A page to open is not tied to a turn: Claude asks after its `/mcp reconnect` reply, and at the start.
  adapter.on('sign_in_request', ({ requestId, message, url, host }: AcpSignInRequest) => {
    if (!participant.canReceive) {
      adapter.respondToSignIn(requestId, 'decline');
      return;
    }
    appendEntry(
      room,
      { kind: 'sign-in', requestId, message, host, url, status: 'waiting' },
      { participantId: participant.id, authorLabel: formatAuthorLabel(participant.alias, participant.role), authorHarness: participant.agent, authorRole: participant.role },
    );
    changed();
  });
  const signIn = (requestId: string) => ownedEntry((candidate): candidate is ConversationSignIn =>
    candidate.kind === 'sign-in' && candidate.requestId === requestId);
  adapter.on('sign_in_withdrawn', (requestId: string) => {
    const entry = signIn(requestId);
    if (!participant.canReceive || !entry || (entry.status !== 'waiting' && entry.status !== 'opened')) return;
    entry.status = entry.status === 'waiting' ? 'withdrawn' : 'stopped';
    delete entry.url;
    changed();
  });
  adapter.on('sign_in_complete', (requestId: string) => {
    const entry = signIn(requestId);
    if (!participant.canReceive || !entry || (entry.status !== 'waiting' && entry.status !== 'opened')) return;
    entry.status = 'finished';
    delete entry.url;
    changed();
  });
}

/** The agent itself: its commands, model, mode, memory and limits, and the servers it could not reach. */
function listenForState(agent: AgentInRoom): void {
  const { participant, adapter, skills, changed, learnedConfig } = agent;
  adapter.on('mcp_status', ({ servers, status, text }: AcpMcpStatus) => {
    if (!participant.canReceive) return;
    const detail = mcpDetail(text);
    const kind: ConversationMcpProblem['status'] = status === 'failed' || status === 'needs-auth' ? status : 'other';
    const reported = servers.map((server): ConversationMcpProblem => ({
      server, contextSpace: isContextSpaceSessionServer(server), status: kind, ...(detail ? { detail } : {}),
    }));
    participant.mcpProblems = [...(participant.mcpProblems ?? []).filter(({ server }) => !servers.includes(server)), ...reported];
    changed();
  });
  adapter.on('commands', (commands: AvailableCommand[]) => {
    if (!participant.canReceive) return;
    participant.commands = classifyConversationCommands(commands, participant.agent, skills);
    changed();
  });
  adapter.on('config', (options: SessionConfigOption[], lateModelValue?: string) => {
    if (!participant.canReceive) return;
    const config = modelOption(options);
    if (!config) return;
    const model = optionChoices(config);
    const effortConfig = options.find((option) => option.type === 'select' && option.category === 'thought_level');
    const effort = effortConfig?.type === 'select' ? optionChoices(effortConfig) : null;
    if (participant.settingChange && lateModelValue === undefined) {
      participant.pendingModel = { configId: config.id, model, effortConfigId: effortConfig?.id, effort };
      return;
    }
    // This report is newer than one that still waits for a change to finish.
    delete participant.pendingModel;
    participant.modelConfigId = config.id;
    participant.effortConfigId = effortConfig?.id;
    participant.model = model;
    participant.effort = effort;
    learnedConfig();
    if (lateModelValue !== undefined) {
      const failure = participant.failedModelChanges.get(lateModelValue);
      if (failure && model.current !== failure.previous) {
        const label = model.options.find((option) => option.value === model.current)?.label ?? model.current;
        failure.notice.text = `Switched to ${label} after all.`;
      }
      participant.failedModelChanges.delete(lateModelValue);
    }
    changed();
  });
  adapter.on('memory', (used: number | null) => {
    if (!participant.canReceive) return;
    participant.memoryTokens = used;
    participant.memorySize = null;
    changed();
  });
  adapter.on('quota', (quota: { contextWindow?: { usedTokens?: number; maxTokens?: number } }) => {
    if (!participant.canReceive) return;
    const size = quota.contextWindow?.maxTokens;
    participant.memorySize = typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : null;
    changed();
  });
  adapter.on('limits', (limits: ConversationLimits) => {
    if (!participant.canReceive) return;
    const now = Date.now();
    if (limits.status === 'reached') {
      participant.quotaReplyReachedAt = undefined;
      participant.limits = { ...limits, reportedAt: now };
    } else if (participant.quotaReplyReachedAt !== undefined && now - participant.quotaReplyReachedAt < TRY_AGAIN_MS) {
      participant.limits = {
        ...limits,
        status: 'reached',
        resetsAt: null,
        reportedAt: participant.quotaReplyReachedAt,
      };
    } else {
      participant.quotaReplyReachedAt = undefined;
      participant.limits = { ...limits, reportedAt: now };
    }
    changed();
  });
  adapter.on('modes', (choices: ConversationModel | null) => {
    if (participant.canReceive) participant.mode = choices;
  });
  adapter.on('mode', (name: string | null) => {
    if (!participant.canReceive) return;
    participant.modeName = name;
    changed();
  });
}

/** Saves pictures an agent sent. One that can't be saved is told in the chat. */
function savePictures(agent: AgentInRoom, pictures: readonly string[]): ConversationFile[] {
  const { cwd, participant } = agent;
  return pictures.flatMap((data) => {
    try {
      return [saveAgentPicture(cwd, data)];
    } catch (error) {
      noticeAbout(agent, `Could not show a picture from ${participant.alias}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  });
}

/** The answer while it is written: words, pictures, steps and helpers. */
function listenForReplies(agent: AgentInRoom): void {
  const { cwd, room, participant, adapter, ignoreReplayedHistory, changed } = agent;
  const agentMeta = () => ({
    participantId: participant.id,
    authorLabel: formatAuthorLabel(participant.alias, participant.role),
    authorHarness: participant.agent,
    ...(participantModelLabel(participant) ? { authorModelLabel: participantModelLabel(participant) } : {}),
    authorRole: participant.role,
  });
  /** The reply this agent is writing: its newest entry of this turn. Others may write at the same time, so it need not be the last one in the chat. */
  const openReply = () => {
    const start = participant.inFlightTurn?.replyStart ?? room.entries.length - 1;
    let index = room.entries.length - 1;
    while (index >= start && room.entryMeta[index]?.participantId !== participant.id) index--;
    const entry = index >= start ? room.entries[index] : undefined;
    return entry?.kind === 'agent' && room.entryMeta[index]?.turnModeLabel !== 'agent-to-agent' ? entry : undefined;
  };

  adapter.on('message', (text: string) => {
    if (!participant.canReceive || participant.status !== 'working') return;
    const reply = openReply();
    // Pictures are drawn after an entry's words, so words that follow one start a new entry and the order stays.
    if (reply && !reply.files) {
      reply.text += text;
      room.entryMeta[room.entries.lastIndexOf(reply)]!.updatedAt = Date.now();
    }
    else if (!reply || text.trim()) appendEntry(room, { kind: 'agent', text }, agentMeta());
    changed();
  });
  adapter.on('picture', (data: string) => {
    if (!participant.canReceive || participant.status !== 'working') return;
    const files = savePictures(agent, [data]);
    if (!files.length) return;
    const reply = openReply();
    if (reply) reply.files = joinFiles(reply.files, files);
    else appendEntry(room, { kind: 'agent', text: '', files }, agentMeta());
    changed();
  });
  const activities = new Map<string, string>();
  /** Every step by the agent's id for it, also of earlier turns: a command in the background can still write. */
  const steps = new Map<string, string>();
  adapter.on('activity', ({ title, id, status, paths, kind, description, folder, background, pictures = [] }: AcpActivity) => {
    if (!participant.canReceive || participant.status !== 'working') return;
    const saved = savePictures(agent, pictures);
    const trackedEntryId = activities.get(id);
    const existingIndex = trackedEntryId
      ? room.entryMeta.findIndex((meta) => meta.entryId === trackedEntryId)
      : -1;
    const before = room.entries[existingIndex];
    const files = joinFiles(filesOf(before), saved);
    const entry: ConversationActivity = {
      kind: 'activity', id, title, status, paths, tool: kind,
      ...(description ? { description } : {}),
      ...(folder ? { folder } : {}),
      ...stepTimes(before?.kind === 'activity' ? before : undefined, status),
      // It began when it was started, not when the agent went on without it.
      ...(background ? { background, ...(before?.kind === 'activity' && before.startedAt !== undefined ? { startedAt: before.startedAt } : {}) } : {}),
      ...outputOf(before),
      ...(files.length ? { files } : {}),
    };
    if (existingIndex >= 0) {
      room.entries[existingIndex] = entry;
    } else {
      const meta = appendEntry(
        room,
        entry,
        {
          participantId: participant.id,
          authorLabel: formatAuthorLabel(participant.alias, participant.role),
          authorHarness: participant.agent,
          authorRole: participant.role,
        },
      );
      activities.set(id, meta.entryId);
      steps.set(id, meta.entryId);
    }
    noteTests(agent, entry, activities.get(id)!);
    if (status === 'completed' && FILE_CHANGE_TOOLS.has(kind)) noteChangedFiles(cwd, room, participant, paths);
    changed();
  });
  let telling: ReturnType<typeof setTimeout> | undefined;
  /** A command can write many times a second, and nobody reads that fast. */
  const tellSoon = () => {
    telling ??= setTimeout(() => {
      telling = undefined;
      changed();
    }, TELL_OUTPUT_EVERY_MS).unref();
  };
  adapter.on('step_output', (output: AcpStepOutput) => {
    const entryId = steps.get(output.id);
    if (!participant.canReceive || !takeOutput(agent, entryId, output)) return;
    // Claude leaves a command at pending until it ends, but one that writes is running.
    const entry = room.entries[room.entryMeta.findIndex((meta) => meta.entryId === entryId)];
    if (participant.status === 'working' && entry?.kind === 'activity' && entry.status === 'pending') entry.status = 'in_progress';
    tellSoon();
  });
  adapter.on('background_ended', ({ id, status }: AcpBackgroundEnd) => {
    const entryId = steps.get(id);
    const entry = entryId ? room.entries[room.entryMeta.findIndex((meta) => meta.entryId === entryId)] : undefined;
    if (!participant.canReceive || !entry || !isLeftRunning(entry)) return;
    entry.status = status;
    entry.endedAt = Date.now();
    noteTests(agent, entry, entryId!);
    agent.save();
    changed();
  });
  adapter.on('subagent_update', (update: AcpSubagentSnapshot, output?: AcpStepOutput) => {
    if (!participant.canReceive || (ignoreReplayedHistory && update.replayed)) return;
    const existing = participant.subagents.get(update.sessionId);
    const anchorEntryIndex = existing?.anchorEntryIndex ?? Math.max(0, room.entries.length - 1);
    const { replayed: _replayed, ...fields } = update;
    const trace = fields.trace.map((entry) => entry.kind === 'activity' ? { ...entry, paths: [...entry.paths] } : { ...entry });
    if (output) agent.writeOutput(output.id, output.text, output.replaces);
    noteHelperTests(agent, trace, existing?.trace);
    participant.subagents.set(update.sessionId, {
      ...fields,
      participantId: participant.id,
      participantLabel: participant.alias,
      participantHarness: participant.agent,
      anchorEntryIndex,
      trace,
    });
    if (output) tellSoon();
    else changed();
  });
  adapter.on('subagent_removed', (sessionId: string) => {
    if (!participant.canReceive) return;
    if (participant.subagents.delete(sessionId)) changed();
  });
  adapter.on('idle', () => activities.clear());
}

/** A chat the agent replays when it continues an earlier session. */
function listenForHistory(agent: AgentInRoom): void {
  const { cwd, room, participant, adapter, ignoreReplayedHistory, changed } = agent;
  const replayed = new Map<string, string>();
  const replayedUser = new Map<string, string>();
  adapter.on('history', (entry: AcpHistoryEntry) => {
    if (ignoreReplayedHistory || !participant.canReceive || participant.status !== 'starting' || entry.role === 'thought') return;
    if (entry.role === 'output') {
      takeOutput(agent, replayed.get(entry.output.id), entry.output);
    } else if (entry.role === 'activity') {
      const { title, id, status, paths, kind, description, folder, pictures = [] } = entry.activity;
      const saved = savePictures(agent, pictures);
      const trackedEntryId = replayed.get(id);
      const existingIndex = trackedEntryId
        ? room.entryMeta.findIndex((meta) => meta.entryId === trackedEntryId)
        : -1;
      const files = joinFiles(filesOf(room.entries[existingIndex]), saved);
      const nextEntry: ConversationActivity = {
        kind: 'activity', id, title, status, paths, tool: kind,
        ...(description ? { description } : {}),
      ...(folder ? { folder } : {}),
        ...outputOf(room.entries[existingIndex]),
        ...(files.length ? { files } : {}),
      };
      if (existingIndex >= 0) {
        room.entries[existingIndex] = nextEntry;
      } else {
        const meta = appendEntry(
          room,
          nextEntry,
          {
            participantId: participant.id,
            authorLabel: formatAuthorLabel(participant.alias, participant.role),
            authorHarness: participant.agent,
            authorRole: participant.role,
          },
        );
        replayed.set(id, meta.entryId);
      }
      noteTests(agent, nextEntry, replayed.get(id)!);
    } else {
      const text = 'text' in entry ? entry.text : '';
      const pictures = 'picture' in entry ? savePictures(agent, [entry.picture]) : [];
      if ('picture' in entry && !pictures.length) {
        changed();
        return;
      }
      const last = room.entries.at(-1);
      const lastMeta = room.entryMeta.at(-1);
      const canMerge = last?.kind === entry.role && lastMeta?.participantId === participant.id
        && !(entry.role === 'agent' && last.files && text);
      let targetMeta: RoomEntryMeta;
      if (canMerge && lastMeta) {
        last.text += text;
        targetMeta = lastMeta;
      } else {
        targetMeta = appendEntry(
          room,
          { kind: entry.role, text },
          {
            replayed: true,
            participantId: participant.id,
            authorLabel: entry.role === 'user' ? 'You' : formatAuthorLabel(participant.alias, participant.role),
            ...(entry.role === 'agent'
              ? {
                authorHarness: participant.agent,
                ...(participantModelLabel(participant) ? { authorModelLabel: participantModelLabel(participant) } : {}),
                authorRole: participant.role,
              }
              : {}),
          },
        );
      }
      const current = room.entries.at(-1);
      if (entry.role === 'user' && current?.kind === 'user') {
        const raw = (canMerge ? replayedUser.get(targetMeta.entryId) ?? '' : '') + text;
        replayedUser.set(targetMeta.entryId, raw);
        current.text = withoutNotes(raw);
        // The note names every attached file; the pictures also come back as blocks and are found by the same id.
        // The note comes first: only it knows which name the person gave a picture that was saved under two.
        const files = joinFiles(filesFromNote(cwd, raw), joinFiles(current.files, pictures));
        if (files.length) current.files = files;
      } else if (pictures.length && current?.kind === 'agent') {
        current.files = joinFiles(current.files, pictures);
      }
    }
    changed();
  });
  adapter.on('history_end', () => {
    if (ignoreReplayedHistory || !participant.canReceive) return;
    finishEntries(room, participant.id);
    changed();
  });
}
