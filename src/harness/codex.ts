import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  Codex,
  type CodexOptions,
  type SandboxMode,
  type Thread,
  type ThreadEvent,
  type ThreadItem,
  type ThreadOptions,
} from "@openai/codex-sdk";
import {
  detectCodexCliStatus,
  formatInstalledAgentError,
  type AgentLaunch,
  hasExplicitPathEnv,
  mergeEnvWithPath,
  resolveInstalledAgent,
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
  AuthStatus,
  HarnessEvent,
  NormalizedUsage,
  PatchKind,
  ResumeSpec,
  SerializedError,
  StartSpec,
  WorkspaceRef,
} from "./types.js";

type BaseSpec = Omit<StartSpec, "prompt"> & { prompt?: string };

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

function mapPatchKind(rawKind?: string): PatchKind {
  switch (rawKind) {
    case "add":
      return "write";
    case "update":
      return "edit";
    case "delete":
      return "delete";
    default:
      return (rawKind as PatchKind) ?? "edit";
  }
}

export class CodexAdapter implements HarnessAdapter {
  readonly vendor = "codex" as const;
  private clientOpts: NonNullable<ConstructorParameters<typeof Codex>[0]>;
  private clientFactory?: (opts: ConstructorParameters<typeof Codex>[0]) => Codex;

  constructor(
    clientOpts: ConstructorParameters<typeof Codex>[0] = {},
    clientFactory?: (opts: ConstructorParameters<typeof Codex>[0]) => Codex,
  ) {
    this.clientOpts = clientOpts ?? {};
    this.clientFactory = clientFactory;
  }

  private resolveExecutable(spec: StartSpec | ResumeSpec): {
    executable: string;
    launch: AgentLaunch;
    env: Record<string, string>;
    apiKey?: string;
  } {
    const mergedRaw = mergeEnvWithPath(this.clientOpts.env ?? process.env, spec.env);
    const combined: Record<string, string> = {};
    for (const [k, v] of Object.entries(mergedRaw)) {
      if (v !== undefined) combined[k] = v;
    }

    const hasExplicitPath =
      hasExplicitPathEnv(this.clientOpts.env) || hasExplicitPathEnv(spec.env);

    const resolved = resolveInstalledAgent("codex", {
      env: combined,
      sdk: true,
      augmentPath: !hasExplicitPath,
      explicitExecutable: this.clientOpts.codexPathOverride,
    });
    if (!resolved.launch) {
      throw new Error(
        resolved.status.message ?? "Codex was not found on PATH. Install Codex, then try again.",
      );
    }
    const cleanPath = resolved.path;

    if (process.platform === "win32") {
      for (const key of Object.keys(combined)) {
        if (key.toLowerCase() === "path") delete combined[key];
      }
      combined.Path = cleanPath;
    }
    combined.PATH = cleanPath;

    return {
      executable: resolved.launch.command, launch: resolved.launch, env: combined,
      apiKey: this.effectiveApiKey(spec.env, combined),
    };
  }

  private effectiveApiKey(sessionEnv: NodeJS.ProcessEnv | undefined, mergedEnv: NodeJS.ProcessEnv): string | undefined {
    return this.clientOpts.apiKey || sessionEnv?.OPENAI_API_KEY || sessionEnv?.CODEX_API_KEY
      || mergedEnv.OPENAI_API_KEY || mergedEnv.CODEX_API_KEY;
  }

  private getClient(
    spec: StartSpec | ResumeSpec,
    resolved: { executable: string; env: Record<string, string>; apiKey?: string },
  ): Codex {
    const config: Record<string, unknown> = {
      ...(this.clientOpts.config as Record<string, unknown> | undefined),
    };

    if (spec.mcpServers) {
      config.mcp_servers = spec.mcpServers;
    }

    const options: CodexOptions = {
      ...this.clientOpts,
      codexPathOverride: resolved.executable,
      apiKey: resolved.apiKey,
      env: resolved.env,
      ...(Object.keys(config).length > 0
        ? { config: config as unknown as NonNullable<CodexOptions['config']> }
        : {}),
    };

    return this.clientFactory ? this.clientFactory(options) : new Codex(options);
  }

