import * as acp from '@agentclientprotocol/sdk/unstable';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';

import { killTree } from './acp/kill-tree.js';
import type { AgentExecutionProfile, AgentSession } from '../harnesses/session.js';
import type { AgentRole } from './mcp-roles.js';
import { applyAcpMcpProcessEnv, getAcpMcpServer } from './acp-mcp-config.js';
import { CHAT_HARNESSES, getAdapterHooks, type ConversationAgent } from './acp/catalogue.js';
import { planPermission, preparePermission, type PermissionPlan } from './acp/requests.js';
import type { ChatRole, LookupContext } from './acp/types.js';
import type { NormalizedUsage, NormalizedRemainingQuota } from '../types.js';
import type { ConversationSubagent, ConversationSubagentStatus, ConversationSubagentTraceEntry } from './conversation-types.js';
import { BRAND_NAME, MCP_ROOM_URL_ENV } from '../utils/constants.js';

export type AcpSubagentSnapshot = Omit<
  ConversationSubagent,
  'participantId' | 'participantLabel' | 'participantHarness' | 'anchorEntryIndex'
> & { replayed?: boolean };

export interface AcpApprovalRequest {
  requestId: string;
  tool: string;
  input: Record<string, unknown>;
  description?: string;
  request: acp.RequestPermissionRequest;
  earlierTool?: Pick<AcpActivity, 'title' | 'kind' | 'paths'>;
  card: ReturnType<typeof preparePermission>['card'];
  childSessionId?: string;
}

export interface AcpQuestionRequest {
  requestId: string;
  request: acp.CreateElicitationRequest;
  childSessionId?: string;
}

type UrlElicitation = Extract<acp.CreateElicitationRequest, { mode: 'url' }>;

/** MCP servers the agent reported as not working, with the words of its message. */
export interface AcpMcpStatus {
  servers: string[];
  status: string;
  text: string;
}

/** An agent asks the person to open a web page, such as an MCP server's sign-in (ACP URL elicitation). */
export interface AcpSignInRequest {
  requestId: string;
  message: string;
  url: string;
  host: string;
}

/**
 * Only a web page elsewhere is offered to open: never a file, a script or an app link, an address with a
 * password in it, or a page on this computer (which could be ContextSpace's own API). The desktop app's
 * external-link rule refuses the same, so a page offered here always opens there too.
 */
export function signInPage(url: string): { url: string; host: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  if (isThisComputer(parsed.hostname)) return null;
  return { url: parsed.href, host: parsed.host };
}

/**
 * The URL parser already writes 127.1, 0x7f.1 and 2130706433 as 127.0.0.1 and [0:…:1] as [::1]; what is left
 * are trailing dots (`localhost.`), the unspecified addresses, and IPv4 addresses inside IPv6 (`[::ffff:7f00:1]`).
 * A name that only resolves to this computer through DNS is not caught here. Kept in step with the desktop window's
 * `isThisComputer` (desktop/lib/security.js), so a page offered here is one the desktop app hands to the browser.
 */
function isThisComputer(hostname: string): boolean {
  let host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  // A loop, not /\.+$/: that pattern takes seconds on a host of many dots.
  let end = host.length;
  while (end > 0 && host[end - 1] === '.') end -= 1;
  host = host.slice(0, end);
  if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0') return true;
  // The parser writes every IPv4 form as four numbers, so 127.example.com stays a name on the web.
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1') return true;
  // ::ffff:a.b.c.d is kept as two hex groups: 7fxx:xxxx is 127.x.x.x, 0:0 is 0.0.0.0.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  return mapped !== null && (/^7f[0-9a-f]{2}$/.test(mapped[1]) || (Number.parseInt(mapped[1], 16) === 0 && Number.parseInt(mapped[2], 16) === 0));
}

export type AcpApprovalResult =
  | { status: 'allowed' | 'denied' }
  | { status: 'not-run'; text: string };

export interface AcpConnection {
  initialize(params: acp.InitializeRequest): Promise<acp.InitializeResponse>;
  newSession(params: acp.NewSessionRequest): Promise<acp.NewSessionResponse>;
  loadSession(params: acp.LoadSessionRequest): Promise<acp.LoadSessionResponse>;
  prompt(params: acp.PromptRequest): Promise<acp.PromptResponse>;
  setSessionMode?(params: acp.SetSessionModeRequest): Promise<acp.SetSessionModeResponse>;
  setConfigOption?(params: acp.SetSessionConfigOptionRequest): Promise<acp.SetSessionConfigOptionResponse>;
  quotaStatus?(): Promise<acp.QuotaStatusResponse>;
  cancel(params: acp.CancelNotification): Promise<void>;
  close(): Promise<void>;
  readonly closed: Promise<void>;
}

export interface AcpTransport {
  process: ChildProcess;
  connection: AcpConnection;
}

export interface AcpAdapterClient {
  sessionUpdate(params: acp.SessionNotification): Promise<void> | void;
  quotaUpdate?(params: acp.QuotaStatusUpdateNotification): void;
  requestPermission(
    params: acp.RequestPermissionRequest,
    signal?: AbortSignal,
  ): Promise<acp.RequestPermissionResponse> | acp.RequestPermissionResponse;
  createElicitation?(
    params: acp.CreateElicitationRequest,
    signal?: AbortSignal,
  ): Promise<acp.CreateElicitationResponse> | acp.CreateElicitationResponse;
  completeElicitation?(params: acp.CompleteElicitationNotification): Promise<void> | void;
}

export interface AcpTransportOptions {
  executable: string;
  args: string[];
  cwd: string;
  client: AcpAdapterClient;
  /** The AI tool's name, given to it as CTXSPACE_HARNESS so `ctxspace plan` records which tool made a change. */
  harness?: string;
  mcpRole?: AgentRole;
  env?: NodeJS.ProcessEnv;
  shell?: boolean;
}

export type AcpTransportFactory = (options: AcpTransportOptions) => AcpTransport;

export async function prepareConversationAdapter(
  agent: ConversationAgent,
  lookup: LookupContext = {},
  modelSelectionTimeoutMs?: number,
): Promise<AcpCliAdapter> {
  const harness = CHAT_HARNESSES[agent];
  const found = await harness.find(lookup, true);
  if (!found.ok) throw new Error(found.failure.message);
  const { command, args, env, shell } = found.launch;
  return new AcpCliAdapter({
    executable: command, args, env, shell,
    label: harness.name, harness: agent, loginCommand: harness.loginCommand,
    formElicitation: true, urlElicitation: true, acceptWorkspaceEdits: true, modelSelectionTimeoutMs,
  });
}

export interface AcpCliAdapterOptions {
  executable: string;
  args: string[];
  label: string;
  env?: NodeJS.ProcessEnv;
  shell?: boolean;
  harness?: string;
  /** Existing integrations that deliberately provide no MCP surface can opt out. */
  contextSpaceMcp?: false;
  /** Advertise ACP form elicitation and accept `elicitation/create` requests. */
  formElicitation?: boolean;
  /** Advertise ACP URL elicitation: the agent may ask the person to open a web page, such as an MCP sign-in. */
  urlElicitation?: boolean;
  /** Switch supported asking modes to workspace editing for this session. */
  acceptWorkspaceEdits?: boolean;
  modelSelectionTimeoutMs?: number;
  loginCommand?: string;
  validateSessionId?: (id: string) => boolean;
  transportFactory?: AcpTransportFactory;
}

export type AcpActivityStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface AcpActivity {
  id: string;
  title: string;
  kind: acp.ToolKind;
  status: AcpActivityStatus;
  paths: string[];
  /** The agent's own few words for a command (Claude's `description`). */
  description?: string;
  /** Pictures in this update, base64. They are handed on once and not kept here. */
  pictures?: string[];
}

export type AcpHistoryEntry =
  | { role: 'user' | 'agent' | 'thought'; text: string }
  | { role: 'user' | 'agent'; picture: string }
  | { role: 'activity'; activity: AcpActivity };

/** A failure already worded for the person: shown as it is. */
class PlainAgentError extends Error {}

const MAX_ACTIVITY_PATHS = 50;
const STOP_WAIT_TIMEOUT_MS = 5_000;
const MAX_SUBAGENTS_PER_SESSION = 50;
const MAX_SUBAGENT_TRACE_ENTRIES = 120;
const MAX_SUBAGENT_ENTRY_CHARS = 12_000;
const MAX_PENDING_SUBAGENT_CHUNKS = 32;
const PENDING_SUBAGENT_CHUNK_TTL_MS = 30_000;

interface InternalSubagentState {
  sessionId: string;
  parentSessionId: string;
  title: string;
  description?: string;
  descriptionExplicit?: boolean;
  status: ConversationSubagentStatus;
  sawRunning: boolean;
  pendingInputs: number;
  preInputStatus: ConversationSubagentStatus;
  latestAction?: string;
  finding?: string;
  error?: string;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  activities: Map<string, AcpActivity>;
  trace: ConversationSubagentTraceEntry[];
  truncated?: boolean;
}

function textFromContentBlock(block: unknown): string {
  if (!block || typeof block !== 'object') return '';
  const candidate = block as { type?: unknown; text?: unknown };
  return candidate.type === 'text' && typeof candidate.text === 'string' ? candidate.text : '';
}

function textFromContentArray(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content.map(textFromContentBlock).filter(Boolean).join('\n');
}

function pictureFromContentBlock(block: unknown): string | null {
  const candidate = block as { type?: unknown; data?: unknown } | null | undefined;
  return candidate?.type === 'image' && typeof candidate.data === 'string' && candidate.data ? candidate.data : null;
}

/** A picture the agent only read is a file that is already there; one a tool made exists nowhere else. */
function picturesFromTool(kind: acp.ToolKind, content: unknown): string[] {
  if (kind === 'read' || !Array.isArray(content)) return [];
  return content.map((item: { type?: unknown; content?: unknown } | null) =>
    item?.type === 'content' ? pictureFromContentBlock(item.content) : null).filter((data) => data !== null);
}

const ACP_TOOL_KINDS = new Set<acp.ToolKind>([
  'read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other',
]);
const ACP_TOOL_STATUSES = new Set<AcpActivityStatus>([
  'pending', 'in_progress', 'completed', 'failed',
]);

