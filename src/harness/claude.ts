import { randomUUID } from "node:crypto";
import {
  query,
  type CanUseTool,
  type Options,
  type SDKAPIRetryMessage,
  type SDKAssistantMessage,
  type SDKMessage,
  type SDKPartialAssistantMessage,
  type SDKRateLimitEvent,
  type SDKResultMessage,
  type SDKUserMessage,
  type SessionStore,
} from "@anthropic-ai/claude-agent-sdk";
import {
  formatInstalledAgentError,
  hasExplicitPathEnv,
  mergeEnvWithPath,
  resolveInstalledAgent,
  type AgentLaunch,
} from "../agent/cliAvailability.js";
import {
  type HarnessAdapter,
  type SessionHandle,
  type SessionSummary,
  AuthRequiredError,
  UnsupportedOperationError,
} from "./interface.js";
import { Pushable } from "./pushable.js";
import type {
  ApprovalDecision,
  AuthStatus,
  HarnessEvent,
  NormalizedRemainingQuota,
  NormalizedUsage,
  PatchKind,
  ResumeSpec,
  SerializedError,
  StartSpec,
  WorkspaceRef,
} from "./types.js";
import { toErrorMessage } from "../utils/errors.js";

type BaseSpec = Omit<StartSpec, "prompt"> & { prompt?: string };

function safeToIsoString(timestamp: number | undefined): string | undefined {
  if (timestamp === undefined || !Number.isFinite(timestamp)) {
    return undefined;
  }
  if (timestamp < -8.64e15 || timestamp > 8.64e15) {
    return undefined;
  }
  try {
    return new Date(timestamp).toISOString();
  } catch {
    return undefined;
  }
}

function serializeError(err: unknown): SerializedError {
  if (err instanceof Error) {
    return {
      message: err.message || "Unknown error",
      name: err.name,
      stack: err.stack,
    };
  }
  return { message: String(err) };
}

function extractFileChangedEvent(toolName: string, input: unknown): HarnessEvent | null {
  const name = toolName.replace(/^(mcp__nexusflow__|nexusflow__)/, "");
  let kind: PatchKind | null = null;
  if (name === "Write" || name === "FileWrite") {
    kind = "write";
  } else if (name === "Edit" || name === "MultiEdit" || name === "FileEdit") {
    kind = "edit";
  }
  if (!kind) return null;

  const paths: string[] = [];
  if (typeof input === "object" && input !== null) {
    const rec = input as Record<string, unknown>;
    if (typeof rec.file_path === "string") {
      paths.push(rec.file_path);
    } else if (typeof rec.path === "string") {
      paths.push(rec.path);
    } else if (typeof rec.filePath === "string") {
      paths.push(rec.filePath);
    }
    if (Array.isArray(rec.paths)) {
      for (const p of rec.paths) {
        if (typeof p === "string" && !paths.includes(p)) paths.push(p);
      }
    }
    if (Array.isArray(rec.files)) {
      for (const f of rec.files) {
        let p: unknown;
        if (typeof f === "string") {
          p = f;
        } else if (typeof f === "object" && f !== null) {
          const fileObj = f as Record<string, unknown>;
          p = fileObj.path || fileObj.file_path;
        }
        if (typeof p === "string" && !paths.includes(p)) paths.push(p);
      }
    }
  }

  return {
    type: "file_changed",
    kind,
    paths,
  };
}

function extractClaudeErrorMessage(msg: unknown, subtype?: string): string {
  const rec = typeof msg === "object" && msg !== null ? (msg as Record<string, unknown>) : undefined;
  if (Array.isArray(rec?.errors) && rec.errors.length > 0) {
    const errorStrings = rec.errors
      .map((e: unknown) => toErrorMessage(e))
      .filter((s: string) => typeof s === "string" && s.trim().length > 0);
    if (errorStrings.length > 0) {
      return errorStrings.join("; ").slice(0, 2000);
    }
  }
  if (typeof rec?.error === "string" && rec.error.trim().length > 0) {
    return rec.error.trim().slice(0, 2000);
  }
  const errObj = typeof rec?.error === "object" && rec.error !== null ? (rec.error as Record<string, unknown>) : undefined;
  if (typeof errObj?.message === "string" && errObj.message.trim().length > 0) {
    return errObj.message.trim().slice(0, 2000);
  }
  if (typeof rec?.result === "string" && rec.result.trim().length > 0) {
    return rec.result.trim().slice(0, 2000);
  }
  return subtype ? `claude turn failed: ${subtype}` : "claude turn failed";
}

