/**
 * What an agent asks the person: a permission, a question, or to open a page to sign in. Each waits here for one answer,
 * and ends with the turn or the connection that asked.
 */
import type * as acp from '@agentclientprotocol/sdk/unstable';
import { getAdapterHooks } from './catalogue.js';
import { planPermission, preparePermission } from './requests.js';
import type { PermissionPlan } from './requests.js';
import type { AcpTransport } from './connection.js';
import type { AcpActivity } from './content.js';
import { Subagents } from './subagents.js';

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

export type UrlElicitation = Extract<acp.CreateElicitationRequest, { mode: 'url' }>;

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

/** What the requests need from the connection to their agent. */
export interface RequestHost {
  /** The agent's name. */
  label: string;
  harness?: string;
  subagents: Subagents;
  /** Whether this connection is still the one in use. */
  isCurrent(transport: AcpTransport): boolean;
  isStopped(): boolean;
  /** An earlier step of the agent itself, by the id the agent gave it. */
  step(toolCallId: string): AcpActivity | undefined;
  emit(event: string, ...args: unknown[]): void;
  listenerCount(event: string): number;
}

export class PendingRequests {
  private readonly permissions = new Map<string, {
    resolve: (response: acp.RequestPermissionResponse) => void;
    plan: PermissionPlan;
    cleanup?: () => void;
    childSessionId?: string;
    /** The connection that asked: only its own turn or its own end may cancel the request. */
    transport: AcpTransport;
  }>();
  private readonly questions = new Map<string, {
    resolve: (response: acp.CreateElicitationResponse) => void;
    cleanup?: () => void;
    childSessionId?: string;
    /** The connection that asked: only its own turn or its own end may cancel the request. */
    transport: AcpTransport;
  }>();
  /** Pages the agent asked the person to open. Not tied to a turn: Claude asks after its `/mcp reconnect` reply. */
  private readonly pages = new Map<string, {
    resolve: (response: acp.CreateElicitationResponse) => void;
    cleanup?: () => void;
    transport: AcpTransport;
  }>();
  /** The agent's elicitation id for each sign-in, until it says the sign-in is over or its connection ends. */
  private readonly signIns = new Map<string, { requestId: string; transport: AcpTransport }>();

  constructor(private readonly host: RequestHost) {}

