import type { QuotaStatusResponse } from '@agentclientprotocol/sdk/unstable';
import type { ConversationLimits } from '../conversation-types.js';
import type { AgentLaunch, ResolveInstalledAgentOptions, resolveDirectExecutable, resolveInstalledAgent } from '../../harnesses/cliAvailability.js';

/** `dashboards`: the dashboard helper, which has the dashboard tools and none of the agent's own. */
export type ChatRole = 'developer' | 'review' | 'dashboards';

export interface Launch extends AgentLaunch {
  env: NodeJS.ProcessEnv;
}

export type Failure = {
  issue: 'missing-cli' | 'outdated' | 'signed-out' | 'probe-failed'
    | 'session-missing' | 'session-busy' | 'quota' | 'mcp-unavailable';
  message: string;
  recoveryCommand?: string;
};

export type Found =
  | { ok: true; launch: Launch }
  | { ok: false; failure: Failure };

export interface ProbeResult {
  exitCode: number | null;
  stdout: string;
  stderr?: string;
  error?: string;
}

export interface LookupContext extends Pick<ResolveInstalledAgentOptions,
  'env' | 'platform' | 'arch' | 'fs' | 'home' | 'appRoots' | 'augmentPath'> {
  resolveInstalled?: typeof resolveInstalledAgent;
  resolveDirect?: typeof resolveDirectExecutable;
  probe?: (launch: Launch, args: string[]) => Promise<ProbeResult>;
  bridgeArgs?: string[];
}

export type AccountQuotaSource =
  | { mode?: 'acp'; needsSession?: boolean; read(quota: QuotaStatusResponse): ConversationLimits | undefined }
  | {
    mode: 'cli';
    read(
      launch: Launch,
      options: { cwd?: string; timeoutMs: number; signal?: AbortSignal },
    ): Promise<{ ok: true; limits: ConversationLimits | undefined } | { ok: false; problem: string }>;
  };

export interface ChatHarness {
  name: string;
  loginCommand: string;
  permissionNote?: string;

  find(ctx: LookupContext, checkSignIn: boolean): Promise<Found>;

  /**
   * How the account's limits are read without a chat. `needsSession`: the agent has nothing to answer from until a
   * session exists, so an empty one is opened; no message is sent. `mode: 'cli'` runs a CLI command directly.
   */
  accountQuota?: AccountQuotaSource;

  editMode?: { from: string; to: string };
  skillPrefix: '/' | '$';
  turnLongAllowIds?: readonly string[];

  mcp?: {
    sessionMeta?(): Record<string, unknown>;
    /**
     * What starts a session with only the tools of `server`: none of the agent's own tools, and nothing from the person's settings.
     * Absent when that is not proven for the agent, and then it cannot be the dashboard helper.
     */
    onlyServerMeta?(server: string, prompt: string): Record<string, unknown>;
    processEnv?(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
    beforeReviewer?(launch: Launch, cwd: string): Promise<void>;
  };

  explainError?(error: unknown, operation: string): Failure | undefined;
  /** Reads the account's usage limits from a usage update's `_meta`. Absent when the agent does not send them there. */
  readLimits?(meta: Record<string, unknown>): ConversationLimits | undefined;
  /** Reads them from the protocol's own `quota/status` answer and updates (Codex). */
  readQuota?(quota: QuotaStatusResponse): ConversationLimits | undefined;
  /** Whether the agent reports subagent child sessions over ACP. Absent/false means not reported. */
  subagentsReported?: boolean;
  /** MCP servers a message's `_meta` reports as not working (Claude: `claudeCode.kind = "mcpServerStatus"`). */
  readMcpStatus?(meta: Record<string, unknown>): { servers: string[]; status: string } | undefined;
  /**
   * The agent also works without a message, such as when a command it left running ends (Claude). It then says that it is
   * done with a usage update that has a cost.
   */
  startsOwnTurns?: boolean;
  quotaReply?(completeReply: string): string | undefined;
}