  async start(spec: StartSpec): Promise<SessionHandle> {
    const resolved = this.resolveExecutable(spec);
    const auth = this.checkAuth(resolved.env, resolved.apiKey, resolved.launch);
    if (!auth.configured) {
      throw new AuthRequiredError(this.vendor, auth.message ?? "Authentication required");
    }
    const client = this.getClient(spec, resolved);

    const sandboxMode: SandboxMode =
      spec.permissionMode === "acceptEdits" ||
      spec.permissionMode === "bypassPermissions" ||
      (spec.permissionMode as string) === "workspace-write"
        ? "workspace-write"
        : "read-only";

    const thread = client.startThread({
      workingDirectory: spec.workspace.rootPath,
      // NexusFlow workspaces are multi-repo roots => usually NOT a git repo.
      // Without this, Codex refuses to run (verified in Spike 4).
      skipGitRepoCheck: true,
      sandboxMode,
      approvalPolicy: "never",
      ...(spec.model ? { model: spec.model } : {}),
      ...(spec.nativeOptions as Record<string, unknown>),
    });
    return this.spawn(spec, thread);
  }

  async resume(spec: ResumeSpec): Promise<SessionHandle> {
    if (spec.mode === "fork") {
      // Known asymmetry: no native fork. Emulate later via NexusFlow-side
      // history replay onto a fresh thread. Until then, degrade loudly.
      throw new UnsupportedOperationError(
        "codex",
        "fork",
        "no native fork; emulate via history replay (Phase 3)",
      );
    }
    const resolved = this.resolveExecutable(spec);
    const auth = this.checkAuth(resolved.env, resolved.apiKey, resolved.launch);
    if (!auth.configured) {
      throw new AuthRequiredError(this.vendor, auth.message ?? "Authentication required");
    }
    const client = this.getClient(spec, resolved);

    const sandboxMode: SandboxMode =
      spec.permissionMode === "acceptEdits" ||
      spec.permissionMode === "bypassPermissions" ||
      (spec.permissionMode as string) === "workspace-write"
        ? "workspace-write"
        : "read-only";

    const thread = client.resumeThread(spec.sessionId, {
      workingDirectory: spec.workspace.rootPath,
      skipGitRepoCheck: true,
      sandboxMode,
      approvalPolicy: "never",
      ...(spec.model ? { model: spec.model } : {}),
      ...(spec.nativeOptions as ThreadOptions),
    });
    return this.spawn(spec, thread);
  }

  async authStatus(
    _workspace?: WorkspaceRef,
    env?: Record<string, string>,
  ): Promise<AuthStatus> {
    const mergedEnv = mergeEnvWithPath(this.clientOpts.env ?? process.env, env);
    return this.checkAuth(mergedEnv, this.effectiveApiKey(env, mergedEnv), undefined, !hasExplicitPathEnv(this.clientOpts.env) && !hasExplicitPathEnv(env));
  }

  private checkAuth(mergedEnv: NodeJS.ProcessEnv, apiKey: string | undefined, launch?: AgentLaunch, augmentPath = false): AuthStatus {
    // Probe Codex CLI authentication file
    const codexHome = mergedEnv.CODEX_HOME || path.join(os.homedir(), ".codex");
    const authFile = path.join(codexHome, "auth.json");
    const hasAuthFile = fs.existsSync(authFile);

    if (apiKey) {
      return {
        configured: true,
        method: "api-key",
        hasApiKeyFallback: hasAuthFile,
      };
    }

    if (hasAuthFile) {
      return {
        configured: true,
        method: "chatgpt-signin",
        hasApiKeyFallback: false,
      };
    }

    // Keyring-backed or host-managed logins have no local auth.json; defer to
    // `codex login status` via the shared lookup.
    const status = launch
      ? detectCodexCliStatus({ env: mergedEnv, launch, hasBinary: true })
      : resolveInstalledAgent("codex", {
        env: mergedEnv,
        sdk: true,
        augmentPath,
        explicitExecutable: this.clientOpts.codexPathOverride,
        requireUsable: true,
      }).status;
    if (status.usable) {
      return {
        configured: true,
        method: "chatgpt-signin",
        hasApiKeyFallback: false,
      };
    }

    return {
      configured: false,
      method: "unauthenticated",
      message:
        status.message ??
        "Codex is not signed in. Sign in with `codex login` or set OPENAI_API_KEY.",
    };
  }