function normalizeToolKind(raw: unknown): acp.ToolKind | undefined {
  return typeof raw === 'string' && ACP_TOOL_KINDS.has(raw as acp.ToolKind)
    ? (raw as acp.ToolKind)
    : undefined;
}

const MAX_DESCRIPTION_LENGTH = 200;

/** The few words an agent sends with a command, on one line. Claude's CLI accepts either name for it. */
function commandDescription(kind: acp.ToolKind, rawInput: unknown): string | undefined {
  if (kind !== 'execute' || !rawInput || typeof rawInput !== 'object') return undefined;
  const { description, command_description: alternative } = rawInput as Record<string, unknown>;
  const text = typeof description === 'string' ? description : alternative;
  if (typeof text !== 'string') return undefined;
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION_LENGTH) || undefined;
}

function normalizeToolStatus(raw: unknown): AcpActivityStatus | undefined {
  return typeof raw === 'string' && ACP_TOOL_STATUSES.has(raw as AcpActivityStatus)
    ? (raw as AcpActivityStatus)
    : undefined;
}

function extractActivityPaths(locations: unknown): string[] {
  if (!Array.isArray(locations)) return [];
  const paths: string[] = [];
  for (const loc of locations) {
    if (loc && typeof loc === 'object' && typeof (loc as { path?: unknown }).path === 'string') {
      paths.push((loc as { path: string }).path);
      if (paths.length >= MAX_ACTIVITY_PATHS) break;
    }
  }
  return paths;
}

class FluentAcpConnection implements AcpConnection {
  private readonly connection: acp.ClientConnection;
  public readonly closed: Promise<void>;

  constructor(client: AcpAdapterClient, stream: acp.Stream) {
    const app = acp.client({ name: BRAND_NAME })
      .onRequest(acp.methods.client.session.requestPermission, ({ params, signal }) => (
        this.withRequestWithdrawal(signal, (withdrawal) => client.requestPermission(params, withdrawal))
      ))
      .onRequest(acp.methods.client.elicitation.create, ({ params, signal }) => {
        if (!client.createElicitation) return { action: 'decline' };
        return this.withRequestWithdrawal(signal, (withdrawal) => client.createElicitation!(params, withdrawal));
      })
      .onNotification(acp.methods.client.session.update, ({ params }) => (
        client.sessionUpdate(params)
      ))
      .onNotification(acp.methods.client.quota.statusUpdate, ({ params }) => client.quotaUpdate?.(params))
      .onNotification(acp.methods.client.elicitation.complete, ({ params }) => client.completeElicitation?.(params));

    this.connection = app.connect(stream);
    this.closed = this.connection.closed;
  }

  private async withRequestWithdrawal<T>(signal: AbortSignal, handle: (withdrawal: AbortSignal) => acp.MaybePromise<T>): Promise<T> {
    const requestAbort = new AbortController();
    const forwardAbort = () => {
      // Forward only per-request withdrawal ($/cancel_request), not whole-connection close.
      if (!this.connection.signal.aborted) requestAbort.abort(signal.reason);
    };
    if (signal.aborted) forwardAbort();
    else signal.addEventListener('abort', forwardAbort, { once: true });
    try {
      return await handle(requestAbort.signal);
    } finally {
      signal.removeEventListener('abort', forwardAbort);
    }
  }

  private async request<Method extends acp.AgentRequestMethod>(
    method: Method,
    params: acp.AgentRequestParamsByMethod[Method],
  ): Promise<acp.AgentRequestResponsesByMethod[Method]> {
    return this.connection.agent.request(method, params);
  }

  public initialize(params: acp.InitializeRequest): Promise<acp.InitializeResponse> {
    return this.request(acp.methods.agent.initialize, params);
  }

  public newSession(params: acp.NewSessionRequest): Promise<acp.NewSessionResponse> {
    return this.request(acp.methods.agent.session.new, params);
  }

  public loadSession(params: acp.LoadSessionRequest): Promise<acp.LoadSessionResponse> {
    return this.request(acp.methods.agent.session.load, params);
  }

  public prompt(params: acp.PromptRequest): Promise<acp.PromptResponse> {
    return this.request(acp.methods.agent.session.prompt, params);
  }

  public setSessionMode(params: acp.SetSessionModeRequest): Promise<acp.SetSessionModeResponse> {
    return this.request(acp.methods.agent.session.setMode, params);
  }

  public setConfigOption(params: acp.SetSessionConfigOptionRequest): Promise<acp.SetSessionConfigOptionResponse> {
    return this.request(acp.methods.agent.session.setConfigOption, params);
  }

  public quotaStatus(): Promise<acp.QuotaStatusResponse> {
    return this.request(acp.methods.agent.quota.status, {});
  }

  public async cancel(params: acp.CancelNotification): Promise<void> {
    await this.connection.agent.notify(acp.methods.agent.session.cancel, params);
  }

  public async close(): Promise<void> {
    this.connection.close();
    await this.closed;
  }
}

