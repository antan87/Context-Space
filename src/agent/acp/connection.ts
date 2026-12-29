/** The connection to one agent: its process, and the messages that go over its input and output. */
import * as acp from '@agentclientprotocol/sdk/unstable';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import type { AgentRole } from '../mcp-roles.js';
import { applyAcpMcpProcessEnv } from '../acp-mcp-config.js';
import { getAdapterHooks } from './catalogue.js';
import { BRAND_NAME } from '../../utils/constants.js';
import { testWorkerLimit } from '../../utils/test-workers.js';

export interface AcpConnection {
  initialize(params: acp.InitializeRequest): Promise<acp.InitializeResponse>;
  newSession(params: acp.NewSessionRequest): Promise<acp.NewSessionResponse>;
  loadSession(params: acp.LoadSessionRequest): Promise<acp.LoadSessionResponse>;
  prompt(params: acp.PromptRequest): Promise<acp.PromptResponse>;
  setSessionMode?(params: acp.SetSessionModeRequest): Promise<acp.SetSessionModeResponse>;
  setConfigOption?(params: acp.SetSessionConfigOptionRequest): Promise<acp.SetSessionConfigOptionResponse>;
  quotaStatus?(): Promise<acp.QuotaStatusResponse>;
  authStatus?(): Promise<acp.AuthStatusResponse>;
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

  public authStatus(): Promise<acp.AuthStatusResponse> {
    return this.request(acp.methods.agent.auth.status, {});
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
  const inherited = { ...process.env, ...options.env };
  const env = {
    ...inherited,
    ...testWorkerLimit(inherited),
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

/** Gives up waiting. The request itself goes on, because the protocol cannot take it back. */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${operation} timed out after ${timeoutMs}ms.`)), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