  async listSessions(_workspace: WorkspaceRef): Promise<SessionSummary[]> {
    throw new UnsupportedOperationError(
      "codex",
      "listSessions",
      "~/.codex/sessions rollout files are opaque; NexusFlow DB rows are source of truth",
    );
  }

  // ── internals ──────────────────────────────────────────────────────────

  private spawn(spec: BaseSpec, thread: Thread): SessionHandle {
    const out = new Pushable<HarnessEvent>();
    // Serial turn queue: Codex threads support sequential runs, not concurrent ones.
    const turnQueue: string[] = [];
    let draining = false;
    let disposed = false;
    let currentAbort: AbortController | null = null;

    const safePush = (ev: HarnessEvent) => {
      if (disposed) return;
      try {
        out.push(ev);
      } catch {
        // Stream ended or disposed concurrently
      }
    };

    let resolveId!: (s: string) => void;
    let rejectId!: (e: Error) => void;
    const sessionIdPromise = new Promise<string>((res, rej) => {
      resolveId = res;
      rejectId = rej;
    });
    // Armor against unhandled rejections if caller never attaches a handler before interrupt/dispose
    sessionIdPromise.catch(() => {});

    const drain = async () => {
      if (draining || disposed) return;
      draining = true;
      try {
        while (turnQueue.length > 0 && !disposed) {
          const prompt = turnQueue.shift()!;
          currentAbort = new AbortController();
          const canContinue = await this.runTurn(
            thread,
            prompt,
            safePush,
            out,
            spec,
            resolveId,
            rejectId,
            currentAbort.signal,
            () => disposed,
          );
          currentAbort = null;
          if (!canContinue) {
            // A fatal turn closes the public event stream. Make the handle
            // terminal too, so queued or later prompts cannot run invisibly.
            disposed = true;
            turnQueue.length = 0;
            break;
          }
        }
      } finally {
        draining = false;
      }
    };

    if (spec.prompt !== undefined && spec.prompt.length > 0) {
      turnQueue.push(spec.prompt);
      void drain();
    }

    return {
      vendor: this.vendor,
      sessionId: () => sessionIdPromise,
      events: out,
      send: (prompt) => {
        if (disposed) return;
        turnQueue.push(prompt);
        void drain();
      },
      respondToApproval: (_requestId, _decision) => {
        // Codex approvals are configured at thread startup (sandboxMode/approvalPolicy).
      },
      interrupt: async () => {
        if (currentAbort) {
          currentAbort.abort();
        }
      },
      dispose: async () => {
        disposed = true;
        turnQueue.length = 0;
        if (currentAbort) {
          currentAbort.abort();
        }
        try {
          out.end();
        } catch {}
      },
    };
  }

  private async runTurn(
    thread: Thread,
    prompt: string,
    safePush: (ev: HarnessEvent) => void,
    out: Pushable<HarnessEvent>,
    spec: BaseSpec,
    resolveId: (s: string) => void,
    rejectId: (e: Error) => void,
    signal: AbortSignal,
    isDisposed: () => boolean,
  ): Promise<boolean> {
    try {
      const run = await thread.runStreamed(prompt, { signal });
      for await (const ev of run.events) {
        if (isDisposed()) break;
        this.mapEvent(ev, safePush, resolveId);
        if (spec.debugMirrorRaw) {
          safePush({ type: "raw", vendor: "codex", payload: ev });
        }
      }
      return true;
    } catch (err) {
      const formatted = formatInstalledAgentError("codex", err);
      const finalErr = formatted ? new Error(formatted) : err;
      try {
        rejectId(finalErr instanceof Error ? finalErr : new Error(String(finalErr)));
      } catch {}
      safePush({ type: "turn_failed", error: serializeError(finalErr), fatal: true });
      try {
        out.end();
      } catch {}
      return false;
    }
  }

