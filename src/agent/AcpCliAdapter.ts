import * as acp from '@agentclientprotocol/sdk/unstable';
import { EventEmitter } from 'node:events';
import { killTree } from './acp/kill-tree.js';
import type { AgentExecutionProfile, AgentSession } from '../harnesses/session.js';
import { getAcpMcpServer, SESSION_SERVER_NAME } from './acp-mcp-config.js';
import { CHAT_HARNESSES, getAdapterHooks } from './acp/catalogue.js';
import type { ConversationAgent } from './acp/catalogue.js';
import type { ChatRole, LookupContext } from './acp/types.js';
import { BRAND_NAME, MCP_ROOM_URL_ENV } from '../utils/constants.js';
import { createAcpTransport, withTimeout } from './acp/connection.js';
import type { AcpAdapterClient, AcpTransport, AcpTransportFactory } from './acp/connection.js';
import { DASHBOARD_HELPER_PROMPT } from '../core/dashboard/helper.js';
import { extractAcpUsage } from './acp/content.js';
import { AgentProcesses } from './acp/processes.js';
import { PendingRequests } from './acp/pending-requests.js';
import type { AcpApprovalResult, UrlElicitation } from './acp/pending-requests.js';
import { SessionUpdates } from './acp/session-updates.js';

export { createAcpTransport } from './acp/connection.js';
export type { AcpAdapterClient, AcpConnection, AcpTransportFactory } from './acp/connection.js';
export { extractAcpUsage } from './acp/content.js';
export type { AcpActivity } from './acp/content.js';
export { decideReadOnlyPermission, signInPage } from './acp/pending-requests.js';
export type { AcpHistoryEntry } from './acp/session-updates.js';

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
  /** How long the agent may take to answer its first message. */
  startTimeoutMs?: number;
  loginCommand?: string;
  validateSessionId?: (id: string) => boolean;
  transportFactory?: AcpTransportFactory;
}

/** A failure already worded for the person: shown as it is. */
class PlainAgentError extends Error {}