export class ClaudeCodeAdapter implements HarnessAdapter {
  readonly vendor = "claude-code" as const;
  private readonly queryFn: typeof query;

  constructor(
    private readonly sessionStore?: SessionStore,
    queryFn?: typeof query,
  ) {
    this.queryFn = queryFn ?? query;
  }

  async start(spec: StartSpec): Promise<SessionHandle> {
    const resolved = this.resolveExecutable(spec);
    return this.spawn(spec, {}, resolved);
  }

  async resume(spec: ResumeSpec): Promise<SessionHandle> {
    const resolved = this.resolveExecutable(spec);
    return this.spawn(
      spec,
      {
        resume: spec.sessionId,
        forkSession: spec.mode === "fork", // audit-preserving retries => mode:"fork"
      },
      resolved,
    );
  }

  async authStatus(
    _workspace?: WorkspaceRef,
    env?: Record<string, string>,
  ): Promise<AuthStatus> {
    const mergedEnv = env ? mergeEnvWithPath(process.env, env) : process.env;
    const hasApiKey = Boolean(mergedEnv.ANTHROPIC_API_KEY);
    const hasAuthToken = Boolean(mergedEnv.ANTHROPIC_AUTH_TOKEN);
    const hasOAuth = Boolean(mergedEnv.CLAUDE_CODE_OAUTH_TOKEN);
    const hasBedrock =
      mergedEnv.CLAUDE_CODE_USE_BEDROCK === "1" ||
      Boolean(mergedEnv.AWS_ACCESS_KEY_ID);
    const hasVertex =
      mergedEnv.CLAUDE_CODE_USE_VERTEX === "1" ||
      Boolean(mergedEnv.GOOGLE_APPLICATION_CREDENTIALS);
    const hasFoundry = mergedEnv.CLAUDE_CODE_USE_FOUNDRY === "1";

    const hasOtherCredentials = hasOAuth || hasBedrock || hasVertex || hasFoundry;

    // Anthropic documented precedence: API key bills first when both exist
    if (hasApiKey || hasAuthToken) {
      return {
        configured: true,
        method: "api-key",
        hasApiKeyFallback: hasOtherCredentials,
      };
    }
    if (hasOAuth) {
      return {
        configured: true,
        method: "subscription-oauth",
        hasApiKeyFallback: false,
      };
    }
    if (hasBedrock || hasVertex || hasFoundry) {
      return {
        configured: true,
        method: "cloud-gateway",
        hasApiKeyFallback: false,
      };
    }

    const resolved = resolveInstalledAgent("claude", {
      env: mergedEnv,
      sdk: true,
      augmentPath: !hasExplicitPathEnv(env),
      requireUsable: true,
    });
    if (resolved.status.usable) {
      return {
        configured: true,
        method: "subscription-oauth",
        hasApiKeyFallback: false,
      };
    }

    return {
      configured: false,
      method: "unauthenticated",
      message:
        resolved.status.message ??
        "No Anthropic API key, Claude Code credentials, or CLI login detected.",
    };
  }

  async listSessions(_workspace: WorkspaceRef): Promise<SessionSummary[]> {
    // Requires CLAUDE_CODE_PROJECT_DIR_NAME=<workspaceId> and CLAUDE_CONFIG_DIR
    // to have been set at session start so projectKey matches across hosts (verified in Spike 2).
    throw new UnsupportedOperationError(
      "claude-code",
      "listSessions",
      "wire to sessionStore-backed listSessions() once store adapter lands",
    );
  }

  // ── internals ──────────────────────────────────────────────────────────

  private resolveExecutable(spec: BaseSpec): { launch: AgentLaunch; env: NodeJS.ProcessEnv } {
    const nativeOptions = spec.nativeOptions as Partial<Options> | undefined;
    const env = mergeEnvWithPath(nativeOptions?.env ?? process.env, spec.env);
    const resolved = resolveInstalledAgent("claude", {
      env,
      sdk: true,
      augmentPath: !hasExplicitPathEnv(spec.env) && !hasExplicitPathEnv(nativeOptions?.env),
      explicitExecutable: nativeOptions?.pathToClaudeCodeExecutable,
      requireUsable: true,
    });
    if (!resolved.launch || !resolved.status.usable) {
      throw new AuthRequiredError(this.vendor, resolved.status.message ?? "Authentication required");
    }
    return {
      launch: resolved.launch,
      env: mergeEnvWithPath(env, { PATH: resolved.path }),
    };
  }