  private mapEvent(
    ev: ThreadEvent,
    push: (ev: HarnessEvent) => void,
    resolveId: (s: string) => void,
  ): void {
    switch (ev.type) {
      case "thread.started":
        resolveId(ev.thread_id);
        push({ type: "session_started", sessionId: ev.thread_id });
        break;

      case "item.started":
      case "item.updated":
        // Item in progress (commands, tool calls)
        break;

      case "item.completed":
        this.mapItem(ev.item, push);
        break;

      case "turn.completed":
        push({ type: "turn_completed", usage: this.normalizeUsage(ev.usage) });
        // Streams stay open across consecutive turns until explicit dispose()
        break;

      case "turn.failed":
        push({
          type: "turn_failed",
          error: { message: ev.error.message ?? "codex turn failed" },
          fatal: true,
        });
        break;

      case "error":
        push({
          type: "turn_failed",
          error: { message: ev.message },
          fatal: true,
        });
        break;
    }
  }

  private mapItem(item: ThreadItem, push: (ev: HarnessEvent) => void): void {
    switch (item.type) {
      case "agent_message":
        push({ type: "assistant_message", text: item.text });
        break;
      case "file_change":
        push({
          type: "file_changed",
          kind: mapPatchKind(item.changes?.[0]?.kind),
          paths: item.changes?.map((c) => c.path) ?? [],
        });
        break;
      case "command_execution":
        push({
          type: "tool_completed",
          callId: item.id,
          ok: item.exit_code === 0,
          outputSummary: item.aggregated_output?.slice(0, 500),
        });
        break;
      case "mcp_tool_call":
        push({ type: "tool_completed", callId: item.id, ok: item.status === "completed" });
        break;
      default:
        // reasoning / web_search / todo_list — pass-through only via raw mirroring
        break;
    }
  }

  private normalizeUsage(u?: {
    input_tokens?: number;
    cached_input_tokens?: number;
    cache_write_input_tokens?: number;
    output_tokens?: number;
    reasoning_output_tokens?: number;
    total_tokens?: number;
  }): NormalizedUsage {
    const inputTokens = typeof u?.input_tokens === 'number' ? u.input_tokens : 0;
    const outputTokens = typeof u?.output_tokens === 'number' ? u.output_tokens : 0;
    const cachedRead = typeof u?.cached_input_tokens === 'number' ? u.cached_input_tokens : undefined;
    const cachedWrite = typeof u?.cache_write_input_tokens === 'number' ? u.cache_write_input_tokens : undefined;
    const cachedSum = (cachedRead ?? 0) + (cachedWrite ?? 0);
    const hasCache = cachedRead !== undefined || cachedWrite !== undefined;
    const cachedInputTokens = (hasCache && cachedSum > 0)
      ? cachedSum
      : (cachedRead !== undefined ? cachedRead : undefined);

    const totalTokens = typeof u?.total_tokens === 'number'
      ? u.total_tokens
      : (inputTokens + outputTokens);

    return {
      inputTokens,
      outputTokens,
      ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
      ...(cachedRead !== undefined ? { cacheReadInputTokens: cachedRead } : {}),
      ...(cachedWrite !== undefined ? { cacheWriteInputTokens: cachedWrite } : {}),
      ...(typeof u?.reasoning_output_tokens === 'number' ? { reasoningOutputTokens: u.reasoning_output_tokens } : {}),
      totalTokens,
      costConfidence: 'absent',
    };
  }
}