/** Start an ACP subprocess using NDJSON over stdio and the current fluent SDK. */
export function createAcpTransport(options: AcpTransportOptions): AcpTransport {
  const env = {
    ...process.env,
    ...options.env,
    FORCE_COLOR: '0',
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    ...(options.harness ? { CTXSPACE_HARNESS: options.harness } : {}),
  };
  const child = spawn(options.executable, options.args, {
    cwd: options.cwd,
    env: options.mcpRole
      ? applyAcpMcpProcessEnv(env, options.mcpRole, getAdapterHooks(options.harness)?.mcp?.processEnv)
      : env,
    detached: process.platform !== 'win32',
    // npm installs expose a .cmd shim on Windows. All argv here is provider
    // configuration; user prompts and session ids travel inside ACP JSON.
    shell: options.shell ?? (process.platform === 'win32' && /\.(cmd|bat)$/i.test(options.executable)),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  if (!child.stdin || !child.stdout) {
    throw new Error('ACP subprocess did not expose stdin/stdout.');
  }

  const output = Writable.toWeb(child.stdin) as WritableStream<Uint8Array>;
  const input = Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>;
  const stream = acp.ndJsonStream(output, input);
  const connection = new FluentAcpConnection(options.client, stream);

  return { process: child, connection };
}

/**
 * Without a listener, reject only the current request or cancel it.
 */
export function decideReadOnlyPermission(
  params: acp.RequestPermissionRequest,
): acp.RequestPermissionResponse {
  const option = planPermission(params, undefined, false).deny;

  return option
    ? { outcome: { outcome: 'selected', optionId: option.optionId } }
    : { outcome: { outcome: 'cancelled' } };
}

/** ACP ids are opaque JSON values, but control characters and unbounded input are never accepted. */
export function isSafeAcpSessionId(id: string): boolean {
  return id.length > 0 && id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${operation} timed out after ${timeoutMs}ms.`)), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function extractAcpUsage(u: acp.Usage): NormalizedUsage {
  const inputTokens = typeof u?.inputTokens === 'number' && Number.isFinite(u.inputTokens) ? u.inputTokens : 0;
  const outputTokens = typeof u?.outputTokens === 'number' && Number.isFinite(u.outputTokens) ? u.outputTokens : 0;
  const cachedRead = typeof u?.cachedReadTokens === 'number' && Number.isFinite(u.cachedReadTokens) ? u.cachedReadTokens : undefined;
  const cachedWrite = typeof u?.cachedWriteTokens === 'number' && Number.isFinite(u.cachedWriteTokens) ? u.cachedWriteTokens : undefined;
  const cachedSum = (cachedRead ?? 0) + (cachedWrite ?? 0);
  const hasCache = cachedRead !== undefined || cachedWrite !== undefined;
  const cachedInputTokens = (hasCache && cachedSum > 0)
    ? cachedSum
    : (cachedRead !== undefined ? cachedRead : undefined);

  const reasoningOutputTokens = typeof u?.thoughtTokens === 'number' && Number.isFinite(u.thoughtTokens)
    ? u.thoughtTokens
    : undefined;
  const totalTokens = typeof u?.totalTokens === 'number' && Number.isFinite(u.totalTokens)
    ? u.totalTokens
    : inputTokens + outputTokens;

  return {
    inputTokens,
    outputTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cachedRead !== undefined ? { cacheReadInputTokens: cachedRead } : {}),
    ...(cachedWrite !== undefined ? { cacheWriteInputTokens: cachedWrite } : {}),
    ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
    totalTokens,
    costConfidence: 'absent',
  };
}

/**
 * Shared Agent Client Protocol lifecycle for local harnesses.
 *
 * ACP keeps prompts and streamed responses on stdin/stdout as structured
 * messages, avoiding shell quoting differences and providing one transport for
 * multiple harnesses. The subprocess remains alive for the chat session.
 */
export class AcpCliAdapter extends EventEmitter {
  private readonly options: AcpCliAdapterOptions;
  private readonly transportFactory: AcpTransportFactory;

  private transport: AcpTransport | null = null;
  /**
   * Counts the connections started by `start()`. Whatever a connection starts (its connect, a send
   * made while it was current) remembers its number, and after every wait it acts only if the
   * number is still the current one: after a restart it ends quietly.
   */
  private generation = 0;
  private ready: Promise<void> = Promise.resolve();
  private sessionId: string | null = null;
  /** The connection whose agent answers `quota/status`. */
  private quotaTransport: AcpTransport | null = null;
  private rootSessionId: string | null = null;
  private confirmMode?: (sessionId: string, modeId: string) => void;
  private configRequest = 0;
  private acknowledgedConfigRequest = 0;
  /** The turn now in progress; a turn that ended after a restart is no longer this one. */
  private currentTurn: { cancelled: boolean } | null = null;
  private stopped = false;
  private stopPromise: Promise<void> | null = null;
  private reportedProcessFailure = false;
  private acceptAgentMessages = false;
  private replayingHistory = false;
  private turnProducedMessage = false;
  private takesPictures = false;
  private readonly stderrTails = new WeakMap<ChildProcess, string>();
  private readonly activities = new Map<string, AcpActivity>();
  private readonly subagents = new Map<string, InternalSubagentState>();
  private readonly subagentMessages = new Map<string, { sessionId: string; entryIndex: number }>();
  private readonly subagentMessageMeta = new Map<string, { childSessionId: string; entryKind: 'task' | 'finding'; candidateIds: string[] }>();
  private readonly pendingSubagentChunks = new Map<string, { text: string; updatedAt: number }>();
  private readonly liveProcesses = new Set<ChildProcess>();
  private readonly processExitWaiters = new Set<() => void>();
  private readonly pendingPermissions = new Map<string, {
    resolve: (response: acp.RequestPermissionResponse) => void;
    plan: PermissionPlan;
    cleanup?: () => void;
    childSessionId?: string;
    /** The connection that asked: only its own turn or its own end may cancel the request. */
    transport: AcpTransport;
  }>();
  private readonly pendingQuestions = new Map<string, {
    resolve: (response: acp.CreateElicitationResponse) => void;
    cleanup?: () => void;
    childSessionId?: string;
    /** The connection that asked: only its own turn or its own end may cancel the request. */
    transport: AcpTransport;
  }>();
  /** Pages the agent asked the person to open. Not tied to a turn: Claude asks after its `/mcp reconnect` reply. */
  private readonly pendingSignIns = new Map<string, {
    resolve: (response: acp.CreateElicitationResponse) => void;
    cleanup?: () => void;
    transport: AcpTransport;
  }>();
  /** The agent's elicitation id for each sign-in, until it says the sign-in is over or its connection ends. */
  private readonly signIns = new Map<string, { requestId: string; transport: AcpTransport }>();

  constructor(options: AcpCliAdapterOptions) {
    super();
    this.options = options;
    this.transportFactory = options.transportFactory ?? createAcpTransport;
  }

  public async start(
    cwd: string,
    session?: AgentSession,
    executionProfile: AgentExecutionProfile = 'review',
    /** The workspace ContextSpace's tools serve. A past session resumed in one of its repos still belongs to it. */
    toolsWorkspace: string = cwd,
    mcpExtraEnv?: Record<string, string>,
  ): Promise<void> {
    this.stopTransport(false);
    this.stopped = false;
    this.stopPromise = null;
    this.currentTurn = null;
    this.reportedProcessFailure = false;
    this.acceptAgentMessages = false;
    this.replayingHistory = false;
    this.activities.clear();
    this.subagents.clear();
    this.subagentMessages.clear();
    this.subagentMessageMeta.clear();
    this.pendingSubagentChunks.clear();
    this.sessionId = null;
    this.rootSessionId = null;
    this.turnProducedMessage = false;

    const generation = ++this.generation;
    const role = executionProfile === 'workspace-write' ? 'developer' : 'review';
    this.ready = this.connect(cwd, session, generation, role, toolsWorkspace, mcpExtraEnv).catch((error) => {
      if (!this.stopped && this.generation === generation) this.reportConnectionFailure(error);
    });
    await this.ready;
  }

  private async connect(
    cwd: string,
    requestedSession: AgentSession | undefined,
    generation: number,
    role: ChatRole,
    toolsWorkspace: string,
    mcpExtraEnv?: Record<string, string>,
  ): Promise<void> {
    const replaced = () => this.generation !== generation || this.stopped;
    const mcpRole = this.options.contextSpaceMcp === false ? undefined : role;
    const hooks = getAdapterHooks(this.options.harness);
    if (mcpRole === 'review' && hooks?.mcp?.beforeReviewer) {
      await hooks.mcp.beforeReviewer({
        command: this.options.executable,
        args: this.options.args,
        env: { ...process.env, ...this.options.env },
        shell: this.options.shell ?? false,
      }, cwd);
      if (replaced()) return;
    }
    const sessionMeta = mcpRole ? hooks?.mcp?.sessionMeta?.() : undefined;
    // What a room participant may change follows its live mode, checked in src/mcp/server.ts; launch the session
    // server with 'developer' so clients that cache tools/list can call write tools once the person lets them edit.
    const sessionMcpRole: ChatRole | undefined = mcpRole && mcpExtraEnv?.[MCP_ROOM_URL_ENV] ? 'developer' : mcpRole;
    const sessionConfig = {
      cwd,
      mcpServers: sessionMcpRole ? [getAcpMcpServer(toolsWorkspace, sessionMcpRole, mcpExtraEnv)] : [],
      ...(sessionMeta ? { _meta: sessionMeta } : {}),
    };
    // The transport this client belongs to; a request from any other (an old or closing one) is refused.
    let own: AcpTransport | null = null;
    let modes: acp.SessionModeState | null | undefined;
    let modeUpdate: { sessionId: string; currentModeId: string } | undefined;
    const getCurrentModeId = () => modeUpdate && modeUpdate.sessionId === this.sessionId
      ? modeUpdate.currentModeId : modes?.currentModeId;
    const publishMode = () => {
      const currentModeId = getCurrentModeId();
      const available = modes?.availableModes ?? [];
      // A mode the agent does not list cannot be shown or chosen: no menu then.
      this.emit('modes', available.some(({ id }) => id === currentModeId)
        ? { current: currentModeId!, options: available.map(({ id, name }) => ({ value: id, label: name })) } : null);
      this.emit('mode', available.find(({ id }) => id === currentModeId)?.name ?? null);
    };
    const expectedRootSessionId = () => this.sessionId ?? this.rootSessionId;
    const updateMode = (sessionId: string, currentModeId: string) => {
      const expectedRoot = expectedRootSessionId();
      if (expectedRoot && sessionId !== expectedRoot) return;
      modeUpdate = { sessionId, currentModeId };
      if (this.acceptAgentMessages) publishMode();
    };
    this.confirmMode = (sessionId, modeId) => {
      if (own === this.transport) updateMode(sessionId, modeId);
    };
    const client: AcpAdapterClient = {
      requestPermission: async (params, signal) => {
        const requestTransport = own;
        if (this.stopped || !requestTransport || this.transport !== requestTransport || signal?.aborted) {
          return { outcome: { outcome: 'cancelled' } };
        }
        if (this.listenerCount('approval_request') > 0) {
          const childSessionId = typeof params.sessionId === 'string' && this.subagents.has(params.sessionId)
            ? params.sessionId
            : undefined;
          const earlierTool = childSessionId
            ? this.subagents.get(childSessionId)?.activities.get(params.toolCall?.toolCallId)
            : this.activities.get(params.toolCall?.toolCallId);
          const { plan, card } = preparePermission(params, hooks, earlierTool);
          return new Promise<acp.RequestPermissionResponse>((resolve) => {
            const requestId = crypto.randomUUID();
            const onAbort = () => {
              const pending = this.takePendingPermission(requestId);
              if (!pending) return;
              pending.resolve({ outcome: { outcome: 'cancelled' } });
              if (this.transport === requestTransport && !this.stopped) {
                this.emit('approval_withdrawn', requestId);
              }
            };
            const cleanup = signal ? () => signal.removeEventListener('abort', onAbort) : undefined;
            this.pendingPermissions.set(requestId, { resolve, plan, cleanup, childSessionId, transport: requestTransport });
            if (childSessionId) this.beginSubagentInput(childSessionId);
            signal?.addEventListener('abort', onAbort, { once: true });
            this.emit('approval_request', {
              requestId,
              tool: params.toolCall?.title || 'ACP action',
              input: params.toolCall?.rawInput ? (params.toolCall.rawInput as Record<string, unknown>) : { options: params.options },
              description: params.toolCall?.kind ?? undefined,
              request: params,
              earlierTool,
              card,
              ...(childSessionId ? { childSessionId } : {}),
            } satisfies AcpApprovalRequest);
            if (signal?.aborted) onAbort();
          });
        }
        return decideReadOnlyPermission(params);
      },
      createElicitation: async (params, signal) => {
        if (this.stopped || !own || this.transport !== own || signal?.aborted) return { action: 'cancel' };
        if (params.mode === 'url') return this.askToOpenPage(params as UrlElicitation, own, signal);
        if (params.mode !== 'form' || !this.options.formElicitation || this.listenerCount('question_request') === 0) {
          return { action: 'decline' };
        }
        return new Promise<acp.CreateElicitationResponse>((resolve) => {
          const requestId = crypto.randomUUID();
          const requestTransport = own!;
          const rawSessionId = (params as { sessionId?: unknown }).sessionId;
          const childSessionId = typeof rawSessionId === 'string' && this.subagents.has(rawSessionId)
            ? rawSessionId
            : undefined;
          const onAbort = () => {
            const pending = this.pendingQuestions.get(requestId);
            if (!pending) return;
            this.pendingQuestions.delete(requestId);
            pending.cleanup?.();
            if (pending.childSessionId) this.releaseSubagentInput(pending.childSessionId);
            pending.resolve({ action: 'cancel' });
            if (this.transport === requestTransport && !this.stopped) {
              this.emit('question_withdrawn', requestId);
            }
          };
          const cleanup = signal ? () => signal.removeEventListener('abort', onAbort) : undefined;
          this.pendingQuestions.set(requestId, { resolve, cleanup, childSessionId, transport: requestTransport });
          if (childSessionId) this.beginSubagentInput(childSessionId);
          signal?.addEventListener('abort', onAbort, { once: true });
          this.emit('question_request', {
            requestId,
            request: params,
            ...(childSessionId ? { childSessionId } : {}),
          } satisfies AcpQuestionRequest);
          if (signal?.aborted) onAbort();
        });
      },
      completeElicitation: ({ elicitationId }) => {
        const signIn = this.signIns.get(elicitationId);
        if (!signIn || signIn.transport !== own || this.transport !== own || this.stopped) return;
        this.signIns.delete(elicitationId);
        // Over before the person opened the page: release the request as cancelled, since they never agreed
        // to open it. Claude's and Codex's bridges withdraw it themselves right after, so the answer is moot there.
        const pending = this.pendingSignIns.get(signIn.requestId);
        if (pending) {
          this.pendingSignIns.delete(signIn.requestId);
          pending.cleanup?.();
          pending.resolve({ action: 'cancel' });
        }
        this.emit('sign_in_complete', signIn.requestId);
      },
      // Only the current connection speaks for the conversation: text or usage from a replaced one is dropped.
      quotaUpdate: (params) => {
        if (own && own === this.transport) this.reportQuota(params);
      },
      sessionUpdate: async (params) => {
        if (replaced() || !own || this.transport !== own) return;
        const { update } = params;
        if (update.sessionUpdate === 'current_mode_update') {
          const expectedRoot = expectedRootSessionId();
          if (expectedRoot && params.sessionId !== expectedRoot) return;
          updateMode(params.sessionId, update.currentModeId);
          return;
        }
        if (update.sessionUpdate === 'config_option_update') {
          const expectedRoot = expectedRootSessionId();
          if (expectedRoot && params.sessionId !== expectedRoot) return;
          const mode = update.configOptions.find((option) => option.type === 'select' && option.category === 'mode');
          if (mode?.type === 'select') updateMode(params.sessionId, mode.currentValue);
          this.emit('config', update.configOptions);
          return;
        }
        this.handleSessionUpdate(params);
      },
    };

    const transport = this.transportFactory({
      executable: this.options.executable,
      args: [...this.options.args],
      ...(this.options.env ? { env: this.options.env } : {}),
      ...(this.options.shell === undefined ? {} : { shell: this.options.shell }),
      cwd,
      client,
      ...(this.options.harness ? { harness: this.options.harness } : {}),
      ...(mcpRole ? { mcpRole } : {}),
    });
    this.transport = transport;
    own = transport;
    this.observeProcess(transport);

    // A closed connection can't ask for anything more, and only the active one may report a failure.
    void transport.connection.closed.then(
      () => {
        own = null;
        if (this.transport === transport) {
          this.cancelPendingPermissions();
          this.cancelPendingQuestions();
          this.cancelSignIns();
        }
      },
      (error) => {
        own = null;
        if (this.transport !== transport) return;
        this.cancelPendingPermissions();
        this.cancelPendingQuestions();
        this.cancelSignIns();
        if (!this.stopped) this.reportConnectionFailure(error);
      },
    );

    const clientCapabilities = {
      ...(this.options.formElicitation || this.options.urlElicitation ? {
        elicitation: {
          ...(this.options.formElicitation ? { form: {} } : {}),
          ...(this.options.urlElicitation ? { url: {} } : {}),
        },
      } : {}),
      ...(hooks?.subagentsReported ? { subagents: {} } : {}),
    } as acp.ClientCapabilities;
    const initialized = await withTimeout(transport.connection.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities,
      clientInfo: { name: BRAND_NAME, version: '2.0.0' },
    }), 10_000, `${this.options.label} ACP initialization`);
    if (replaced()) return;
    if (initialized.protocolVersion !== acp.PROTOCOL_VERSION) {
      throw new Error(
        `${this.options.label} negotiated unsupported ACP version ${initialized.protocolVersion}.`,
      );
    }

    this.takesPictures = initialized.agentCapabilities?.promptCapabilities?.image === true;

    let loadedSession = false;
    if (requestedSession?.resume) {
      if (initialized.agentCapabilities?.loadSession) {
        this.rootSessionId = requestedSession.id;
        this.replayingHistory = true;
        try {
          // A long past conversation replays all of its history before the load answers.
          const loaded = await withTimeout(transport.connection.loadSession({
            sessionId: requestedSession.id,
            ...sessionConfig,
          }), requestedSession.required ? 60_000 : 10_000, `${this.options.label} session resume`);
          modes = loaded.modes;
          if (!replaced() && loaded.configOptions) this.emit('config', loaded.configOptions);
        } catch (error) {
          if (!replaced()) this.rootSessionId = null;
          if (!requestedSession.required) throw error;
          const message = error instanceof Error ? error.message : String(error);
          throw new PlainAgentError(/active[_ ]writer|already (?:open|active|running)/i.test(message)
            ? `${this.options.label} has this conversation open somewhere else. Close it there and try again.`
            : `${this.options.label} could not open this conversation: ${message}`);
        } finally {
          if (!replaced()) {
            this.replayingHistory = false;
            this.activities.clear();
          }
        }
        if (replaced()) return;
        this.sessionId = requestedSession.id;
        loadedSession = true;
      } else if (requestedSession.required) {
        throw new PlainAgentError(`${this.options.label} cannot open past conversations here.`);
      } else {
        this.emit('system', `${this.options.label} cannot resume this ACP session; starting a new one.`);
      }
    }

    if (!this.sessionId) {
      const created = await withTimeout(
        transport.connection.newSession(sessionConfig),
        10_000,
        `${this.options.label} session creation`,
      );
      if (replaced()) return;
      const validateSessionId = this.options.validateSessionId ?? isSafeAcpSessionId;
      if (!validateSessionId(created.sessionId)) {
        throw new Error(`${this.options.label} returned an invalid session id.`);
      }
      this.sessionId = created.sessionId;
      this.rootSessionId = created.sessionId;
      modes = created.modes;
      if (created.configOptions) this.emit('config', created.configOptions);
    }

    if (replaced()) return;
    const editMode = role === 'developer' && this.options.acceptWorkspaceEdits && hooks?.editMode;
    if (transport.connection.setSessionMode && editMode && getCurrentModeId() === editMode.from
      && modes?.availableModes.some(({ id }) => id === editMode.to)) {
      const sessionId = this.sessionId;
      const previousUpdate = modeUpdate;
      let reportedFailure = false;
      try {
        // The timeout releases startup, but the current session can still receive an acknowledgement.
        const acknowledgement = transport.connection.setSessionMode({ sessionId, modeId: editMode.to }).then(() => {
          if (replaced() || own !== transport || this.transport !== transport || this.sessionId !== sessionId) return;
          if (modeUpdate === previousUpdate) updateMode(sessionId, editMode.to);
          if (reportedFailure && getCurrentModeId() === editMode.to) {
            this.emit('system', `${this.options.label} switched to accept workspace edits after all.`);
          }
        });
        await withTimeout(acknowledgement, 10_000, `${this.options.label} session mode change`);
      } catch {
        if (!replaced() && own === transport && this.transport === transport) {
          reportedFailure = true;
          this.emit('system', `Could not switch ${this.options.label} to accept workspace edits.`);
        }
      }
    }
    if (replaced() || this.transport !== transport) return;

    // session/load replays history via `history` + `history_end` events instead of `data`,
    // so live turns only forward chunks from subsequent turns.
    this.acceptAgentMessages = true;
    publishMode();
    if (loadedSession) this.emit('history_end');
    if (!replaced()) this.emit('session', this.sessionId);
    if (initialized.agentCapabilities?.quota) this.quotaTransport = transport;
    void this.refreshQuota();
  }

  /**
   * Asks the agent for its account limits, without holding up the chat: they are extra. Asked again after each turn,
   * because an update between reads carries only part of the account's state.
   */
  public async refreshQuota(): Promise<void> {
    const transport = this.transport;
    if (!transport || this.quotaTransport !== transport || !transport.connection.quotaStatus) return;
    try {
      const quota = await withTimeout(transport.connection.quotaStatus(), 10_000, `${this.options.label} usage limits`);
      if (this.transport === transport) this.reportQuota(quota);
    } catch {
      // Unknown limits stay as they were; the next turn asks again.
    }
  }

  private reportQuota(quota: acp.QuotaStatusResponse): void {
    if (this.stopped) return;
    let limits;
    try {
      limits = getAdapterHooks(this.options.harness)?.readQuota?.(quota);
    } catch {
      limits = undefined;
    }
    if (limits) this.emit('limits', limits);
  }

  private handleSessionUpdate(params: acp.SessionNotification): void {
    const update = params?.update;
    if (!update) return;
    const rawUpdate = update as Record<string, unknown>;

    if (update.sessionUpdate === 'subagent_update') {
      this.handleSubagentUpdate(params.sessionId, rawUpdate);
      return;
    }

    if (update.sessionUpdate === 'session_message' || update.sessionUpdate === 'session_message_chunk') {
      this.handleSubagentSessionMessage(params.sessionId, update.sessionUpdate, rawUpdate);
      return;
    }

    // Isolate child-session (and any foreign-session) updates before parent handlers run.
    const expectedRoot = this.sessionId ?? this.rootSessionId;
    if (expectedRoot && params.sessionId !== expectedRoot) {
      const child = this.subagents.get(params.sessionId);
      if (child && (this.replayingHistory || this.acceptAgentMessages)) {
        this.handleChildSessionUpdate(child, update, rawUpdate);
      }
      return;
    }

    if (update.sessionUpdate === 'available_commands_update') {
      this.emit('commands', update.availableCommands);
      return;
    }
    if (update.sessionUpdate === 'agent_message_chunk' && !this.replayingHistory) {
      // A status report rides on a message: it still shows as text, and the panel learns which server.
      const meta = (update as { _meta?: unknown })._meta;
      let status;
      try {
        status = meta && typeof meta === 'object' && !Array.isArray(meta)
          ? getAdapterHooks(this.options.harness)?.readMcpStatus?.(meta as Record<string, unknown>) : undefined;
      } catch {
        status = undefined;
      }
      if (status) {
        const content = (update as { content?: { type?: string; text?: unknown } }).content;
        const text = content?.type === 'text' && typeof content.text === 'string' ? content.text : '';
        this.emit('mcp_status', { ...status, text } satisfies AcpMcpStatus);
      }
    }
    if (update.sessionUpdate === 'usage_update') {
      const usageUpdate = update as { used?: unknown; size?: unknown; _meta?: unknown };
      const meta = usageUpdate._meta;
      // The limits are extra: a report the harness cannot read never stops the memory counts below.
      let limits;
      try {
        limits = meta && typeof meta === 'object' && !Array.isArray(meta)
          ? getAdapterHooks(this.options.harness)?.readLimits?.(meta as Record<string, unknown>)
          : undefined;
      } catch {
        limits = undefined;
      }
      if (limits) this.emit('limits', limits);
      const rawUsed = usageUpdate.used;
      const rawSize = usageUpdate.size;
      this.emit('memory', typeof rawUsed === 'number' && Number.isFinite(rawUsed) && rawUsed >= 0 ? rawUsed : null);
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
      this.emit('quota', quota);
      return;
    }

    if (
      (this.replayingHistory || this.acceptAgentMessages)
      && (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')
    ) {
      const activity = this.upsertActivity(update);
      if (!activity) return;
      const pictures = picturesFromTool(activity.kind, (update as { content?: unknown }).content);
      const snapshot: AcpActivity = { ...activity, paths: [...activity.paths], ...(pictures.length ? { pictures } : {}) };
      if (this.replayingHistory) {
        this.emit('history', { role: 'activity', activity: snapshot } satisfies AcpHistoryEntry);
      } else {
        this.turnProducedMessage = true;
        this.emit('activity', snapshot);
      }
      return;
    }

    const content = (update as { content?: unknown }).content as { type?: unknown; text?: unknown } | undefined;
    const picture = pictureFromContentBlock(content);
    if (picture) {
      if (this.replayingHistory) {
        if (update.sessionUpdate === 'user_message_chunk') this.emit('history', { role: 'user', picture } satisfies AcpHistoryEntry);
        else if (update.sessionUpdate === 'agent_message_chunk') this.emit('history', { role: 'agent', picture } satisfies AcpHistoryEntry);
      } else if (this.acceptAgentMessages && update.sessionUpdate === 'agent_message_chunk') {
        this.turnProducedMessage = true;
        this.emit('picture', picture);
      }
      return;
    }
    const text = content?.type === 'text' && typeof content.text === 'string' && content.text.length > 0
      ? content.text
      : null;
    if (!text) return;

    if (this.replayingHistory) {
      if (update.sessionUpdate === 'user_message_chunk') {
        this.emit('history', { role: 'user', text } satisfies AcpHistoryEntry);
      } else if (update.sessionUpdate === 'agent_message_chunk') {
        this.emit('history', { role: 'agent', text } satisfies AcpHistoryEntry);
      } else if (update.sessionUpdate === 'agent_thought_chunk') {
        this.emit('history', { role: 'thought', text } satisfies AcpHistoryEntry);
      }
      return;
    }

    if (
      this.acceptAgentMessages
      && (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk')
    ) {
      this.turnProducedMessage = true;
      this.emit('data', text);
      if (update.sessionUpdate === 'agent_message_chunk') this.emit('message', text);
    }
  }

  public async setConfigOption(configId: string, value: string): Promise<void> {
    const transport = this.transport;
    const connection = transport?.connection;
    if (!connection?.setConfigOption || !this.sessionId || this.currentTurn) {
      throw new Error('The conversation is not ready to change models.');
    }
    const request = ++this.configRequest;
    let waiting = true;
    // The timeout releases the caller. ACP can still acknowledge the request later.
    const acknowledgement = connection.setConfigOption({ sessionId: this.sessionId, configId, value }).then((result) => {
      if (this.transport === transport && request > this.acknowledgedConfigRequest) {
        this.acknowledgedConfigRequest = request;
        this.emit('config', result.configOptions, waiting ? undefined : value);
      }
    });
    try {
      await withTimeout(acknowledgement, this.options.modelSelectionTimeoutMs ?? 10_000, `${this.options.label} model selection`);
    } finally {
      waiting = false;
    }
  }

  /** Switches the permission mode to one the agent offers. Only between turns; the agent's acknowledgement confirms it. */
  public async setMode(modeId: string): Promise<void> {
    const connection = this.transport?.connection;
    const sessionId = this.sessionId;
    if (!connection?.setSessionMode || !sessionId || this.currentTurn) {
      throw new Error('The conversation is not ready to change modes.');
    }
    // A late acknowledgement still switches the menu: the request goes on after the timeout releases the caller.
    const acknowledgement = connection.setSessionMode({ sessionId, modeId }).then(() => {
      if (this.sessionId === sessionId) this.confirmMode?.(sessionId, modeId);
    });
    await withTimeout(acknowledgement, this.options.modelSelectionTimeoutMs ?? 10_000, `${this.options.label} session mode change`);
  }

  /** Cancel a prompt without closing the session. The caller waits for send() to settle. */
  public async cancelTurn(): Promise<void> {
    if (this.currentTurn && this.transport && this.sessionId) {
      this.currentTurn.cancelled = true;
      this.cancelPendingPermissions(this.transport, false);
      this.cancelPendingQuestions(this.transport, false);
      await this.transport.connection.cancel({ sessionId: this.sessionId });
    }
  }

  private upsertActivity(
    update: Extract<acp.SessionUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>,
  ): AcpActivity | null {
    const rawId = (update as { toolCallId?: unknown }).toolCallId;
    if (typeof rawId !== 'string' || !rawId) return null;

    const rawTitle = (update as { title?: unknown }).title;
    const rawKind = (update as { kind?: unknown }).kind;
    const rawStatus = (update as { status?: unknown }).status;
    const rawLocations = (update as { locations?: unknown }).locations;
    const rawInput = (update as { rawInput?: unknown }).rawInput;

    if (update.sessionUpdate === 'tool_call') {
      const kind = normalizeToolKind(rawKind) ?? 'other';
      const description = commandDescription(kind, rawInput);
      const activity: AcpActivity = {
        id: rawId,
        title: typeof rawTitle === 'string' ? rawTitle : '',
        kind,
        status: normalizeToolStatus(rawStatus) ?? 'pending',
        paths: extractActivityPaths(rawLocations),
        ...(description ? { description } : {}),
      };
      this.activities.set(rawId, activity);
      return activity;
    }

    const existing = this.activities.get(rawId);
    const hasTitle = typeof rawTitle === 'string' && rawTitle.length > 0;
    if (!existing && !hasTitle) return null;

    const kind = normalizeToolKind(rawKind) ?? existing?.kind ?? 'other';
    // The input arrives in pieces, so a later update can bring the description, or leave it out.
    const description = commandDescription(kind, rawInput) ?? existing?.description;
    const activity: AcpActivity = {
      id: rawId,
      title: hasTitle ? (rawTitle as string) : existing!.title,
      kind,
      status: normalizeToolStatus(rawStatus) ?? existing?.status ?? 'pending',
      paths: Array.isArray(rawLocations) ? extractActivityPaths(rawLocations) : [...(existing?.paths ?? [])],
      ...(description ? { description } : {}),
    };
    this.activities.set(rawId, activity);
    return activity;
  }

  /** `notes` go to the agent as extra text after the message, such as the plan's open questions; the person never wrote them. */
  public async send(
    data: string,
    notes: readonly string[] = [],
    /** Read only once the agent is ready, and only for one that takes pictures. */
    readPictures?: () => Promise<{ data: string; mimeType: string }[]>,
  ): Promise<void> {
    if (this.currentTurn || this.stopped || !data) return;
    const turn = { cancelled: false };
    this.currentTurn = turn;
    const generation = this.generation;
    const replaced = () => this.generation !== generation;
    let turnTransport: AcpTransport | null = null;

    try {
      await this.ready;
      if (replaced()) return;
      turnTransport = this.transport;
      const connection = this.transport?.connection;
      if (!connection || !this.sessionId || this.stopped) return;

      const pictures = this.takesPictures && readPictures ? await readPictures() : [];
      // Stopped while the pictures were read: the agent has no prompt to cancel yet, so it must not get one.
      if (replaced() || this.stopped || turn.cancelled) return;

      this.turnProducedMessage = false;
      this.activities.clear();
      const result = await connection.prompt({
        sessionId: this.sessionId,
        prompt: [
          { type: 'text', text: data },
          ...pictures.map((picture) => ({ type: 'image' as const, ...picture })),
          ...notes.map((text) => ({ type: 'text' as const, text })),
        ],
      });
      if (replaced()) return;

      if (result.usage) {
        this.emit('usage', extractAcpUsage(result.usage));
      }

      // 'turn_failed' tells the conversation that this turn did not finish its work, so nothing queued follows it.
      if (result.stopReason !== 'end_turn' && result.stopReason !== 'cancelled') {
        this.emit('system', `${this.options.label} stopped the turn: ${result.stopReason}.`);
        this.emit('turn_failed');
      } else if (result.stopReason === 'end_turn' && !this.turnProducedMessage) {
        this.emit('error', new Error(
          `${this.options.label} ended without a recognizable response. Update the harness and try again.`,
        ));
        this.emit('turn_failed');
      } else if (result.stopReason === 'end_turn') {
        this.emit('reply_complete');
      }
    } catch (error) {
      if (!this.stopped && !this.reportedProcessFailure && !replaced()) {
        this.emit('error', this.toActionableError(error, 'prompt'));
        this.emit('turn_failed');
      }
    } finally {
      // A request is only good during the turn that made it: once the turn is over, nobody
      // is waiting for an answer, so a late Allow must not run anything. A turn from before a
      // restart cleans up only its own connection's requests, and leaves the new turn alone.
      if (turnTransport) {
        this.cancelPendingPermissions(turnTransport, false);
        this.cancelPendingQuestions(turnTransport, false);
      }
      if (!replaced()) this.activities.clear();
      if (this.currentTurn === turn) {
        this.currentTurn = null;
        if (!this.stopped) this.emit('idle');
        void this.refreshQuota();
      }
    }
  }

  public stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopped = true;
    const stopGeneration = this.generation;

    this.cancelPendingPermissions();
    this.cancelPendingQuestions();
    this.cancelSignIns();
    const transport = this.transport;
    const sessionId = this.currentTurn ? this.sessionId : null;
    this.transport = null;
    this.sessionId = null;
    this.rootSessionId = null;
    this.currentTurn = null;
    this.replayingHistory = false;
    this.activities.clear();
    this.subagents.clear();
    this.subagentMessages.clear();
    this.subagentMessageMeta.clear();
    this.pendingSubagentChunks.clear();

    this.pruneExitedProcesses();
    const targets = new Set(this.liveProcesses);

    this.stopPromise = this.shutdownProcesses(transport, sessionId, targets, stopGeneration);
    this.emit('close', 0);
    return this.stopPromise;
  }

  /** Only the current connection's process may report a failure: an old one's exit says nothing about the new one. */
  private observeProcess(transport: AcpTransport): void {
    const child = transport.process;
    if (!this.hasProcessExited(child)) {
      this.liveProcesses.add(child);
    }
    const markExited = () => {
      child.removeListener('exit', markExited);
      child.removeListener('close', markExited);
      this.liveProcesses.delete(child);
      for (const notify of this.processExitWaiters) notify();
    };
    child.once('exit', markExited);
    child.once('close', markExited);
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString();
      this.stderrTails.set(child, ((this.stderrTails.get(child) ?? '') + text).slice(-2_000));
      console.warn(`[${this.options.label} stderr]`, text.trimEnd());
    });
    child.once('error', (error) => {
      if (!this.stopped && this.transport === transport) this.reportConnectionFailure(error);
    });
    child.once('close', (code) => {
      if (!this.stopped && this.transport === transport && !this.reportedProcessFailure) {
        this.reportConnectionFailure(this.processExitError(child, code));
      }
    });
  }

  private processExitError(child: ChildProcess, code: number | null): Error {
    const stderr = this.stderrTails.get(child)?.trim();
    return new Error(`${this.options.label} ACP process exited with code ${code}${stderr ? `: ${stderr}` : ''}`);
  }

  /**
   * A process that dies closes its connection a moment before its exit and last words arrive. "Connection closed" tells
   * the person nothing, so wait briefly for the reason; without one, the first error stands.
   */
  private async closedConnectionReason(child: ChildProcess, error: unknown): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const code = await Promise.race([
      new Promise<number | null>((resolve) => { child.once('close', resolve); }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 500); }),
    ]);
    clearTimeout(timer);
    return code !== null || this.stderrTails.get(child)?.trim() ? this.processExitError(child, code) : error;
  }

  private reportConnectionFailure(error: unknown): void {
    if (this.reportedProcessFailure) return;
    this.reportedProcessFailure = true;
    const child = this.transport?.process;
    const generation = this.generation;
    this.emit('connection_error');
    if (child && error instanceof Error && error.message === 'ACP connection closed') {
      void this.closedConnectionReason(child, error).then((reason) => {
        if (!this.stopped && this.generation === generation) this.emit('error', this.toActionableError(reason, 'connection'));
      });
    } else {
      // A start that timed out says more with what the process printed while it hung.
      const printed = child && error instanceof Error && / timed out after \d+ms\.$/.test(error.message)
        ? this.stderrTails.get(child)?.trim() : undefined;
      this.emit('error', this.toActionableError(printed ? new Error(`${(error as Error).message} It printed: ${printed}`) : error, 'connection'));
    }
    // An in-flight prompt owns the idle transition in send(). Publishing idle
    // here would let the server admit a second prompt while a turn is running.
    if (!this.currentTurn) this.emit('idle');
    this.stopTransport(true);
  }

  private toActionableError(error: unknown, operation: string): Error {
    if (error instanceof PlainAgentError) return error;
    const failure = getAdapterHooks(this.options.harness)?.explainError?.(error, operation);
    if (failure) return new Error(failure.message);
    const message = error instanceof Error ? error.message : String(error);
    if (/auth(?:entication)?[_ -]?required|not authenticated|not logged in|unauthorized/i.test(message)) {
      const action = this.options.loginCommand
        ? ` Run \`${this.options.loginCommand}\` in a terminal, then try again.`
        : '';
      return new Error(`${this.options.label} is not signed in.${action}`);
    }
    return new Error(`${this.options.label} failed: ${message}`);
  }

  /** An unanswered permission request ends with its connection: it can't be allowed later. */
  private cancelPendingPermissions(transport?: AcpTransport, includeChildSessions = true): void {
    for (const [id, pending] of this.pendingPermissions) {
      if (transport && pending.transport !== transport) continue;
      if (!includeChildSessions && pending.childSessionId !== undefined) continue;
      this.takePendingPermission(id);
      pending.resolve({ outcome: { outcome: 'cancelled' } });
    }
  }

  private takePendingPermission(requestId: string) {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) return;
    this.pendingPermissions.delete(requestId);
    pending.cleanup?.();
    if (pending.childSessionId) this.releaseSubagentInput(pending.childSessionId);
    return pending;
  }

  private cancelSubtreePendingRequests(rootChildId: string): void {
    const subtree = new Set<string>([rootChildId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const candidate of this.subagents.values()) {
        if (!subtree.has(candidate.sessionId) && subtree.has(candidate.parentSessionId)) {
          subtree.add(candidate.sessionId);
          grew = true;
        }
      }
    }
    for (const [id, pending] of this.pendingPermissions) {
      if (!pending.childSessionId || !subtree.has(pending.childSessionId)) continue;
      this.takePendingPermission(id);
      pending.resolve({ outcome: { outcome: 'cancelled' } });
      this.emit('approval_withdrawn', id);
    }
    for (const [id, pending] of this.pendingQuestions) {
      if (!pending.childSessionId || !subtree.has(pending.childSessionId)) continue;
      pending.cleanup?.();
      this.releaseSubagentInput(pending.childSessionId);
      pending.resolve({ action: 'cancel' });
      this.pendingQuestions.delete(id);
      this.emit('question_withdrawn', id);
    }
  }

  /** An unanswered question ends with its connection: it can't be answered later. */
  private cancelPendingQuestions(transport?: AcpTransport, includeChildSessions = true): void {
    for (const [id, pending] of this.pendingQuestions) {
      if (transport && pending.transport !== transport) continue;
      if (!includeChildSessions && pending.childSessionId !== undefined) continue;
      pending.cleanup?.();
      if (pending.childSessionId) this.releaseSubagentInput(pending.childSessionId);
      pending.resolve({ action: 'cancel' });
      this.pendingQuestions.delete(id);
    }
  }

  private stopTransport(kill: boolean): void {
    this.cancelPendingPermissions();
    this.cancelPendingQuestions();
    this.cancelSignIns();
    const child = this.transport?.process ?? null;
    child?.stdin?.end();
    if (kill) killTree(child, { detached: process.platform !== 'win32' });
    this.transport = null;
    this.sessionId = null;
  }

  /**
   * An answer is identified by its request id alone, and an id is good for one answer: it is
   * removed before anything else happens, so a repeated, late or old-connection answer finds
   * nothing and does nothing. The adapter keeps no memory of earlier answers.
   */
  public respondToApproval(requestId: string, decision: 'allow' | 'deny', _message?: string): AcpApprovalResult | undefined {
    const pending = this.takePendingPermission(requestId);
    if (!pending) return;
    const noticeContext = { approvalRequestId: requestId };

    const instead = 'You can tell the agent what to do instead.';
    const option = pending.plan[decision];

    if (option) {
      pending.resolve({ outcome: { outcome: 'selected', optionId: option.optionId } });
      this.emit('system', decision === 'allow'
        ? `Approved tool execution.`
        : `Denied. That request didn't run. ${instead}`, noticeContext);
      return { status: decision === 'allow' ? 'allowed' : 'denied' };
    }

    pending.resolve({ outcome: { outcome: 'cancelled' } });
    if (decision === 'allow') {
      const text = `Not run: ${pending.plan.unavailableReason} ${instead}`;
      this.emit('system', text, noticeContext);
      return { status: 'not-run', text };
    }
    this.emit('system', `Denied: ${pending.plan.denyUnavailableReason}, so the request was cancelled and didn't run. ${instead}`, noticeContext);
    return { status: 'denied' };
  }

  private askToOpenPage(
    params: UrlElicitation,
    transport: AcpTransport,
    signal?: AbortSignal,
  ): Promise<acp.CreateElicitationResponse> | acp.CreateElicitationResponse {
    if (!this.options.urlElicitation || this.listenerCount('sign_in_request') === 0) return { action: 'decline' };
    const page = typeof params.url === 'string' ? signInPage(params.url) : null;
    if (!page || typeof params.elicitationId !== 'string') {
      this.emit('system', `${this.options.label} asked you to open an address that isn't a web page elsewhere, so it was refused.`);
      return { action: 'decline' };
    }
    const message = typeof params.message === 'string' && params.message.trim()
      ? params.message.trim().slice(0, 500) : `${this.options.label} asks you to open a page.`;
    return new Promise<acp.CreateElicitationResponse>((resolve) => {
      const requestId = crypto.randomUUID();
      const onAbort = () => {
        const pending = this.pendingSignIns.get(requestId);
        if (!pending) return;
        this.pendingSignIns.delete(requestId);
        pending.cleanup?.();
        pending.resolve({ action: 'cancel' });
        if (this.transport === transport && !this.stopped) this.emit('sign_in_withdrawn', requestId);
      };
      const cleanup = signal ? () => signal.removeEventListener('abort', onAbort) : undefined;
      this.pendingSignIns.set(requestId, { resolve, cleanup, transport });
      this.signIns.set(params.elicitationId, { requestId, transport });
      signal?.addEventListener('abort', onAbort, { once: true });
      this.emit('sign_in_request', { requestId, message, ...page } satisfies AcpSignInRequest);
      if (signal?.aborted) onAbort();
    });
  }

  /** Answers a page the agent asked the person to open, once: accept once it is opened, decline to cancel. */
  public respondToSignIn(requestId: string, decision: 'accept' | 'decline'): boolean {
    const pending = this.pendingSignIns.get(requestId);
    if (!pending) return false;
    this.pendingSignIns.delete(requestId);
    pending.cleanup?.();
    if (decision === 'decline') {
      for (const [elicitationId, signIn] of this.signIns) if (signIn.requestId === requestId) this.signIns.delete(elicitationId);
    }
    pending.resolve({ action: decision });
    return true;
  }

  /** A sign-in ends with its connection: the agent can neither take an answer nor say it is over. */
  private cancelSignIns(transport?: AcpTransport): void {
    const ended = new Set<string>();
    for (const [id, pending] of this.pendingSignIns) {
      if (transport && pending.transport !== transport) continue;
      pending.cleanup?.();
      pending.resolve({ action: 'cancel' });
      this.pendingSignIns.delete(id);
      ended.add(id);
    }
    for (const [elicitationId, signIn] of this.signIns) {
      if (transport && signIn.transport !== transport) continue;
      this.signIns.delete(elicitationId);
      ended.add(signIn.requestId);
    }
    if (this.stopped) return;
    for (const requestId of ended) this.emit('sign_in_withdrawn', requestId);
  }

  /** Answers a pending form elicitation once, removing it before resolving. */
  public respondToQuestion(requestId: string, response: acp.CreateElicitationResponse): boolean {
    const pending = this.pendingQuestions.get(requestId);
    if (!pending) return false;
    this.pendingQuestions.delete(requestId);
    pending.cleanup?.();
    if (pending.childSessionId) this.releaseSubagentInput(pending.childSessionId);
    pending.resolve(response);
    return true;
  }

  private beginSubagentInput(childSessionId: string): void {
    const child = this.subagents.get(childSessionId);
    if (!child) return;
    if (child.pendingInputs === 0) child.preInputStatus = child.status;
    child.pendingInputs += 1;
    child.status = 'needs-input';
    child.endedAt = undefined;
    child.updatedAt = Date.now();
    this.emitSubagent(child);
  }

  private releaseSubagentInput(childSessionId: string): void {
    const child = this.subagents.get(childSessionId);
    if (!child || child.pendingInputs === 0) return;
    child.pendingInputs -= 1;
    if (child.pendingInputs === 0 && child.status === 'needs-input') {
      child.status = child.preInputStatus === 'needs-input' ? 'running' : child.preInputStatus;
      child.updatedAt = Date.now();
      this.emitSubagent(child);
    }
  }

  private clampSubagentText(child: InternalSubagentState, text: string): string {
    if (text.length <= MAX_SUBAGENT_ENTRY_CHARS) return text;
    child.truncated = true;
    return `${text.slice(0, MAX_SUBAGENT_ENTRY_CHARS)}…`;
  }

  private pushSubagentTrace(child: InternalSubagentState, entry: ConversationSubagentTraceEntry): number {
    child.trace.push(entry);
    if (child.trace.length > MAX_SUBAGENT_TRACE_ENTRIES) {
      const drop = child.trace.length - MAX_SUBAGENT_TRACE_ENTRIES;
      const dropped = child.trace.splice(0, drop);
      child.truncated = true;
      for (const [key, ref] of this.subagentMessages) {
        if (ref.sessionId !== child.sessionId) continue;
        if (ref.entryIndex < drop) this.subagentMessages.delete(key);
        else ref.entryIndex -= drop;
      }
      const liveActivityIds = new Set<string>();
      for (const kept of child.trace) {
        if (kept.kind === 'activity') liveActivityIds.add(kept.id);
      }
      for (const removed of dropped) {
        if (
          removed.kind === 'activity'
          && (removed.status === 'completed' || removed.status === 'failed' || removed.status === 'stopped')
          && !liveActivityIds.has(removed.id)
        ) {
          child.activities.delete(removed.id);
        }
      }
    }
    return child.trace.length - 1;
  }

  private evictFinishedSubagent(): boolean {
    let victim: InternalSubagentState | undefined;
    let victimTime = Infinity;
    for (const candidate of this.subagents.values()) {
      if (candidate.status === 'running' || candidate.status === 'needs-input') continue;
      const ts = candidate.endedAt ?? candidate.updatedAt;
      if (ts < victimTime) {
        victim = candidate;
        victimTime = ts;
      }
    }
    if (!victim) return false;
    this.subagents.delete(victim.sessionId);
    for (const [key, ref] of this.subagentMessages) {
      if (ref.sessionId === victim.sessionId) this.subagentMessages.delete(key);
    }
    for (const [key, meta] of this.subagentMessageMeta) {
      if (meta.childSessionId === victim.sessionId) {
        this.subagentMessageMeta.delete(key);
        this.pendingSubagentChunks.delete(key);
      }
    }
    this.emit('subagent_removed', victim.sessionId);
    return true;
  }

  private emitSubagent(child: InternalSubagentState): void {
    this.emit('subagent_update', {
      sessionId: child.sessionId,
      parentSessionId: child.parentSessionId,
      title: child.title,
      ...(child.description !== undefined ? { description: child.description } : {}),
      status: child.status,
      ...(child.latestAction !== undefined ? { latestAction: child.latestAction } : {}),
      ...(child.finding !== undefined ? { finding: child.finding } : {}),
      ...(child.error !== undefined ? { error: child.error } : {}),
      startedAt: child.startedAt,
      updatedAt: child.updatedAt,
      ...(child.endedAt !== undefined ? { endedAt: child.endedAt } : {}),
      trace: child.trace.map((entry) => entry.kind === 'activity' ? { ...entry, paths: [...entry.paths] } : { ...entry }),
      ...(child.truncated ? { truncated: true } : {}),
      replayed: this.replayingHistory,
    } satisfies AcpSubagentSnapshot);
  }

  private handleSubagentUpdate(parentSessionId: string, update: Record<string, unknown>): void {
    const childId = update.sessionId;
    const expectedRoot = this.sessionId ?? this.rootSessionId;
    if (typeof childId !== 'string' || !childId.trim() || (expectedRoot && childId === expectedRoot)) return;
    const now = Date.now();
    let child = this.subagents.get(childId);
    if (!child) {
      if (this.subagents.size >= MAX_SUBAGENTS_PER_SESSION && !this.evictFinishedSubagent()) return;
      child = {
        sessionId: childId,
        parentSessionId,
        title: '',
        status: 'unknown',
        sawRunning: false,
        pendingInputs: 0,
        preInputStatus: 'unknown',
        startedAt: now,
        updatedAt: now,
        activities: new Map(),
        trace: [],
      };
      this.subagents.set(childId, child);
    }

    if (Object.hasOwn(update, 'title')) {
      if (update.title === null) child.title = '';
      else if (typeof update.title === 'string') child.title = update.title.trim().slice(0, 200);
    }
    if (Object.hasOwn(update, 'description')) {
      if (update.description === null) {
        child.description = undefined;
        child.descriptionExplicit = false;
      } else if (typeof update.description === 'string') {
        child.description = this.clampSubagentText(child, update.description);
        child.descriptionExplicit = true;
      }
    }
    if (Object.hasOwn(update, 'state')) {
      const stateObj = update.state;
      let nextStatus: ConversationSubagentStatus | undefined;
      if (stateObj === null) {
        nextStatus = 'unknown';
      } else if (stateObj && typeof stateObj === 'object') {
        const stateRecord = stateObj as { state?: unknown; stopReason?: unknown; error?: unknown; message?: unknown };
        const rawState = stateRecord.state;
        if (rawState === 'running') {
          child.sawRunning = true;
          nextStatus = 'running';
          child.endedAt = undefined;
          child.error = undefined;
        } else if (rawState === 'requires_action') {
          nextStatus = 'needs-input';
          child.endedAt = undefined;
        } else if (rawState === 'idle') {
          if (stateRecord.stopReason === 'error') {
            nextStatus = 'failed';
            const rawError = stateRecord.error;
            const errText = typeof rawError === 'string'
              ? rawError
              : rawError && typeof rawError === 'object' && typeof (rawError as { message?: unknown }).message === 'string'
                ? (rawError as { message: string }).message
                : typeof stateRecord.message === 'string'
                  ? stateRecord.message
                  : undefined;
            child.error = errText ? this.clampSubagentText(child, errText) : undefined;
          } else if (stateRecord.stopReason === 'cancelled') {
            nextStatus = 'stopped';
            this.cancelSubtreePendingRequests(child.sessionId);
          } else {
            nextStatus = child.sawRunning ? 'done' : 'idle';
          }
          if (child.endedAt === undefined) child.endedAt = now;
        } else if (rawState === 'unknown') {
          nextStatus = 'unknown';
        }
      }
      if (nextStatus !== undefined) {
        const terminal = nextStatus === 'done' || nextStatus === 'failed' || nextStatus === 'stopped';
        child.preInputStatus = nextStatus === 'needs-input' ? child.preInputStatus : nextStatus;
        child.status = child.pendingInputs > 0 && !terminal ? 'needs-input' : nextStatus;
      }
    }
    if (!this.replayingHistory && this.acceptAgentMessages) {
      this.turnProducedMessage = true;
    }
    child.updatedAt = now;
    this.emitSubagent(child);
  }

  private handleSubagentSessionMessage(
    notificationSessionId: string,
    kindName: 'session_message' | 'session_message_chunk',
    update: Record<string, unknown>,
  ): void {
    const senderSessionId = typeof update.senderSessionId === 'string' ? update.senderSessionId : undefined;
    const recipientSessionId = typeof update.recipientSessionId === 'string' ? update.recipientSessionId : undefined;
    const messageId = typeof update.messageId === 'string' ? update.messageId : undefined;
    const senderMessageId = typeof update.senderMessageId === 'string' ? update.senderMessageId : undefined;
    const recipientMessageId = typeof update.recipientMessageId === 'string' ? update.recipientMessageId : undefined;
    if (!messageId) return;

    const metaKey = `${notificationSessionId}:${messageId}`;
    const hasExplicitContent = Object.hasOwn(update, 'content');
    const explicitClear = kindName === 'session_message'
      && hasExplicitContent
      && (update.content === null || (Array.isArray(update.content) && update.content.length === 0));
    const rawText = kindName === 'session_message'
      ? textFromContentArray(update.content)
      : textFromContentBlock(update.content);

    // Priority: known recipient (task) -> known sender (finding) -> notification owner -> cached metadata.
    let child: InternalSubagentState | undefined;
    let entryKind: 'task' | 'finding' = 'task';
    if (recipientSessionId && this.subagents.has(recipientSessionId)) {
      child = this.subagents.get(recipientSessionId);
      entryKind = 'task';
    } else if (senderSessionId && this.subagents.has(senderSessionId)) {
      child = this.subagents.get(senderSessionId);
      entryKind = 'finding';
    } else if (this.subagents.has(notificationSessionId)) {
      child = this.subagents.get(notificationSessionId);
      entryKind = senderSessionId === notificationSessionId ? 'finding' : 'task';
    } else {
      const savedMeta = this.subagentMessageMeta.get(metaKey);
      if (savedMeta && this.subagents.has(savedMeta.childSessionId)) {
        child = this.subagents.get(savedMeta.childSessionId);
        entryKind = savedMeta.entryKind;
      }
    }
    if (!child) {
      if (kindName === 'session_message_chunk' && rawText) {
        const now = Date.now();
        for (const [key, entry] of this.pendingSubagentChunks) {
          if (now - entry.updatedAt > PENDING_SUBAGENT_CHUNK_TTL_MS) {
            this.pendingSubagentChunks.delete(key);
          }
        }
        const prev = this.pendingSubagentChunks.get(metaKey)?.text ?? '';
        if (this.pendingSubagentChunks.has(metaKey)) {
          this.pendingSubagentChunks.delete(metaKey);
        } else {
          while (this.pendingSubagentChunks.size >= MAX_PENDING_SUBAGENT_CHUNKS) {
            const oldestKey = this.pendingSubagentChunks.keys().next().value;
            if (oldestKey === undefined) break;
            this.pendingSubagentChunks.delete(oldestKey);
          }
        }
        this.pendingSubagentChunks.set(metaKey, {
          text: (prev + rawText).slice(0, MAX_SUBAGENT_ENTRY_CHARS),
          updatedAt: now,
        });
      }
      return;
    }

    const priorMeta = this.subagentMessageMeta.get(metaKey);
    const mergedCandidateIds = [...new Set([
      messageId,
      ...(senderMessageId ? [senderMessageId] : []),
      ...(recipientMessageId ? [recipientMessageId] : []),
      ...(priorMeta?.childSessionId === child.sessionId ? priorMeta.candidateIds : []),
    ])];
    // Retain metadata even when this upsert carries no content yet so subsequent chunks route correctly.
    this.subagentMessageMeta.set(metaKey, {
      childSessionId: child.sessionId,
      entryKind,
      candidateIds: mergedCandidateIds,
    });

    const rawBuffered = this.pendingSubagentChunks.get(metaKey);
    if (rawBuffered !== undefined) this.pendingSubagentChunks.delete(metaKey);
    const bufferedChunk = rawBuffered && Date.now() - rawBuffered.updatedAt <= PENDING_SUBAGENT_CHUNK_TTL_MS
      ? rawBuffered
      : undefined;
    const text = explicitClear
      ? ''
      : bufferedChunk
        ? (kindName === 'session_message_chunk' ? `${bufferedChunk.text}${rawText}` : (rawText || bufferedChunk.text))
        : rawText;

    const candidateKeys = mergedCandidateIds.map((id) => `${child!.sessionId}:${id}`);
    let existing: { sessionId: string; entryIndex: number } | undefined;
    for (const key of candidateKeys) {
      const hit = this.subagentMessages.get(key);
      if (hit && hit.sessionId === child.sessionId) {
        existing = hit;
        break;
      }
    }

    const storeKeys = (entryIndex: number) => {
      for (const key of candidateKeys) {
        // Store a distinct ref object per key so trace trimming adjusts each key's index exactly once.
        this.subagentMessages.set(key, { sessionId: child!.sessionId, entryIndex });
      }
    };

    const now = Date.now();
    if (existing) {
      storeKeys(existing.entryIndex);
      const target = child.trace[existing.entryIndex];
      if (target && target.kind !== 'activity') {
        if (explicitClear) {
          target.text = '';
          if (target.kind === 'finding') child.finding = undefined;
          if (target.kind === 'task' && !child.descriptionExplicit) child.description = undefined;
          child.updatedAt = now;
          this.emitSubagent(child);
        } else if (text) {
          if (kindName === 'session_message_chunk') {
            target.text = this.clampSubagentText(child, target.text + text);
          } else {
            target.text = this.clampSubagentText(child, text);
          }
          if (target.kind === 'finding') child.finding = target.text.slice(0, 400);
          if (target.kind === 'task' && !child.descriptionExplicit) child.description = target.text.slice(0, 400);
          child.updatedAt = now;
          this.emitSubagent(child);
        }
      }
      return;
    }

    if (!text) return;
    const clamped = this.clampSubagentText(child, text);
    const entryIndex = this.pushSubagentTrace(child, { kind: entryKind, text: clamped, createdAt: now });
    storeKeys(entryIndex);
    if (clamped) {
      if (entryKind === 'finding') child.finding = clamped.slice(0, 400);
      if (entryKind === 'task' && !child.descriptionExplicit) child.description = clamped.slice(0, 400);
    }
    child.updatedAt = now;
    this.emitSubagent(child);
  }

  private handleChildSessionUpdate(
    child: InternalSubagentState,
    update: acp.SessionUpdate,
    rawUpdate: Record<string, unknown>,
  ): void {
    const now = Date.now();
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const rawId = rawUpdate.toolCallId;
      if (typeof rawId !== 'string' || !rawId) return;
      const rawTitle = rawUpdate.title;
      const rawKind = rawUpdate.kind;
      const rawStatus = rawUpdate.status;
      const rawLocations = rawUpdate.locations;
      const existing = child.activities.get(rawId);
      if (update.sessionUpdate === 'tool_call' || !existing) {
        if (update.sessionUpdate === 'tool_call_update' && !(typeof rawTitle === 'string' && rawTitle.length > 0)) return;
        const activity: AcpActivity = {
          id: rawId,
          title: typeof rawTitle === 'string' ? rawTitle : '',
          kind: normalizeToolKind(rawKind) ?? 'other',
          status: normalizeToolStatus(rawStatus) ?? 'pending',
          paths: extractActivityPaths(rawLocations),
        };
        child.activities.set(rawId, activity);
        this.pushSubagentTrace(child, {
          kind: 'activity',
          id: activity.id,
          title: activity.title,
          status: activity.status,
          paths: [...activity.paths],
          tool: activity.kind,
          createdAt: now,
        });
        if (activity.title) child.latestAction = activity.title;
      } else {
        const next: AcpActivity = {
          id: rawId,
          title: typeof rawTitle === 'string' && rawTitle.length > 0 ? rawTitle : existing.title,
          kind: normalizeToolKind(rawKind) ?? existing.kind,
          status: normalizeToolStatus(rawStatus) ?? existing.status,
          paths: Array.isArray(rawLocations) ? extractActivityPaths(rawLocations) : [...existing.paths],
        };
        child.activities.set(rawId, next);
        let traceIndex = -1;
        for (let idx = child.trace.length - 1; idx >= 0; idx -= 1) {
          const entry = child.trace[idx]!;
          if (entry.kind === 'activity' && entry.id === rawId) {
            traceIndex = idx;
            break;
          }
        }
        const traceEntry: ConversationSubagentTraceEntry = {
          kind: 'activity',
          id: next.id,
          title: next.title,
          status: next.status,
          paths: [...next.paths],
          tool: next.kind,
          createdAt: traceIndex >= 0 ? child.trace[traceIndex]!.createdAt : now,
        };
        if (traceIndex >= 0) child.trace[traceIndex] = traceEntry;
        else this.pushSubagentTrace(child, traceEntry);
        if (next.title) child.latestAction = next.title;
      }
      child.updatedAt = now;
      this.emitSubagent(child);
      return;
    }

    if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
      const text = textFromContentBlock(rawUpdate.content);
      if (!text) return;
      const kind = update.sessionUpdate === 'agent_thought_chunk' ? 'thought' : 'agent';
      const last = child.trace.at(-1);
      if (last && last.kind === kind) {
        last.text = this.clampSubagentText(child, last.text + text);
      } else {
        this.pushSubagentTrace(child, { kind, text: this.clampSubagentText(child, text), createdAt: now });
      }
      if (kind === 'agent') {
        let summary: ConversationSubagentTraceEntry | undefined;
        for (let idx = child.trace.length - 1; idx >= 0; idx -= 1) {
          if (child.trace[idx]!.kind === 'agent') {
            summary = child.trace[idx];
            break;
          }
        }
        if (summary && summary.kind === 'agent') child.finding = summary.text.slice(0, 400);
      }
      child.updatedAt = now;
      this.emitSubagent(child);
    }
  }

  private hasProcessExited(child: ChildProcess): boolean {
    return child.exitCode != null || (child as { signalCode?: string | null }).signalCode != null;
  }

  private pruneExitedProcesses(): void {
    for (const child of this.liveProcesses) {
      if (this.hasProcessExited(child)) {
        this.liveProcesses.delete(child);
      }
    }
  }

  private closeTransportResources(transport: AcpTransport): void {
    try {
      transport.process.stdin?.end();
    } catch {}
    try {
      void Promise.resolve(transport.connection.close()).catch(() => {});
    } catch {}
  }

  private shutdownProcesses(
    transport: AcpTransport | null,
    sessionId: string | null,
    targets: Set<ChildProcess>,
    stopGeneration: number,
  ): Promise<void> {
    if (targets.size === 0) {
      if (transport) this.closeTransportResources(transport);
      return Promise.resolve();
    }

    let settled = false;
    let forceKill: ReturnType<typeof setTimeout> | undefined;
    let exitTimeout: ReturnType<typeof setTimeout> | undefined;

    return new Promise<void>((resolve) => {
      const cleanup = () => {
        this.processExitWaiters.delete(checkDone);
        if (forceKill) clearTimeout(forceKill);
        if (exitTimeout) clearTimeout(exitTimeout);
      };

      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const hasPendingTargets = () => {
        this.pruneExitedProcesses();
        for (const proc of targets) {
          if (this.liveProcesses.has(proc)) return true;
        }
        return false;
      };

      const checkDone = () => {
        if (!hasPendingTargets()) finish();
      };

      this.processExitWaiters.add(checkDone);

      exitTimeout = setTimeout(() => {
        if (settled) return;
        const stillCurrentShutdown = this.generation === stopGeneration && this.stopped;
        if (stillCurrentShutdown && this.listenerCount('error') > 0) {
          this.emit(
            'error',
            new Error(`${this.options.label} ACP process did not stop within ${STOP_WAIT_TIMEOUT_MS}ms.`),
          );
        }
        finish();
      }, STOP_WAIT_TIMEOUT_MS);
      exitTimeout.unref?.();

      void (async () => {
        if (transport) {
          if (sessionId) {
            let cancelTimer: ReturnType<typeof setTimeout> | undefined;
            const cancelPromise = (() => {
              try {
                return Promise.resolve(transport.connection.cancel({ sessionId })).catch(() => {});
              } catch {
                return Promise.resolve();
              }
            })();
            await Promise.race([
              cancelPromise,
              new Promise<void>((r) => {
                cancelTimer = setTimeout(r, 250);
                cancelTimer.unref?.();
              }),
            ]).finally(() => {
              if (cancelTimer) clearTimeout(cancelTimer);
            });
          }
          this.closeTransportResources(transport);
        }
        if (settled) return;
        forceKill = setTimeout(() => {
          this.pruneExitedProcesses();
          for (const proc of targets) {
            if (this.liveProcesses.has(proc)) {
              killTree(proc, { detached: process.platform !== 'win32', gracePeriodMs: 250 });
            }
          }
        }, 500);
        forceKill.unref?.();
      })();
    });
  }
}