  private spawn(
    spec: BaseSpec,
    overrides: Partial<Options>,
    resolved: { launch: AgentLaunch; env: NodeJS.ProcessEnv },
  ): SessionHandle {
    const out = new Pushable<HarnessEvent>();
    let disposed = false;
    const approvalTimers = new Map<string, NodeJS.Timeout>();

    const safePush = (ev: HarnessEvent) => {
      if (disposed) return;
      try {
        out.push(ev);
      } catch {
        // Stream ended or disposed concurrently; ignore to prevent unhandled rejections
      }
    };

    // Streaming-input mode: enables multi-turn `send()` without losing the session.
    const userInput = new Pushable<SDKUserMessage>();
    const approvals = new Map<string, (d: ApprovalDecision) => void>();
    const abort = new AbortController();

    let resolveId!: (s: string) => void;
    let rejectId!: (e: Error) => void;
    const sessionIdPromise = new Promise<string>((res, rej) => {
      resolveId = res;
      rejectId = rej;
    });
    // Armor against unhandled rejections if caller never attaches a handler before interrupt/dispose
    sessionIdPromise.catch(() => {});

    abort.signal.addEventListener(
      "abort",
      () => {
        try {
          rejectId(new DOMException("aborted", "AbortError"));
        } catch {}
      },
      { once: true },
    );

    if (spec.prompt !== undefined && spec.prompt.length > 0) {
      try {
        userInput.push({
          type: "user",
          message: {
            role: "user",
            content: [{ type: "text", text: spec.prompt }],
          },
          parent_tool_use_id: null,
        });
      } catch {}
    }

    // Approval bridge: canUseTool callback ↔ approval_required event + respondToApproval()
    const canUseTool: CanUseTool = async (_toolName, _input, { signal }) => {
      if (disposed) {
        return { behavior: "deny", message: "Session disposed" };
      }
      const requestId = randomUUID();
      safePush({
        type: "approval_required",
        requestId,
        tool: _toolName as string,
        input: _input,
      });
      // Auto-deny on timeout so handles never hang indefinitely
      return await new Promise((resolve) => {
        const timer = setTimeout(() => {
          approvalTimers.delete(requestId);
          approvals.delete(requestId);
          resolve({ behavior: "deny", message: "Approval request timed out after 5 minutes" });
        }, 5 * 60 * 1000);

        approvalTimers.set(requestId, timer);

        approvals.set(requestId, (decision: ApprovalDecision) => {
          clearTimeout(timer);
          approvalTimers.delete(requestId);
          approvals.delete(requestId);
          if (decision.behavior === "allow") {
            resolve({
              behavior: "allow",
              updatedInput: decision.updatedInput as Record<string, unknown> | undefined,
            });
          } else {
            resolve({
              behavior: "deny",
              message: decision.message,
            });
          }
        });

        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            approvalTimers.delete(requestId);
            approvals.delete(requestId);
            resolve({ behavior: "deny", message: "interrupted" });
          },
          { once: true },
        );
      });
    };

    void this.pump({
      spec,
      overrides,
      resolved,
      userInput,
      safePush,
      out,
      canUseTool,
      approvals,
      resolveId,
      rejectId,
      abortController: abort,
      isDisposed: () => disposed,
    });

    return {
      vendor: this.vendor,
      sessionId: () => sessionIdPromise,
      events: out,
      send: (prompt) => {
        if (disposed) return;
        try {
          userInput.push({
            type: "user",
            message: {
              role: "user",
              content: [{ type: "text", text: prompt }],
            },
            parent_tool_use_id: null,
          });
        } catch {}
      },
      respondToApproval: (requestId, decision) =>
        approvals.get(requestId)?.(decision),
      interrupt: async () => abort.abort(),
      dispose: async () => {
        disposed = true;
        for (const timer of approvalTimers.values()) {
          clearTimeout(timer);
        }
        approvalTimers.clear();
        approvals.clear();
        abort.abort();
        try {
          userInput.end();
        } catch {}
        try {
          out.end();
        } catch {}
      },
    };
  }

  private async pump(args: {
    spec: BaseSpec;
    overrides: Partial<Options>;
    resolved: { launch: AgentLaunch; env: NodeJS.ProcessEnv };
    userInput: Pushable<SDKUserMessage>;
    safePush: (ev: HarnessEvent) => void;
    out: Pushable<HarnessEvent>;
    canUseTool: CanUseTool;
    approvals: Map<string, (d: ApprovalDecision) => void>;
    resolveId: (s: string) => void;
    rejectId: (e: Error) => void;
    abortController: AbortController;
    isDisposed: () => boolean;
  }): Promise<void> {
    const { spec, overrides, resolved, userInput, safePush, out, canUseTool, abortController, isDisposed } = args;
    try {
      const options: Options = {
        cwd: spec.workspace.rootPath,
        additionalDirectories: spec.workspace.additionalDirectories,
        permissionMode: spec.permissionMode ?? "acceptEdits",
        maxTurns: spec.maxTurns,
        model: spec.model,
        mcpServers: spec.mcpServers,
        canUseTool,
        includePartialMessages: true, // enables stream_event deltas below
        sessionStore: this.sessionStore,
        abortController,
        ...overrides,
        // Preserve native settings while using the same launch environment as the auth probe.
        ...(spec.nativeOptions as Partial<Options>),
        pathToClaudeCodeExecutable: resolved.launch.command,
        env: resolved.env,
      };
      if (resolved.launch.args.length > 0) {
        options.executableArgs = [...(options.executableArgs ?? []), ...resolved.launch.args];
      }

      const queryHandle = this.queryFn({
        prompt: userInput,
        options,
      });

      const quotaState: { current?: NormalizedRemainingQuota } = {};
      const messageArgs = { ...args, quotaState };

      for await (const msg of queryHandle) {
        if (isDisposed()) break;
        this.mapMessage(msg, safePush, messageArgs);
      }
    } catch (err) {
      const formatted = formatInstalledAgentError("claude", err);
      const finalErr = formatted ? new Error(formatted) : err;
      try {
        args.rejectId(finalErr instanceof Error ? finalErr : new Error(String(finalErr)));
      } catch {}
      safePush({ type: "turn_failed", error: serializeError(finalErr), fatal: true });
      try {
        out.end();
      } catch {}
    }
  }

  private mapMessage(
    msg: SDKMessage,
    push: (ev: HarnessEvent) => void,
    args: {
      resolveId: (s: string) => void;
      rejectId: (e: Error) => void;
      spec: BaseSpec;
      quotaState?: { current?: NormalizedRemainingQuota };
    },
  ): void {
    switch (msg.type) {
      case "system":
        if (msg.subtype === "init") {
          args.resolveId(msg.session_id);
          push({ type: "session_started", sessionId: msg.session_id });
        } else if (msg.subtype === "api_retry") {
          const retryMsg = msg as Partial<SDKAPIRetryMessage>;
          const attempt = Number.isInteger(retryMsg.attempt) ? retryMsg.attempt! : null;
          const maxRetries = Number.isInteger(retryMsg.max_retries) ? retryMsg.max_retries! : null;
          const retryDelayMs = typeof retryMsg.retry_delay_ms === 'number' ? retryMsg.retry_delay_ms : undefined;
          const errorStatus = typeof retryMsg.error_status === 'number' ? retryMsg.error_status : undefined;
          const isRateLimit = errorStatus === 429
            || retryMsg.error === 'rate_limit'
            || (retryMsg as Record<string, unknown>).error_type === 'rate_limit';
          if (isRateLimit || retryDelayMs !== undefined) {
            const resetInSeconds = typeof retryDelayMs === 'number' && Number.isFinite(retryDelayMs)
              ? Math.ceil(retryDelayMs / 1000)
              : undefined;
            const resetsAt = typeof retryDelayMs === 'number'
              ? safeToIsoString(Date.now() + retryDelayMs)
              : undefined;
            const quota: NormalizedRemainingQuota = {
              requests: {
                unit: 'requests',
                status: 'approaching_limit',
                resetInSeconds,
                resetsAt,
              },
              warningMessage: attempt !== null && maxRetries !== null
                ? `Rate limit retry attempt ${attempt} of ${maxRetries}`
                : 'Claude request retry in progress',
              isEstimated: true,
            };
            if (args.quotaState) args.quotaState.current = quota;
            push({ type: "quota_updated", quota });
          }
        }
        break;

      case "rate_limit_event": {
        const info = (msg as SDKRateLimitEvent).rate_limit_info;
        if (info && typeof info === 'object') {
          const status: 'ok' | 'approaching_limit' | 'exceeded' =
            info.status === 'rejected' ? 'exceeded' :
            info.status === 'allowed_warning' ? 'approaching_limit' : 'ok';
          const resetsAt = typeof info.resetsAt === 'number'
            ? safeToIsoString(info.resetsAt > 1e11 ? info.resetsAt : info.resetsAt * 1000)
            : undefined;
          const utilization = typeof info.utilization === 'number' ? info.utilization : undefined;
          const quota: NormalizedRemainingQuota = {
            requests: utilization !== undefined ? {
              unit: 'percent',
              used: utilization,
              limit: 100,
              remaining: Math.max(0, 100 - utilization),
              resetsAt,
              status,
            } : undefined,
            planType: 'plan-included',
            label: typeof info.rateLimitType === 'string' ? info.rateLimitType : undefined,
            warningMessage: status !== 'ok' ? `Rate limit status: ${info.status}` : undefined,
          };
          if (args.quotaState) args.quotaState.current = quota;
          push({ type: "quota_updated", quota });
        }
        break;
      }

      case "stream_event": {
        // Partial assistant text deltas (requires includePartialMessages).
        const event = (msg as SDKPartialAssistantMessage).event;
        if (event?.type === "content_block_delta" && event?.delta?.type === "text_delta" && event.delta.text) {
          push({ type: "text_delta", text: event.delta.text });
        }
        break;
      }

      case "assistant": {
        const assistantMsg = msg as SDKAssistantMessage;
        for (const block of assistantMsg.message?.content ?? []) {
          if (block.type === "text") {
            push({ type: "assistant_message", text: block.text });
          } else if (block.type === "tool_use") {
            push({
              type: "tool_requested",
              callId: block.id,
              tool: block.name,
              input: block.input as Record<string, unknown>,
            });
            const fileChanged = extractFileChangedEvent(block.name, block.input);
            if (fileChanged) {
              push(fileChanged);
            }
          }
        }
        break;
      }

      case "user": {
        // Tool results arrive as user messages.
        const userMsg = msg as SDKUserMessage;
        const content = userMsg.message?.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (typeof block === "object" && block !== null && "type" in block && block.type === "tool_result") {
              push({
                type: "tool_completed",
                callId: block.tool_use_id,
                ok: !block.is_error,
              });
            }
          }
        }
        break;
      }

      case "result": {
        const resultMsg = msg as SDKResultMessage;
        if (resultMsg.subtype === "success") {
          push({
            type: "turn_completed",
            usage: this.normalizeUsage(resultMsg.usage, resultMsg.total_cost_usd, args.quotaState?.current),
          });
        } else {
          push({
            type: "turn_failed",
            error: { message: extractClaudeErrorMessage(resultMsg, resultMsg.subtype) },
            fatal: resultMsg.subtype === "error_during_execution",
          });
        }
        break;
      }
    }

    if (args.spec.debugMirrorRaw) {
      push({ type: "raw", vendor: "claude-code", payload: msg });
    }
  }

  private normalizeUsage(u: unknown, costUsdEstimate?: number, quota?: NormalizedRemainingQuota): NormalizedUsage {
    const raw = typeof u === 'object' && u !== null ? (u as Record<string, unknown>) : undefined;
    const inputTokens = typeof raw?.input_tokens === 'number' ? raw.input_tokens : 0;
    const outputTokens = typeof raw?.output_tokens === 'number' ? raw.output_tokens : 0;
    const cacheRead = typeof raw?.cache_read_input_tokens === 'number' ? raw.cache_read_input_tokens : undefined;
    const cacheWrite = typeof raw?.cache_creation_input_tokens === 'number' ? raw.cache_creation_input_tokens : undefined;
    const cachedInput = (cacheRead !== undefined || cacheWrite !== undefined)
      ? (cacheRead ?? 0) + (cacheWrite ?? 0)
      : (typeof raw?.cached_input_tokens === 'number' ? raw.cached_input_tokens : undefined);

    return {
      inputTokens,
      outputTokens,
      cachedInputTokens: cachedInput,
      cacheReadInputTokens: cacheRead,
      cacheWriteInputTokens: cacheWrite,
      totalTokens: typeof raw?.total_tokens === 'number' ? raw.total_tokens : (inputTokens + outputTokens),
      costUsdEstimate,
      costConfidence: costUsdEstimate !== undefined ? 'estimated' : 'absent',
      remainingQuota: quota,
    };
  }
}