/** ACP ids are opaque JSON values, but control characters and unbounded input are never accepted. */
export function isSafeAcpSessionId(id: string): boolean {
  return id.length > 0 && id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id);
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
  private readonly processes: AgentProcesses;
  private readonly updates: SessionUpdates;
  private readonly requests: PendingRequests;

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
  private cliQuotaAbort: AbortController | null = null;
  private cliQuotaRefresh: Promise<void> | null = null;
  private rootSessionId: string | null = null;
  private confirmMode?: (sessionId: string, modeId: string) => void;
  private configRequest = 0;
  private acknowledgedConfigRequest = 0;
  /** The turn now in progress; a turn that ended after a restart is no longer this one. */
  private currentTurn: { cancelled: boolean } | null = null;
  private stopped = false;
  private stopPromise: Promise<void> | null = null;
  private reportedProcessFailure = false;
  private takesPictures = false;

  constructor(options: AcpCliAdapterOptions) {
    super();
    this.options = options;
    this.transportFactory = options.transportFactory ?? createAcpTransport;
    const emit = (event: string, ...args: unknown[]) => { this.emit(event, ...args); };
    this.processes = new AgentProcesses(options.label);
    this.updates = new SessionUpdates({
      harness: options.harness,
      ownSession: () => this.sessionId ?? this.rootSessionId,
      inTurn: () => this.currentTurn !== null,
      cancelRequestsOf: (sessionIds) => this.requests.cancelOf(sessionIds),
      emit,
    });
    this.requests = new PendingRequests({
      label: options.label,
      harness: options.harness,
      subagents: this.updates.subagents,
      isCurrent: (transport) => this.transport === transport && !this.stopped,
      isStopped: () => this.stopped,
      step: (toolCallId) => this.updates.activities.get(toolCallId),
      emit,
      listenerCount: (event) => this.listenerCount(event),
    });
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
    this.updates.clear();
    this.updates.listening = false;
    this.updates.turnProducedMessage = false;
    this.sessionId = null;
    this.rootSessionId = null;
    this.cliQuotaAbort?.abort();
    this.cliQuotaAbort = null;
    this.cliQuotaRefresh = null;

    const generation = ++this.generation;
    const role = executionProfile === 'workspace-write' ? 'developer' : executionProfile === 'dashboards' ? 'dashboards' : 'review';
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
    if (role === 'dashboards' && !(mcpRole && hooks?.mcp?.onlyServerMeta)) {
      throw new PlainAgentError(`${this.options.label} cannot be the dashboard helper yet, because it cannot be kept away from your files.`);
    }
    const sessionMeta = role === 'dashboards' ? hooks?.mcp?.onlyServerMeta?.(SESSION_SERVER_NAME, DASHBOARD_HELPER_PROMPT)
      : mcpRole ? hooks?.mcp?.sessionMeta?.() : undefined;
    // What a room participant may change follows its live mode, checked in src/mcp/server.ts; launch the session
    // server with 'developer' so clients that cache tools/list can call write tools once the person lets them edit.
    const sessionMcpRole: ChatRole | undefined = mcpRole && role !== 'dashboards' && mcpExtraEnv?.[MCP_ROOM_URL_ENV] ? 'developer' : mcpRole;
    // The agent starts this server itself and may not hand on its own environment, so the server is told who calls it.
    const mcpEnv = { ...(this.options.harness ? { CTXSPACE_HARNESS: this.options.harness } : {}), ...mcpExtraEnv };
    const sessionConfig = {
      cwd,
      mcpServers: sessionMcpRole ? [getAcpMcpServer(toolsWorkspace, sessionMcpRole, mcpEnv)] : [],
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
      if (this.updates.listening) publishMode();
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
        return this.requests.askPermission(params, requestTransport, signal);
      },
      createElicitation: async (params, signal) => {
        if (this.stopped || !own || this.transport !== own || signal?.aborted) return { action: 'cancel' };
        if (params.mode === 'url') {
          return this.options.urlElicitation ? this.requests.askToOpenPage(params as UrlElicitation, own, signal) : { action: 'decline' };
        }
        if (params.mode !== 'form' || !this.options.formElicitation || this.listenerCount('question_request') === 0) {
          return { action: 'decline' };
        }
        return this.requests.askQuestion(params, own, signal);
      },
      completeElicitation: ({ elicitationId }) => {
        if (own) this.requests.signInIsOver(elicitationId, own);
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
          if (expectedRoot && params.sessionId !== expectedRoot) {
            this.updates.subagents.settings(params.sessionId, update.configOptions);
            return;
          }
          const mode = update.configOptions.find((option) => option.type === 'select' && option.category === 'mode');
          if (mode?.type === 'select') updateMode(params.sessionId, mode.currentValue);
          this.emit('config', update.configOptions);
          return;
        }
        this.updates.handle(params);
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
    this.processes.observe(transport, (error) => {
      // Only the current connection's process may report a failure: an old one's exit says nothing about the new one.
      if (!this.stopped && this.transport === transport) this.reportConnectionFailure(error);
    });

    // A closed connection can't ask for anything more, and only the active one may report a failure.
    void transport.connection.closed.then(
      () => {
        own = null;
        if (this.transport !== transport) return;
        this.requests.cancelAll();
        // Nothing more can come from it, also when its process goes on.
        if (!this.stopped) this.reportConnectionFailure(new Error('ACP connection closed'));
      },
      (error) => {
        own = null;
        if (this.transport !== transport) return;
        this.requests.cancelAll();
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
      // Not in the protocol yet: the bridges send a command's output, also while it runs, to a client that says this.
      _meta: { terminal_output_delta: true },
    } as acp.ClientCapabilities;
    const initialized = await withTimeout(transport.connection.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities,
      clientInfo: { name: BRAND_NAME, version: '2.0.0' },
    }), this.options.startTimeoutMs ?? 10_000, `${this.options.label} ACP initialization`);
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
        this.updates.replaying = true;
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
            this.updates.replaying = false;
            this.updates.forgetTurn();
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
    this.updates.listening = true;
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
    if (!transport || this.stopped) return;
    if (this.quotaTransport === transport && transport.connection.quotaStatus) {
      try {
        const quota = await withTimeout(transport.connection.quotaStatus(), 10_000, `${this.options.label} usage limits`);
        if (this.transport === transport) this.reportQuota(quota);
      } catch {
        // Unknown limits stay as they were; the next turn asks again.
      }
      return;
    }
    const accountQuota = getAdapterHooks(this.options.harness)?.accountQuota;
    if (accountQuota?.mode !== 'cli') return;
    if (!this.cliQuotaRefresh) {
      const launch = {
        command: this.options.executable,
        args: [...this.options.args],
        env: { ...process.env, ...this.options.env },
        shell: this.options.shell ?? false,
      };
      const abort = new AbortController();
      this.cliQuotaAbort = abort;
      const pending = (async () => {
        try {
          const result = await accountQuota.read(launch, {
            timeoutMs: 10_000,
            signal: abort.signal,
          });
          if (this.transport === transport && !this.stopped && result.ok && result.limits) {
            this.emit('limits', result.limits);
          }
        } catch {
          // Unknown limits stay as they were; the next turn asks again.
        }
      })().finally(() => {
        if (this.cliQuotaRefresh === pending) this.cliQuotaRefresh = null;
        if (this.cliQuotaAbort === abort) this.cliQuotaAbort = null;
      });
      this.cliQuotaRefresh = pending;
    }
    await this.cliQuotaRefresh;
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
      this.requests.cancelTurn(this.transport);
      await this.transport.connection.cancel({ sessionId: this.sessionId });
    } else if (this.updates.inOwnTurn && this.transport && this.sessionId) {
      this.requests.cancelTurn(this.transport);
      await this.transport.connection.cancel({ sessionId: this.sessionId });
      await this.updates.ownTurnStopped();
    }
  }

  /** `notes` go to the agent as extra text after the message, such as the plan's open questions; the person never wrote them. */
  public async send(
    data: string,
    notes: readonly string[] = [],
    /** Read only once the agent is ready, and only for one that takes pictures. */
    readPictures?: () => Promise<{ data: string; mimeType: string }[]>,
  ): Promise<void> {
    if (this.currentTurn || this.stopped || !data) return;
    // The message takes over from what the agent does by itself.
    this.updates.endOwnTurn();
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

      this.updates.turnProducedMessage = false;
      this.updates.forgetTurn();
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
      // A stop ends the commands of its turn, and the agent then says nothing more about them.
      if (result.stopReason !== 'cancelled') this.updates.keepRunningCommands();

      // 'turn_failed' tells the conversation that this turn did not finish its work, so nothing queued follows it.
      if (result.stopReason !== 'end_turn' && result.stopReason !== 'cancelled') {
        this.emit('system', `${this.options.label} stopped the turn: ${result.stopReason}.`);
        this.emit('turn_failed');
      } else if (result.stopReason === 'end_turn' && !this.updates.turnProducedMessage) {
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
        this.requests.cancelTurn(turnTransport);
      }
      if (!replaced()) this.updates.forgetTurn();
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

    this.requests.cancelAll();
    const transport = this.transport;
    const sessionId = this.currentTurn ? this.sessionId : null;
    this.transport = null;
    this.sessionId = null;
    this.rootSessionId = null;
    const quotaAbort = this.cliQuotaAbort;
    const quotaRefresh = this.cliQuotaRefresh;
    this.cliQuotaAbort = null;
    this.cliQuotaRefresh = null;
    quotaAbort?.abort();
    this.currentTurn = null;
    this.updates.clear();

    const shutdown = this.processes.shutdown(transport, sessionId, (error) => {
      if (this.generation === stopGeneration && this.stopped && this.listenerCount('error') > 0) this.emit('error', error);
    });
    this.stopPromise = quotaRefresh
      ? Promise.all([shutdown, quotaRefresh.catch(() => undefined)]).then(() => undefined)
      : shutdown;
    this.emit('close', 0);
    return this.stopPromise;
  }

  private reportConnectionFailure(error: unknown): void {
    if (this.reportedProcessFailure) return;
    this.reportedProcessFailure = true;
    const child = this.transport?.process;
    const generation = this.generation;
    this.emit('connection_error');
    if (child && error instanceof Error && error.message === 'ACP connection closed') {
      void this.processes.closedReason(child, error).then((reason) => {
        if (!this.stopped && this.generation === generation) this.emit('error', this.toActionableError(reason, 'connection'));
      });
    } else {
      // A start that timed out says more with what the process printed while it hung.
      const printed = child && error instanceof Error && / timed out after \d+ms\.$/.test(error.message)
        ? this.processes.printed(child) : undefined;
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

  private stopTransport(kill: boolean): void {
    this.requests.cancelAll();
    this.updates.closeOwnTurn();
    const child = this.transport?.process ?? null;
    child?.stdin?.end();
    if (kill) killTree(child, { detached: process.platform !== 'win32' });
    this.transport = null;
    this.sessionId = null;
    this.cliQuotaAbort?.abort();
    this.cliQuotaAbort = null;
    this.cliQuotaRefresh = null;
  }

  /** Answers a permission request, once. A repeated or late answer does nothing. */
  public respondToApproval(requestId: string, decision: 'allow' | 'deny'): AcpApprovalResult | undefined {
    return this.requests.answerPermission(requestId, decision);
  }

  /** Answers a page the agent asked the person to open, once: accept once it is opened, decline to cancel. */
  public respondToSignIn(requestId: string, decision: 'accept' | 'decline'): boolean {
    return this.requests.answerSignIn(requestId, decision);
  }

  /** Answers a question, once. */
  public respondToQuestion(requestId: string, response: acp.CreateElicitationResponse): boolean {
    return this.requests.answerQuestion(requestId, response);
  }

}
