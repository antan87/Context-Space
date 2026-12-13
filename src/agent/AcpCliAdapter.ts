import * as acp from '@agentclientprotocol/sdk';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';

import { killTree } from './CliAdapterBase.js';
import type { AgentHarness } from './ProviderRegistry.js';
import type { AgentSession } from './session.js';
import type { NormalizedUsage, NormalizedRemainingQuota } from '../harness/types.js';
import { BRAND_NAME } from '../core/constants.js';

export interface AcpConnection {
  initialize(params: acp.InitializeRequest): Promise<acp.InitializeResponse>;
  newSession(params: acp.NewSessionRequest): Promise<acp.NewSessionResponse>;
  loadSession(params: acp.LoadSessionRequest): Promise<acp.LoadSessionResponse>;
  prompt(params: acp.PromptRequest): Promise<acp.PromptResponse>;
  cancel(params: acp.CancelNotification): Promise<void>;
  close(): Promise<void>;
  readonly closed: Promise<void>;
}

export interface AcpTransport {
  process: ChildProcess;
  connection: AcpConnection;
}

export interface AcpTransportOptions {
  executable: string;
  args: string[];
  cwd: string;
  client: acp.Client;
  /** The AI tool's name, given to it as CTXSPACE_HARNESS so `ctxspace plan` records which tool made a change. */
  harness?: string;
}

export type AcpTransportFactory = (options: AcpTransportOptions) => AcpTransport;

export interface AcpCliAdapterOptions {
  executable: string;
  args: string[];
  label: string;
  harness?: string;
  loginCommand?: string;
  validateSessionId?: (id: string) => boolean;
  transportFactory?: AcpTransportFactory;
}

class FluentAcpConnection implements AcpConnection {
  private readonly connection: acp.ClientConnection;
  public readonly closed: Promise<void>;

  constructor(client: acp.Client, stream: acp.Stream) {
    const app = acp.client({ name: BRAND_NAME })
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => (
        client.requestPermission(params)
      ))
      .onNotification(acp.methods.client.session.update, ({ params }) => (
        client.sessionUpdate(params)
      ));

