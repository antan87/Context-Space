export interface ConversationCommand {
  invocation: string;
  description: string;
  kind: 'workspace' | 'command' | 'plugin';
  clash: boolean;
}

export interface ConversationPermission {
  kind: 'permission';
  requestId: string;
  operation: 'command' | 'edit' | 'tool' | 'access' | 'network' | 'other';
  detailKind: 'command' | 'text';
  detail: string;
  fileCount?: number;
  command?: string;
  allowOnce: boolean;
  scope: 'once' | 'turn';
  unknown: boolean;
  /**
   * With `command`, all that the request holds, for who must see it whole: `detail` leaves out and shortens. Null when that is
   * too long to keep, and absent when the agent did not send what it would do.
   */
  full?: string | null;
  status: 'waiting' | 'allowed' | 'denied' | 'not-run' | 'stopped';
  text?: string;
  /** Present when requested by a child subagent session; survives parent turn end/cancel. */
  childSessionId?: string;
}

const permissionAction: Record<Exclude<ConversationPermission['operation'], 'edit'>, string> = {
  command: 'to run a command',
  tool: 'to use a tool',
  access: 'for more access',
  network: 'to reach the internet',
  other: 'for permission',
};

export function permissionHeading(
  entry: Pick<ConversationPermission, 'operation' | 'status' | 'fileCount' | 'detail' | 'unknown'>,
  name: string,
): string {
  const verb = entry.status === 'waiting' ? 'asks' : 'asked';
  if (entry.operation === 'edit') {
    const count = entry.fileCount ?? (entry.unknown ? 0 : entry.detail.split('\n').filter(Boolean).length);
    return `${name} ${verb} to change ${count > 1 ? `${count} files` : 'a file'}`;
  }
  return `${name} ${verb} ${permissionAction[entry.operation]}`;
}

export interface ConversationQuestionChoice {
  value: string;
  label: string;
  description?: string;
}