  /** Without anyone to ask, only reading is allowed. */
  askPermission(
    params: acp.RequestPermissionRequest,
    requestTransport: AcpTransport,
    signal?: AbortSignal,
  ): acp.RequestPermissionResponse | Promise<acp.RequestPermissionResponse> {
    if (this.host.listenerCount('approval_request') === 0) return decideReadOnlyPermission(params);
    const childSessionId = typeof params.sessionId === 'string' && this.host.subagents.has(params.sessionId)
      ? params.sessionId
      : undefined;
    const earlierTool = childSessionId
      ? this.host.subagents.step(childSessionId, params.toolCall?.toolCallId)
      : this.host.step(params.toolCall?.toolCallId);
    const { plan, card } = preparePermission(params, getAdapterHooks(this.host.harness), earlierTool);
    return new Promise<acp.RequestPermissionResponse>((resolve) => {
      const requestId = crypto.randomUUID();
      const onAbort = () => {
        const pending = this.takePermission(requestId);
        if (!pending) return;
        pending.resolve({ outcome: { outcome: 'cancelled' } });
        if (this.host.isCurrent(requestTransport)) {
          this.host.emit('approval_withdrawn', requestId);
        }
      };
      const cleanup = signal ? () => signal.removeEventListener('abort', onAbort) : undefined;
      this.permissions.set(requestId, { resolve, plan, cleanup, childSessionId, transport: requestTransport });
      if (childSessionId) this.host.subagents.beginInput(childSessionId);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.host.emit('approval_request', {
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

  askQuestion(
    params: acp.CreateElicitationRequest,
    requestTransport: AcpTransport,
    signal?: AbortSignal,
  ): Promise<acp.CreateElicitationResponse> {
    return new Promise<acp.CreateElicitationResponse>((resolve) => {
      const requestId = crypto.randomUUID();
      const rawSessionId = (params as { sessionId?: unknown }).sessionId;
      const childSessionId = typeof rawSessionId === 'string' && this.host.subagents.has(rawSessionId)
        ? rawSessionId
        : undefined;
      const onAbort = () => {
        const pending = this.questions.get(requestId);
        if (!pending) return;
        this.questions.delete(requestId);
        pending.cleanup?.();
        if (pending.childSessionId) this.host.subagents.releaseInput(pending.childSessionId);
        pending.resolve({ action: 'cancel' });
        if (this.host.isCurrent(requestTransport)) {
          this.host.emit('question_withdrawn', requestId);
        }
      };
      const cleanup = signal ? () => signal.removeEventListener('abort', onAbort) : undefined;
      this.questions.set(requestId, { resolve, cleanup, childSessionId, transport: requestTransport });
      if (childSessionId) this.host.subagents.beginInput(childSessionId);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.host.emit('question_request', {
        requestId,
        request: params,
        ...(childSessionId ? { childSessionId } : {}),
      } satisfies AcpQuestionRequest);
      if (signal?.aborted) onAbort();
    });
  }

  askToOpenPage(
    params: UrlElicitation,
    transport: AcpTransport,
    signal?: AbortSignal,
  ): Promise<acp.CreateElicitationResponse> | acp.CreateElicitationResponse {
    if (this.host.listenerCount('sign_in_request') === 0) return { action: 'decline' };
    const page = typeof params.url === 'string' ? signInPage(params.url) : null;
    if (!page || typeof params.elicitationId !== 'string') {
      this.host.emit('system', `${this.host.label} asked you to open an address that isn't a web page elsewhere, so it was refused.`);
      return { action: 'decline' };
    }
    const message = typeof params.message === 'string' && params.message.trim()
      ? params.message.trim().slice(0, 500) : `${this.host.label} asks you to open a page.`;
    return new Promise<acp.CreateElicitationResponse>((resolve) => {
      const requestId = crypto.randomUUID();
      const onAbort = () => {
        const pending = this.pages.get(requestId);
        if (!pending) return;
        this.pages.delete(requestId);
        pending.cleanup?.();
        pending.resolve({ action: 'cancel' });
        if (this.host.isCurrent(transport)) this.host.emit('sign_in_withdrawn', requestId);
      };
      const cleanup = signal ? () => signal.removeEventListener('abort', onAbort) : undefined;
      this.pages.set(requestId, { resolve, cleanup, transport });
      this.signIns.set(params.elicitationId, { requestId, transport });
      signal?.addEventListener('abort', onAbort, { once: true });
      this.host.emit('sign_in_request', { requestId, message, ...page } satisfies AcpSignInRequest);
      if (signal?.aborted) onAbort();
    });
  }

  /** The agent says the sign-in is over. */
  signInIsOver(elicitationId: string, transport: AcpTransport): void {
    const signIn = this.signIns.get(elicitationId);
    if (!signIn || signIn.transport !== transport || !this.host.isCurrent(transport)) return;
    this.signIns.delete(elicitationId);
    // Over before the person opened the page: release the request as cancelled, since they never agreed
    // to open it. Claude's and Codex's bridges withdraw it themselves right after, so the answer is moot there.
    const pending = this.pages.get(signIn.requestId);
    if (pending) {
      this.pages.delete(signIn.requestId);
      pending.cleanup?.();
      pending.resolve({ action: 'cancel' });
    }
    this.host.emit('sign_in_complete', signIn.requestId);
  }

  /**
   * An answer is identified by its request id alone, and an id is good for one answer: it is
   * removed before anything else happens, so a repeated, late or old-connection answer finds
   * nothing and does nothing. The adapter keeps no memory of earlier answers.
   */
  answerPermission(requestId: string, decision: 'allow' | 'deny'): AcpApprovalResult | undefined {
    const pending = this.takePermission(requestId);
    if (!pending) return;
    const noticeContext = { approvalRequestId: requestId };

    const instead = 'You can tell the agent what to do instead.';
    const option = pending.plan[decision];

    if (option) {
      pending.resolve({ outcome: { outcome: 'selected', optionId: option.optionId } });
      this.host.emit('system', decision === 'allow'
        ? `Approved tool execution.`
        : `Denied. That request didn't run. ${instead}`, noticeContext);
      return { status: decision === 'allow' ? 'allowed' : 'denied' };
    }

    pending.resolve({ outcome: { outcome: 'cancelled' } });
    if (decision === 'allow') {
      const text = `Not run: ${pending.plan.unavailableReason} ${instead}`;
      this.host.emit('system', text, noticeContext);
      return { status: 'not-run', text };
    }
    this.host.emit('system', `Denied: ${pending.plan.denyUnavailableReason}, so the request was cancelled and didn't run. ${instead}`, noticeContext);
    return { status: 'denied' };
  }

  /** Answers a pending form elicitation once, removing it before resolving. */
  answerQuestion(requestId: string, response: acp.CreateElicitationResponse): boolean {
    const pending = this.questions.get(requestId);
    if (!pending) return false;
    this.questions.delete(requestId);
    pending.cleanup?.();
    if (pending.childSessionId) this.host.subagents.releaseInput(pending.childSessionId);
    pending.resolve(response);
    return true;
  }

  /** Answers a page the agent asked the person to open, once: accept once it is opened, decline to cancel. */
  answerSignIn(requestId: string, decision: 'accept' | 'decline'): boolean {
    const pending = this.pages.get(requestId);
    if (!pending) return false;
    this.pages.delete(requestId);
    pending.cleanup?.();
    if (decision === 'decline') {
      for (const [elicitationId, signIn] of this.signIns) if (signIn.requestId === requestId) this.signIns.delete(elicitationId);
    }
    pending.resolve({ action: decision });
    return true;
  }

  /** Everything that waits ends with the connection. */
  cancelAll(): void {
    this.cancelPermissions();
    this.cancelQuestions();
    this.cancelSignIns();
  }

  /** What the agent itself asked ends with its turn. Its helpers can go on after it. */
  cancelTurn(transport: AcpTransport): void {
    this.cancelPermissions(transport, false);
    this.cancelQuestions(transport, false);
  }

  /** What these helpers asked is withdrawn. */
  cancelOf(subtree: ReadonlySet<string>): void {
    for (const [id, pending] of this.permissions) {
      if (!pending.childSessionId || !subtree.has(pending.childSessionId)) continue;
      this.takePermission(id);
      pending.resolve({ outcome: { outcome: 'cancelled' } });
      this.host.emit('approval_withdrawn', id);
    }
    for (const [id, pending] of this.questions) {
      if (!pending.childSessionId || !subtree.has(pending.childSessionId)) continue;
      pending.cleanup?.();
      this.host.subagents.releaseInput(pending.childSessionId);
      pending.resolve({ action: 'cancel' });
      this.questions.delete(id);
      this.host.emit('question_withdrawn', id);
    }
  }

  /** An unanswered permission request ends with its connection: it can't be allowed later. */
  private cancelPermissions(transport?: AcpTransport, includeChildSessions = true): void {
    for (const [id, pending] of this.permissions) {
      if (transport && pending.transport !== transport) continue;
      if (!includeChildSessions && pending.childSessionId !== undefined) continue;
      this.takePermission(id);
      pending.resolve({ outcome: { outcome: 'cancelled' } });
    }
  }

  /** An unanswered question ends with its connection: it can't be answered later. */
  private cancelQuestions(transport?: AcpTransport, includeChildSessions = true): void {
    for (const [id, pending] of this.questions) {
      if (transport && pending.transport !== transport) continue;
      if (!includeChildSessions && pending.childSessionId !== undefined) continue;
      pending.cleanup?.();
      if (pending.childSessionId) this.host.subagents.releaseInput(pending.childSessionId);
      pending.resolve({ action: 'cancel' });
      this.questions.delete(id);
    }
  }

  /** A sign-in ends with its connection: the agent can neither take an answer nor say it is over. */
  private cancelSignIns(transport?: AcpTransport): void {
    const ended = new Set<string>();
    for (const [id, pending] of this.pages) {
      if (transport && pending.transport !== transport) continue;
      pending.cleanup?.();
      pending.resolve({ action: 'cancel' });
      this.pages.delete(id);
      ended.add(id);
    }
    for (const [elicitationId, signIn] of this.signIns) {
      if (transport && signIn.transport !== transport) continue;
      this.signIns.delete(elicitationId);
      ended.add(signIn.requestId);
    }
    if (this.host.isStopped()) return;
    for (const requestId of ended) this.host.emit('sign_in_withdrawn', requestId);
  }

  private takePermission(requestId: string) {
    const pending = this.permissions.get(requestId);
    if (!pending) return;
    this.permissions.delete(requestId);
    pending.cleanup?.();
    if (pending.childSessionId) this.host.subagents.releaseInput(pending.childSessionId);
    return pending;
  }
}