    this.connection = app.connect(stream);
    this.closed = this.connection.closed;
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
  const child = spawn(options.executable, options.args, {
    cwd: options.cwd,
    env: { ...process.env, FORCE_COLOR: '0', ...(options.harness ? { CTXSPACE_HARNESS: options.harness } : {}) },
    detached: process.platform !== 'win32',
    // npm installs expose a .cmd shim on Windows. All argv here is provider
    // configuration; user prompts and session ids travel inside ACP JSON.
    shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(options.executable),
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
 * NexusFlow's first ACP surface is deliberately read-only. Tool visibility is
 * also restricted by each harness' startup flags, but permission requests are
 * boundary input and must still be checked independently.
 */
export function decideReadOnlyPermission(
  params: acp.RequestPermissionRequest,
): acp.RequestPermissionResponse {
  // `toolCall.kind` is presentation metadata, not an authorization claim.
  // In particular, an outside-workspace path can still be labelled `read`.
  // Normal reads under the session cwd do not need escalation; every request
  // that reaches this callback is therefore rejected fail-closed.
  const option = (['reject_once', 'reject_always'] as acp.PermissionOptionKind[])
    .map((kind) => params.options.find((candidate) => candidate.kind === kind))
    .find(Boolean);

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
export class AcpCliAdapter extends EventEmitter implements AgentHarness {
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
  /** The turn now in progress; a turn that ended after a restart is no longer this one. */
  private currentTurn: object | null = null;
  private stopped = false;
  private reportedProcessFailure = false;
  private acceptAgentMessages = false;
  private turnProducedMessage = false;
  private stderrTail = '';
  private readonly pendingPermissions = new Map<string, {
    resolve: (response: acp.RequestPermissionResponse) => void;
    params: acp.RequestPermissionRequest;
    /** The connection that asked: only its own turn or its own end may cancel the request. */
    transport: AcpTransport;
  }>();

  constructor(options: AcpCliAdapterOptions) {
    super();
    this.options = options;
    this.transportFactory = options.transportFactory ?? createAcpTransport;
  }

  public async start(cwd: string, session?: AgentSession): Promise<void> {
    this.stopTransport(false);
    this.stopped = false;
    this.currentTurn = null;
    this.reportedProcessFailure = false;
    this.acceptAgentMessages = false;
    this.stderrTail = '';
    this.sessionId = null;
    this.turnProducedMessage = false;

    const generation = ++this.generation;
    this.ready = this.connect(cwd, session, generation).catch((error) => {
      if (!this.stopped && this.generation === generation) this.reportConnectionFailure(error);
    });
    await this.ready;
  }

  private async connect(cwd: string, requestedSession: AgentSession | undefined, generation: number): Promise<void> {
    const replaced = () => this.generation !== generation;
    // The transport this client belongs to; a request from any other (an old or closing one) is refused.
    let own: AcpTransport | null = null;
    const client: acp.Client = {
      requestPermission: async (params) => {
        if (this.stopped || !own || this.transport !== own) return { outcome: { outcome: 'cancelled' } };
        if (this.listenerCount('approval_request') > 0) {
          return new Promise<acp.RequestPermissionResponse>((resolve) => {
            const requestId = crypto.randomUUID();
            this.pendingPermissions.set(requestId, { resolve, params, transport: own! });
            this.emit('approval_request', {
              requestId,
              tool: params.toolCall?.title || 'ACP action',
              input: params.toolCall?.rawInput ? (params.toolCall.rawInput as Record<string, unknown>) : { options: params.options },
              description: params.toolCall?.kind,
            });
          });
        }
        return decideReadOnlyPermission(params);
      },
      // Only the current connection speaks for the conversation: text or usage from a replaced one is dropped.
      sessionUpdate: async (params) => {
        if (replaced() || this.transport !== own) return;
        this.handleSessionUpdate(params);
      },
    };

    const transport = this.transportFactory({
      executable: this.options.executable,
      args: [...this.options.args],
      cwd,
      client,
      ...(this.options.harness ? { harness: this.options.harness } : {}),
    });
    this.transport = transport;
    own = transport;
    this.observeProcess(transport);

    // A closed connection can't ask for anything more, and only the active one may report a failure.
    void transport.connection.closed.then(
      () => {
        own = null;
        if (this.transport === transport) this.cancelPendingPermissions();
      },
      (error) => {
        own = null;
        if (this.transport !== transport) return;
        this.cancelPendingPermissions();
        if (!this.stopped) this.reportConnectionFailure(error);
      },
    );

    const initialized = await withTimeout(transport.connection.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: BRAND_NAME, version: '2.0.0' },
    }), 10_000, `${this.options.label} ACP initialization`);
    if (replaced()) return;
    if (initialized.protocolVersion !== acp.PROTOCOL_VERSION) {
      throw new Error(
        `${this.options.label} negotiated unsupported ACP version ${initialized.protocolVersion}.`,
      );
    }

    if (requestedSession?.resume) {
      if (initialized.agentCapabilities?.loadSession) {
        await withTimeout(transport.connection.loadSession({
          sessionId: requestedSession.id,
          cwd,
          mcpServers: [],
        }), 10_000, `${this.options.label} session resume`);
        if (replaced()) return;
        this.sessionId = requestedSession.id;
      } else {
        this.emit('system', `${this.options.label} cannot resume this ACP session; starting a new one.`);
      }
    }

    if (!this.sessionId) {
      const created = await withTimeout(
        transport.connection.newSession({ cwd, mcpServers: [] }),
        10_000,
        `${this.options.label} session creation`,
      );
      if (replaced()) return;
      const validateSessionId = this.options.validateSessionId ?? isSafeAcpSessionId;
      if (!validateSessionId(created.sessionId)) {
        throw new Error(`${this.options.label} returned an invalid session id.`);
      }
      this.sessionId = created.sessionId;
    }

    // session/load replays history by protocol design. The renderer already has
    // its persisted transcript, so only forward chunks from subsequent turns.
    this.acceptAgentMessages = true;
    this.emit('session', this.sessionId);
  }

  private handleSessionUpdate(params: acp.SessionNotification): void {
    const update = params.update;

    if (update.sessionUpdate === 'usage_update') {
      const usageUpdate = update as { used?: unknown; size?: unknown };
      const rawUsed = usageUpdate.used;
      const rawSize = usageUpdate.size;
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
      this.acceptAgentMessages
      && (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk')
      && update.content.type === 'text'
      && update.content.text
    ) {
      this.turnProducedMessage = true;
      this.emit('data', update.content.text);
    }
  }

  public async send(data: string): Promise<void> {
    if (this.currentTurn || this.stopped || !data) return;
    const turn = {};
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

      this.turnProducedMessage = false;
      const result = await connection.prompt({
        sessionId: this.sessionId,
        prompt: [{ type: 'text', text: data }],
      });
      if (replaced()) return;

      if (result.usage) {
        this.emit('usage', extractAcpUsage(result.usage));
      }

      if (result.stopReason !== 'end_turn' && result.stopReason !== 'cancelled') {
        this.emit('system', `${this.options.label} stopped the turn: ${result.stopReason}.`);
      } else if (result.stopReason === 'end_turn' && !this.turnProducedMessage) {
        this.emit('error', new Error(
          `${this.options.label} ended without a recognizable response. Update the harness and try again.`,
        ));
      }
    } catch (error) {
      if (!this.stopped && !this.reportedProcessFailure && !replaced()) {
        this.emit('error', this.toActionableError(error));
      }
    } finally {
      // A request is only good during the turn that made it: once the turn is over, nobody
      // is waiting for an answer, so a late Allow must not run anything. A turn from before a
      // restart cleans up only its own connection's requests, and leaves the new turn alone.
      if (turnTransport) this.cancelPendingPermissions(turnTransport);
      if (this.currentTurn === turn) {
        this.currentTurn = null;
        if (!this.stopped) this.emit('idle');
      }
    }
  }

  public stop(): void {
    if (this.stopped) return;
    this.stopped = true;

    this.cancelPendingPermissions();
    const transport = this.transport;
    const sessionId = this.sessionId;
    this.transport = null;
    this.sessionId = null;
    if (transport) void this.shutdownTransport(transport, this.currentTurn ? sessionId : null);
    this.currentTurn = null;
    this.emit('close', 0);
  }

  /** Only the current connection's process may report a failure: an old one's exit says nothing about the new one. */
  private observeProcess(transport: AcpTransport): void {
    const child = transport.process;
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString();
      if (this.transport === transport) this.stderrTail = (this.stderrTail + text).slice(-2_000);
      console.warn(`[${this.options.label} stderr]`, text.trimEnd());
    });
    child.once('error', (error) => {
      if (!this.stopped && this.transport === transport) this.reportConnectionFailure(error);
    });
    child.once('close', (code) => {
      if (!this.stopped && this.transport === transport && !this.reportedProcessFailure) {
        const suffix = this.stderrTail ? `: ${this.stderrTail.trim()}` : '';
        this.reportConnectionFailure(
          new Error(`${this.options.label} ACP process exited with code ${code}${suffix}`),
        );
      }
    });
  }

  private reportConnectionFailure(error: unknown): void {
    if (this.reportedProcessFailure) return;
    this.reportedProcessFailure = true;
    this.emit('error', this.toActionableError(error));
    // An in-flight prompt owns the idle transition in send(). Publishing idle
    // here would let the server admit a second prompt while a turn is running.
    if (!this.currentTurn) this.emit('idle');
    this.stopTransport(true);
  }

  private toActionableError(error: unknown): Error {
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
  private cancelPendingPermissions(transport?: AcpTransport): void {
    for (const [id, pending] of this.pendingPermissions) {
      if (transport && pending.transport !== transport) continue;
      pending.resolve({ outcome: { outcome: 'cancelled' } });
      this.pendingPermissions.delete(id);
    }
  }

  private stopTransport(kill: boolean): void {
    this.cancelPendingPermissions();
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
  public respondToApproval(requestId: string, decision: 'allow' | 'deny', _message?: string): void {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) return;
    this.pendingPermissions.delete(requestId);

    // One answer covers this one request. A permanent option ("always allow" or "always
    // reject") would change the agent's rules for later requests, so it is never chosen here,
    // and neither is an id that an option of another kind shares: the agent could not tell them apart.
    const options = pending.params.options;
    const instead = 'You can tell the agent what to do instead.';
    const oneTime = options.find(o => o.kind === (decision === 'allow' ? 'allow_once' : 'reject_once'));
    const ambiguous = !!oneTime && options.some(o => o.kind !== oneTime.kind && o.optionId === oneTime.optionId);

    if (oneTime && !ambiguous) {
      pending.resolve({ outcome: { outcome: 'selected', optionId: oneTime.optionId } });
      this.emit('system', decision === 'allow'
        ? `Approved tool execution.`
        : `Denied. That request didn't run. ${instead}`);
      return;
    }

    pending.resolve({ outcome: { outcome: 'cancelled' } });
    if (decision === 'allow') {
      const permanentOnly = options.some(o => o.kind === 'allow_always');
      this.emit('system', ambiguous
        ? `Not run: the agent gave its one-time permission the same id as a different option, so the request was cancelled. ${instead}`
        : permanentOnly
          ? `Not run: the agent only offered a permanent permission, and Allow covers one request. ${instead}`
          : `Not run: the agent did not offer a one-time permission. ${instead}`);
    } else {
      this.emit('system', ambiguous
        ? `Denied: the agent gave its one-time No the same id as a different option, so the request was cancelled and didn't run. ${instead}`
        : `Denied: the agent offered no one-time No, so the request was cancelled and didn't run. ${instead}`);
    }
  }

  private async shutdownTransport(transport: AcpTransport, sessionId: string | null): Promise<void> {
    if (sessionId) {
      await Promise.race([
        transport.connection.cancel({ sessionId }).catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 250)),
      ]);
    }
    transport.process.stdin?.end();
    void transport.connection.close().catch(() => {});
    const forceKill = setTimeout(
      () => killTree(transport.process, { detached: process.platform !== 'win32', gracePeriodMs: 250 }),
      500,
    );
    forceKill.unref?.();
  }
}
