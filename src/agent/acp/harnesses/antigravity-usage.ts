import { runProcessProbe } from '../../../utils/process-probe.js';
import type { ConversationLimitWindow, ConversationLimits } from '../../conversation-types.js';
import type { Launch } from '../types.js';

export type CliQuotaResult =
  | { ok: true; limits: ConversationLimits | undefined }
  | { ok: false; problem: string };

const WINDOW_ORDER: Record<string, number> = {
  '5h': 0,
  weekly: 1,
};

const WINDOW_NAMES: Record<string, string> = {
  '5h': 'Five-hour',
  weekly: 'Weekly',
};

const SIGNED_OUT_RE = /auth(?:entication)?[_ -]?required|not authenticated|not logged in|not signed in|login required/i;
const API_KEY_UNSUPPORTED_RE = /api[_ ]?key|quota summary.*(?:not supported|unavailable)|not supported.*api[_ ]?key/i;
const OUTDATED_USAGE_RE = /\b(?:unknown|unrecognized|invalid|unexpected)\b[^\n]*\busage\b|\busage\b[^\n]*\b(?:not supported|not (?:a )?(?:valid|recognized))\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseResetTime(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatGroupName(rawName: unknown): string | null {
  if (typeof rawName !== 'string') return null;
  const trimmed = rawName.trim().replace(/(?:^|\s+)models$/i, '').trim();
  return trimmed || null;
}

function formatWindowPrefix(bucket: Record<string, unknown>): string {
  if (typeof bucket.window === 'string' && Object.hasOwn(WINDOW_NAMES, bucket.window)) {
    return WINDOW_NAMES[bucket.window]!;
  }
  if (typeof bucket.name === 'string') {
    const cleaned = bucket.name.trim().replace(/\s+limit(?:\s+remaining)?$/i, '').trim();
    if (cleaned) return cleaned;
  }
  return 'Usage';
}

function bucketRank(bucket: Record<string, unknown>): number {
  if (typeof bucket.window === 'string' && Object.hasOwn(WINDOW_ORDER, bucket.window)) {
    return WINDOW_ORDER[bucket.window]!;
  }
  return 2;
}

function readBucket(bucket: Record<string, unknown>, groupLabel: string | null): ConversationLimitWindow {
  const prefix = formatWindowPrefix(bucket);
  const label = groupLabel ? `${prefix} ${groupLabel} limit` : `${prefix} limit`;
  const remaining = typeof bucket.remaining_fraction === 'number' && Number.isFinite(bucket.remaining_fraction)
    ? Math.min(1, Math.max(0, bucket.remaining_fraction))
    : null;
  const reached = remaining !== null && remaining <= 0;
  const usedPercent = remaining === null
    ? null
    : reached
      ? 100
      : Math.min(99, Math.max(0, Math.round((1 - remaining) * 100)));
  return {
    label,
    usedPercent,
    resetsAt: parseResetTime(bucket.reset_time),
    status: reached ? 'reached' : 'ok',
  };
}

/**
 * Parses `agy usage --json` output into account usage windows.
 * Disabled buckets (e.g. a 5-hour bucket disabled while a weekly limit is exhausted) are omitted.
 * Overall status is `reached` only when every group with active buckets has a reached bucket,
 * matching per-model-group semantics so an exhausted third-party group does not falsely block Gemini chats.
 */
export function readAntigravityUsage(raw: unknown): ConversationLimits | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.status === 'string' && raw.status !== 'SUCCESS') return undefined;
  const command = isRecord(raw.command) ? raw.command : undefined;
  if (!command || command.name !== 'usage') return undefined;
  const data = isRecord(command.data) ? command.data : undefined;
  if (!data || !Array.isArray(data.groups)) return undefined;

  const windows: ConversationLimitWindow[] = [];
  let activeGroups = 0;
  let exhaustedGroups = 0;

  for (const rawGroup of data.groups) {
    if (!isRecord(rawGroup)) continue;
    const groupLabel = formatGroupName(rawGroup.name);
    const rawBuckets = Array.isArray(rawGroup.buckets) ? rawGroup.buckets : [];
    const activeBuckets = rawBuckets
      .filter((bucket): bucket is Record<string, unknown> => isRecord(bucket) && bucket.disabled !== true)
      .map((bucket, index) => ({ bucket, index }))
      .sort((a, b) => bucketRank(a.bucket) - bucketRank(b.bucket) || a.index - b.index);
    if (!activeBuckets.length) continue;

    activeGroups += 1;
    let groupExhausted = false;
    for (const { bucket } of activeBuckets) {
      const window = readBucket(bucket, groupLabel);
      if (window.status === 'reached') groupExhausted = true;
      windows.push(window);
    }
    if (groupExhausted) exhaustedGroups += 1;
  }

  return {
    status: activeGroups > 0 && exhaustedGroups === activeGroups ? 'reached' : 'ok',
    resetsAt: null,
    windows,
  };
}

function collectDiagnostics(parsed: unknown, stderr: string, stdout: string): string {
  const parts: string[] = [];
  if (isRecord(parsed)) {
    for (const key of ['error', 'message', 'response']) {
      if (typeof parsed[key] === 'string' && parsed[key].trim()) parts.push(parsed[key]);
    }
    const command = isRecord(parsed.command) ? parsed.command : undefined;
    const data = command && isRecord(command.data) ? command.data : undefined;
    if (data && typeof data.error === 'string' && data.error.trim()) parts.push(data.error);
  }
  if (stderr.trim()) parts.push(stderr);
  if (stdout.trim()) parts.push(stdout);
  return parts.join('\n');
}

export async function runAntigravityUsage(
  launch: Launch,
  options: {
    cwd?: string;
    timeoutMs: number;
    signal?: AbortSignal;
    loginCommand?: string;
    runProbe?: typeof runProcessProbe;
  },
): Promise<CliQuotaResult> {
  const baseArgs = launch.args.at(-1) === 'acp' ? launch.args.slice(0, -1) : launch.args;
  const loginCommand = options.loginCommand ?? 'agy';
  const result = await (options.runProbe ?? runProcessProbe)(
    launch.command,
    [...baseArgs, 'usage', '--json'],
    {
      env: launch.env,
      shell: launch.shell,
      cwd: options.cwd,
      timeoutMs: options.timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
    },
  );

  const trimmed = result.stdout.trim();
  let parsed: unknown;
  if (trimmed.startsWith('{')) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = undefined;
    }
  }

  if (!result.error && result.exitCode === 0) {
    const limits = readAntigravityUsage(parsed);
    if (limits) return { ok: true, limits };
  }

  const diagnostic = collectDiagnostics(parsed, result.stderr, result.stdout);
  if (SIGNED_OUT_RE.test(diagnostic)) {
    return {
      ok: false,
      problem: `Antigravity is not signed in. Sign in with \`${loginCommand}\`, then try again.`,
    };
  }
  if (API_KEY_UNSUPPORTED_RE.test(diagnostic)) {
    return { ok: true, limits: { status: 'ok', resetsAt: null, windows: [] } };
  }
  if (OUTDATED_USAGE_RE.test(diagnostic)) {
    return {
      ok: false,
      problem: 'Your installed Antigravity is too old to report usage. Update Antigravity, then try again.',
    };
  }
  return {
    ok: false,
    problem: "Could not read Antigravity's usage. Check again in a moment.",
  };
}