export interface ConversationQuestionField {
  key: string;
  kind: 'choice' | 'multi-choice' | 'text' | 'number' | 'integer' | 'boolean';
  title?: string;
  description?: string;
  required: boolean;
  choices?: ConversationQuestionChoice[];
  defaultValue?: string | number | boolean | string[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  format?: 'email' | 'uri' | 'date' | 'date-time';
  /** True when the agent marks the field secret (e.g. Codex isSecret); must be masked and never stored. */
  secret?: boolean;
  /** Present when this free-text field is the "Other" companion of a choice/multi-choice field. */
  customAnswerFor?: string;
}

export interface ConversationQuestion {
  kind: 'question';
  requestId: string;
  message: string;
  fields: ConversationQuestionField[];
  answerable: boolean;
  status: 'waiting' | 'answered' | 'skipped' | 'stopped' | 'withdrawn';
  answer?: string;
  /** Present when requested by a child subagent session; survives parent turn end/cancel. */
  childSessionId?: string;
}

export const MAX_QUESTION_PATTERN_LENGTH = 500;

export function isValidQuestionPattern(pattern: string): boolean {
  if (pattern.length > MAX_QUESTION_PATTERN_LENGTH) return false;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

export function matchesQuestionPattern(pattern: string, value: string): boolean {
  if (pattern.length > MAX_QUESTION_PATTERN_LENGTH) return false;
  try {
    return new RegExp(pattern).test(value);
  } catch {
    return false;
  }
}

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isValidQuestionFormat(
  format: NonNullable<ConversationQuestionField['format']>,
  value: string,
): boolean {
  if (format === 'email') {
    if (!value || value.length > 254 || /[\s\u0000-\u001f\u007f]/.test(value) || value.includes('..')) return false;
    const at = value.indexOf('@');
    if (at <= 0 || at !== value.lastIndexOf('@') || at > 64) return false;
    const local = value.slice(0, at);
    const domain = value.slice(at + 1);
    if (local.startsWith('.') || local.endsWith('.') || !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;
    if (domain.length > 253 || !domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return false;
    return domain.split('.').every((label) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label));
  }
  if (format === 'uri') {
    if (!value || /[\s\u0000-\u001f\u007f]/.test(value)) return false;
    try {
      const parsed = new URL(value);
      return parsed.protocol.length > 1;
    } catch {
      return false;
    }
  }
  if (format === 'date') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    return isRealCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  if (format === 'date-time') {
    const match = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/.exec(value);
    if (!match) return false;
    if (!isRealCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))) return false;
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (hour > 23 || minute > 59 || second > 60) return false;
    if (match[7]) {
      const offsetHour = Number(match[8]);
      const offsetMinute = Number(match[9]);
      if (offsetHour > 23 || offsetMinute > 59) return false;
    }
    return true;
  }
  return false;
}

export function questionFormatError(format: NonNullable<ConversationQuestionField['format']>): string {
  switch (format) {
    case 'email':
      return 'Enter a valid email address.';
    case 'uri':
      return 'Enter a valid URL.';
    case 'date':
      return 'Enter a valid date (YYYY-MM-DD).';
    case 'date-time':
      return 'Enter a valid date and time.';
  }
}

export function questionHeading(
  entry: Pick<ConversationQuestion, 'status'>,
  name: string,
): string {
  return `${name} ${entry.status === 'waiting' ? 'asks' : 'asked'}`;
}

/**
 * An agent asks the person to open a web page, such as an MCP server's sign-in (ACP URL elicitation).
 * `url` is kept only while the page may still be opened; it is never saved.
 */
export interface ConversationSignIn {
  kind: 'sign-in';
  requestId: string;
  /** The agent's own words, such as "Authenticate with MCP server linear". */
  message: string;
  /** The page's host, shown so the person sees where the link goes before opening it. */
  host: string;
  url?: string;
  status: 'waiting' | 'opened' | 'finished' | 'cancelled' | 'withdrawn' | 'stopped';
}

/** A card that holds the agent until the person answers it. */
export function isWaitingForPerson(entry: ConversationEntry): entry is (ConversationQuestion | ConversationPermission | ConversationSignIn) & { status: 'waiting' } {
  return (entry.kind === 'permission' || entry.kind === 'question' || entry.kind === 'sign-in') && entry.status === 'waiting';
}

/** Nobody said anything in it, and nothing waits to be said: a new conversation takes its place. */
export function isUnusedConversation(chat: ConversationSnapshot): boolean {
  return !chat.queue?.length
    && !chat.entries.some(({ kind }) => kind === 'user' || kind === 'agent')
    && !chat.room?.participants.some(({ pendingFirstMessage }) => pendingFirstMessage);
}

/** The menu needs no transcript, form fields, commands or sign-in links. */
export function waitingPrompts(snapshot: ConversationSnapshot) {
  return snapshot.entries.flatMap((entry, index) => {
    if (!isWaitingForPerson(entry)) return [];
    const meta = snapshot.room?.entryMeta[index];
    return [{
      conversationId: snapshot.id, requestId: entry.requestId, kind: entry.kind,
      answerable: entry.kind === 'question' && entry.answerable,
      text: entry.kind === 'question' ? entry.message : entry.kind === 'permission' ? 'Permission request' : 'Sign-in required',
      by: meta?.authorLabel ?? snapshot.agentName ?? snapshot.agent,
      at: meta?.createdAt ?? 0,
    }];
  });
}

export type ConversationEntry =
  | ConversationPermission
  | ConversationQuestion
  | ConversationSignIn
  | { kind: 'user' | 'agent' | 'notice'; text: string; files?: ConversationFile[] }
  | ConversationActivity;

/** A file attached to a message, or a picture an agent sent. The bytes are in the workspace; see conversation-files.ts. */
export interface ConversationFile {
  /** The hash of the bytes. */
  id: string;
  name: string;
  size: number;
  /** The picture's type, for the kinds the chat shows; absent for every other file. */
  picture?: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
}

export const MAX_CHAT_FILES = 10;
export const MAX_CHAT_FILE_BYTES = 25 * 1024 * 1024;

/** Both lists, each file once. A later one never replaces an earlier one. */
export function joinFiles(first: readonly ConversationFile[] = [], second: readonly ConversationFile[] = []): ConversationFile[] {
  const seen = new Set<string>();
  return [...first, ...second].filter(({ id }) => !seen.has(id) && seen.add(id));
}

/** How the tests a command ran came out. */
export interface TestCounts {
  passed: number;
  failed: number;
}

/** One tool call. `tool` is the ACP tool kind (read, edit, search, execute, fetch, think, …) when the agent sent one. */
export interface ConversationActivity {
  kind: 'activity';
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'stopped';
  paths: string[];
  tool?: string;
  /** What the agent says the step is for, in a few words. A command's `title` is the command itself. */
  description?: string;
  /** Where a command runs, when its agent tells that beside the command. */
  folder?: string;
  /** When it began and ended, in milliseconds since 1970. Absent for steps replayed from a saved session or kept by an older version. */
  startedAt?: number;
  endedAt?: number;
  /** A command the agent left running, or did: it went on with something else, and the command ends by itself. */
  background?: true;
  /** Counts what the step wrote, so it changes when there is more to read. Absent without output; the text is asked for by itself. */
  output?: number;
  /** How its tests came out, when it ran some and said so. */
  tests?: TestCounts;
  /** While tests run: how many seconds the same ones took the last time. */
  lastSeconds?: number;
  /** Pictures the tool made, such as a screenshot or a generated image. */
  files?: ConversationFile[];
}

/** The command runs on, also when the agent that started it is done. */
export const isLeftRunning = (entry: ConversationEntry): entry is ConversationActivity =>
  entry.kind === 'activity' && entry.background === true && entry.status === 'in_progress';

/** What a step wrote, as text to read. */
export interface StepOutput {
  text: string;
  /** The beginning was left out. */
  cut: boolean;
}

export interface ConversationModel {
  current: string;
  options: { value: string; label: string }[];
}

/** Modes that run commands and change files without asking: Codex's Full access, Claude's Bypass permissions. */
export const FULL_ACCESS_MODES: ReadonlySet<string> = new Set(['agent-full-access', 'bypassPermissions']);

const NON_EDITING_MODES: ReadonlySet<string> = new Set(['default', 'read-only', 'plan']);

/** Modes in which an agent changes files without asking. A mode this app does not know counts as one. */
export const isEditingMode = (modeId: string): boolean => !NON_EDITING_MODES.has(modeId);

/** What an agent may do with files: change them, ask the person each time, or only read. */
export type AgentAccess = 'edits' | 'asks' | 'read-only';

/** Every agent has its own access, read from the mode it reports. Codex's "read-only" mode asks, so only Plan is read-only. */
export function agentAccess(mode: Pick<ConversationModel, 'current'> | null | undefined): AgentAccess {
  if (!mode) return 'asks';
  if (mode.current === 'plan') return 'read-only';
  return isEditingMode(mode.current) ? 'edits' : 'asks';
}

/** How much a mode lets an agent do, to tell a stricter one from a looser one: from Plan (0) to Full access (3). */
export function accessRank(mode: Pick<ConversationModel, 'current'> | null | undefined): number {
  if (mode && FULL_ACCESS_MODES.has(mode.current)) return 3;
  return ['read-only', 'asks', 'edits'].indexOf(agentAccess(mode));
}

export interface ChatAgentInfo {
  id: string;
  name: string;
  installed: boolean;
  problem?: string;
  recoveryCommand?: string;
  permissionNote?: string;
  suggested?: 'last' | 'default';
  preferred?: { model?: string; effort?: string };
  model?: ConversationModel;
  effort?: ConversationModel;
}

export interface ConversationSnapshot {
  id: string;
  agent: string;
  agentName: string;
  status: 'starting' | 'ready' | 'working' | 'stopping' | 'changing-model' | 'ended';
  entries: ConversationEntry[];
  commands: ConversationCommand[] | null;
  model: ConversationModel | null;
  /** How hard the agent thinks (Claude effort, Codex reasoning effort, Antigravity thinking level), as the agent offers it. */
  effort: ConversationModel | null;
  modeName: string | null;
  /** What the agent may do without asking, as the modes it offers; null when it reports none. */
  mode: ConversationModel | null;
  turnId?: string;
  memoryTokens: number | null;
  /** A past session the person asked to open here: its earlier turns load first. */
  resume?: { sessionId: string };
  /** The context window the agent reported with the same update; null when it did not report one. */
  memorySize?: number | null;
  /** The account's usage limits as the agent last reported them; null until it reports any. Not the context memory. */
  limits?: ConversationLimits | null;
  /** Whether this agent reports its usage limits at all (Claude, Codex, and Antigravity do). */
  limitsReported?: boolean;
  /** Whether this agent reports subagent child sessions over ACP. */
  subagentsReported?: boolean;
  /** Subagent helpers reported by active participants, sorted chronologically. Omitted when empty. */
  subagents?: ConversationSubagent[];
  /** Messages written while the agent works. They go in order, one per finished turn. */
  queue?: ConversationQueued[];
  /** Stop or a failed turn pauses the queue until the person resumes it. */
  queuePaused?: boolean;
  /** The queued message someone is editing or about to send first: nothing goes until they finish. */
  queueHold?: string | null;
  /** What the person chose to happen when a reached limit resets. Absent: nothing. */
  limitResume?: ConversationLimitResume;
  /** MCP servers the agent reported as not working, latest report per server. Absent: none reported. */
  mcpProblems?: ConversationMcpProblem[];
  /** Multi-agent room metadata and per-entry attribution; entries itself stays backwards-compatible. */
  room?: ConversationRoomSnapshot;
}

export type RoomAgentRole = 'ordinary' | 'builder' | 'reviewer' | 'architect';
export type RoomContextScope = 'short' | 'all' | 'fresh';
export type RoomAgentTalkMode = 'auto' | 'ask' | 'off';
export type RoomTurnMode = 'turns' | 'parallel';

export interface RoomParticipantSnapshot {
  id: string;
  alias: string;
  agent: string;
  agentName: string;
  status: ConversationSnapshot['status'];
  role: RoomAgentRole;
  contextScope: RoomContextScope;
  model: ConversationModel | null;
  effort: ConversationModel | null;
  mode: ConversationModel | null;
  modeName: string | null;
  turnId?: string;
  memoryTokens: number | null;
  memorySize?: number | null;
  limits?: ConversationLimits | null;
  limitsReported?: boolean;
  subagentsReported?: boolean;
  subagents?: ConversationSubagent[];
  commands: ConversationCommand[] | null;
  mcpProblems?: ConversationMcpProblem[];
  resume?: { sessionId: string };
  /** The modes the short choices "ask before edits" and "can edit" switch to, when the agent offers them. */
  accessModes?: { asks?: string; edits?: string };
  /** A mode the person chose that the agent is not in yet: it counts from its next answer, or when it is back. */
  nextMode?: string;
  /** Files this agent changed lately, newest last. */
  changedFiles?: string[];
  pendingFirstMessage?: string;
}

export interface RoomLeftParticipant {
  id: string;
  alias: string;
  agent: string;
  agentName: string;
  role: RoomAgentRole;
  leftAt: number;
}

export interface RoomEntryMeta {
  entryId: string;
  participantId?: string;
  authorLabel: string;
  authorHarness?: string;
  authorModelLabel?: string;
  authorRole?: RoomAgentRole;
  targetLabel?: string;
  turnModeLabel?: 'single' | 'turns' | 'parallel' | 'agent-to-agent';
  createdAt: number;
  /** The agents this message starts a turn of. */
  targetParticipantIds?: string[];
  /** When a reply last got more words, if it was written in parts. */
  updatedAt?: number;
  /** Here the agent began a turn by itself, such as when a command it left running ended. */
  ownTurn?: true;
  /** It came from a saved session of the agent, which does not say when it was written: `createdAt` is when it was read. */
  replayed?: true;
  /** The exchange a message between agents belongs to. */
  exchangeId?: string;
  /** On the notice that one agent took over from another that a usage limit stopped. */
  handover?: RoomHandover;
}

export interface RoomHandover {
  /** The agents as the chat names them. */
  from: string;
  fromHarness?: string;
  to: string;
  toHarness?: string;
  /** The limit in words, such as "five-hour limit". */
  limit?: string;
}

export interface RoomExchangeState {
  exchangeId: string;
  hopsUsed: number;
  hopLimit: number;
  paused: boolean;
}

export interface PendingAgentHop {
  hopId: string;
  exchangeId: string;
  fromParticipantId: string;
  fromLabel: string;
  toParticipantId: string;
  toLabel: string;
  message: string;
  reason?: 'ask' | 'hop-limit';
  status: 'waiting' | 'allowed' | 'denied' | 'cancelled';
  /** When the agent sent it (ms). Hops saved by an older version have none. */
  createdAt?: number;
  /** True once the authorized delivery actually started a turn (so un-delivered allowed hops recover on restart). */
  delivered?: boolean;
}

export interface RoomAgentSummary {
  id: string;
  alias: string;
  agent: string;
  agentName: string;
  status: ConversationSnapshot['status'];
  role: RoomAgentRole;
  contextScope: RoomContextScope;
  model: string | null;
  effort: string | null;
  access: AgentAccess;
  memoryTokens: number | null;
  memorySize: number | null;
  limitsReported: boolean;
  limits: ConversationLimits | null;
}

export interface RoomAgentsListing {
  roomId: string;
  agentTalkMode: RoomAgentTalkMode;
  turnMode: RoomTurnMode;
  callerParticipantId: string;
  /** Whether the caller may use tools that change the workspace. */
  callerMayChange: boolean;
  activeExchange: RoomExchangeState | null;
  agents: RoomAgentSummary[];
  leftAgents: RoomLeftParticipant[];
}

export interface AgentMessageDispatchResult {
  status: 'queued' | 'awaiting_approval' | 'paused' | 'blocked';
  exchangeId?: string;
  hop?: number;
  hopsRemaining?: number;
  recipients?: { id: string; alias: string }[];
  hopIds?: string[];
  reason?: string;
  /** Present only when a recipient is close to its account limit or has reached it. */
  limitNote?: string;
}

export interface ConversationRoomSnapshot {
  participants: RoomParticipantSnapshot[];
  leftParticipants: RoomLeftParticipant[];
  focusedParticipantId: string | null;
  agentTalkMode: RoomAgentTalkMode;
  turnMode: RoomTurnMode;
  /** The agent that takes over when a usage limit stops another one. Absent: the person chose none. */
  backupParticipantId?: string;
  turnOrder?: string[];
  turnSequence?: {
    sequenceId: string;
    activeParticipantId: string | null;
    activeTurnId: string | null;
    remainingParticipantIds: string[];
  } | null;
  activeExchange: RoomExchangeState | null;
  pendingHops: PendingAgentHop[];
  /** Parallel 1:1 attribution array indexed by ConversationSnapshot.entries position. */
  entryMeta: RoomEntryMeta[];
}

/** An MCP server the agent says it could not start or that needs a sign-in. A configured server alone proves nothing. */
export interface ConversationMcpProblem {
  server: string;
  /** The server the chat hands the agent (ContextSpace's tools), not one from the person's own settings. */
  contextSpace: boolean;
  status: 'failed' | 'needs-auth' | 'other';
  /** The agent's own words, when it gave any. */
  detail?: string;
}

export interface ConversationQueued {
  id: string;
  text: string;
  files?: ConversationFile[];
  targetParticipantIds?: string[];
  turnMode?: RoomTurnMode;
  /** It waits for the limit of the agent it is for, which resets then. The other messages go past it. */
  waitsUntil?: number;
}

/** Whether anything waits for its turn. A message that waits for a limit to reset holds nothing up. */
export function hasNextInQueue(queue: readonly ConversationQueued[]): boolean {
  return queue.some(({ waitsUntil }) => waitsUntil === undefined);
}

export type ConversationLimitStatus = 'ok' | 'warning' | 'reached';

/** Set by the person after a limit stopped an agent. It lives only while the app runs. */
export interface ConversationLimitResume {
  participantId: string;
  /** The limit's own name, such as "Five-hour limit"; null when the agent did not name one. */
  limit: string | null;
  resetsAt: number;
  action: 'continue' | 'notify';
  /** `missed`: the reset went by without a chance to continue. `reset`: the limit is free, as they asked to be told. */
  state: 'waiting' | 'missed' | 'reset';
}

/** One usage window of the account, such as the five-hour or the weekly limit. */
export interface ConversationLimitWindow {
  label: string;
  /** Share used, 0 to 100; null when the agent did not say. */
  usedPercent: number | null;
  /** When the window resets, in milliseconds since 1970; null when unknown. */
  resetsAt: number | null;
  status: ConversationLimitStatus;
}

/** An agent's account limits: its overall state, the reset that matters now, and each window it reported. */
export interface ConversationLimits {
  status: ConversationLimitStatus;
  resetsAt: number | null;
  windows: ConversationLimitWindow[];
  /** When the agent reported this, in milliseconds since 1970; absent in chats saved by an older version. */
  reportedAt?: number;
}

export type ConversationSubagentStatus = 'running' | 'idle' | 'needs-input' | 'done' | 'failed' | 'stopped' | 'unknown';

/** A step of a helper. `outputId` is where its output is asked for: agents choose the `id` themselves and can use one again. */
export type ConversationSubagentStep = ConversationActivity & { createdAt: number; outputId: string };

/** What a helper was asked, said, found and did, in order. */
export type ConversationSubagentTraceEntry =
  | { kind: 'task' | 'agent' | 'finding'; text: string; createdAt: number }
  | ConversationSubagentStep;

export interface ConversationSubagent {
  sessionId: string;
  parentSessionId: string;
  participantId: string;
  participantLabel: string;
  participantHarness: string;
  anchorEntryIndex: number;
  title: string;
  /** Which kind of helper it is, in its agent's words, such as "Explore". What it was asked is in the trace. */
  description?: string;
  /** The name of its model, once its agent says it. */
  model?: string;
  status: ConversationSubagentStatus;
  /** Absent, like the end, for a helper of an earlier session: nobody knows when it worked. */
  startedAt?: number;
  updatedAt: number;
  endedAt?: number;
  error?: string;
  trace: ConversationSubagentTraceEntry[];
  truncated?: boolean;
}

/** One AI account's usage as the app knows it without a chat. Agents of one kind share the account. */
export interface AccountUsage {
  agent: string;
  name: string;
  /** Whether this kind of agent reports its limits at all. */
  reported: boolean;
  limits: ConversationLimits | null;
  /** The plan as the tool names it ("Claude Pro"). Absent when it did not say. Never an email or an organisation. */
  plan?: string;
  /** When the tool itself was last asked. Absent when only chats have reported. */
  checkedAt?: number;
  /** Why the last check could not read them, in words for the person. */
  problem?: string;
}
