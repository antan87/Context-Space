/**
 * @module harnesses/session
 * Session identity for chat agents that support resumable conversations.
 */

export type AgentExecutionProfile = 'review' | 'workspace-write' | 'dashboards';

/** A chat session to create or resume. `resume` means the session already has turns on disk. */
export interface AgentSession {
  id: string;
  resume: boolean;
  /** The person asked for this past session: if it cannot be loaded, fail visibly instead of starting a new one. */
  required?: boolean;
  model?: string;
  effort?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9_\-.]{1,128}$/;

/**
 * Strict UUID check. Session ids come from the client and end up in the argv of a
 * shell:true spawn, so only the inert UUID charset may pass.
 */
export function isValidSessionUuid(id: unknown): id is string {
  return typeof id === 'string' && UUID_RE.test(id);
}

/**
 * Validates a session ID as either a canonical UUID or a safe alphanumeric ID (e.g. Copilot/ACP).
 * Strictly forbids shell metacharacters, control characters, spaces, and path traversals.
 */
export function isValidSessionId(id: unknown): id is string {
  return typeof id === 'string' && (UUID_RE.test(id) || SAFE_SESSION_ID_RE.test(id));
}

/**
 * Builds the claude CLI args for one print-mode turn. The prompt itself is
 * always piped via stdin, never argv.
 *
 * Without a session the legacy behavior applies: `-c` continues the most
 * recent conversation in the cwd. With a session, a fresh id is created via
 * --session-id on the first turn and every later turn resumes that id;
 * resumed sessions use --resume from the start.
 */
export function buildClaudeTurnArgs(
  isFirstTurn: boolean,
  session?: AgentSession,
  executionProfile: AgentExecutionProfile = 'review',
): string[] {
  const outputArgs = [
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
  ];
  const permissionArgs = [
    '--permission-mode',
    executionProfile === 'workspace-write' ? 'acceptEdits' : 'plan',
  ];
  const modelArgs = session?.model ? ['--model', session.model] : [];
  if (!session) {
    return isFirstTurn
      ? ['-p', ...outputArgs, ...permissionArgs]
      : ['-c', '-p', ...outputArgs, ...permissionArgs];
  }
  if (!session.resume && isFirstTurn) {
    return ['-p', ...outputArgs, ...permissionArgs, ...modelArgs, '--session-id', session.id];
  }
  return ['-p', ...outputArgs, ...permissionArgs, ...modelArgs, '--resume', session.id];
}
