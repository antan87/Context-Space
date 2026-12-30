/** Reads what an agent sends: words, pictures, steps and token counts. Anything unexpected is left out, never guessed. */
import type * as acp from '@agentclientprotocol/sdk/unstable';
import type { NormalizedUsage } from '../../types.js';
import type { ConversationModel } from '../conversation-types.js';

const MAX_ACTIVITY_PATHS = 50;

export type AcpActivityStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface AcpActivity {
  id: string;
  title: string;
  kind: acp.ToolKind;
  status: AcpActivityStatus;
  paths: string[];
  /** The agent's own few words for a command (Claude's `description`). */
  description?: string;
  /** Where a command runs, when the agent tells it beside the command (Codex's `cwd`). */
  folder?: string;
  /** The agent went on while this command still runs. Its status is then `in_progress`, whatever the agent said. */
  background?: true;
  /** Pictures in this update, base64. They are handed on once and not kept here. */
  pictures?: string[];
}

export function textFromContentBlock(block: unknown): string {
  if (!block || typeof block !== 'object') return '';
  const candidate = block as { type?: unknown; text?: unknown };
  return candidate.type === 'text' && typeof candidate.text === 'string' ? candidate.text : '';
}

export function textFromContentArray(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content.map(textFromContentBlock).filter(Boolean).join('\n');
}

export function pictureFromContentBlock(block: unknown): string | null {
  const candidate = block as { type?: unknown; data?: unknown } | null | undefined;
  return candidate?.type === 'image' && typeof candidate.data === 'string' && candidate.data ? candidate.data : null;
}

/** A picture the agent only read is a file that is already there; one a tool made exists nowhere else. */
export function picturesFromTool(kind: acp.ToolKind, content: unknown): string[] {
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

export function normalizeToolKind(raw: unknown): acp.ToolKind | undefined {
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

/** Steps whose output is worth reading: what a file holds is in the file. */
export const SHOWS_OUTPUT: ReadonlySet<string> = new Set<acp.ToolKind>(['execute', 'search']);

/** What a command wrote since the last update, or all of it when it `replaces` what came before. */
export interface AcpStepOutput {
  id: string;
  text: string;
  replaces: boolean;
}

/** The command output on an update. The bridges put it in `_meta` for a client that asked for it (see `clientCapabilities`). */
export function stepOutput(update: { toolCallId?: unknown; _meta?: unknown }): AcpStepOutput | undefined {
  const meta = update._meta as { terminal_output?: { data?: unknown }; terminal_output_delta?: { data?: unknown } } | null | undefined;
  if (!meta || typeof meta !== 'object' || typeof update.toolCallId !== 'string') return undefined;
  const whole = meta.terminal_output?.data;
  const text = typeof whole === 'string' ? whole : meta.terminal_output_delta?.data;
  return typeof text === 'string' && text ? { id: update.toolCallId, text, replaces: text === whole } : undefined;
}

/** How a command that ran in the background came to its end. Without a result it is only known that it is over. */
export interface AcpBackgroundEnd {
  id: string;
  status: 'completed' | 'failed' | 'stopped';
}

/** Claude calls a command completed once it is in the background, and names the task it became beside that. */
export function wentToBackground(update: { _meta?: unknown }): boolean {
  const meta = update._meta as { claudeCode?: { toolResponse?: { backgroundTaskId?: unknown } | null } | null } | null | undefined;
  const task = meta?.claudeCode?.toolResponse?.backgroundTaskId;
  return typeof task === 'string' && task !== '';
}

/** Claude's words about the background, in the place of the command's output. */
export const isBackgroundNotice = (text: string) => /^\s*Command running in background with ID: /.test(text);

/** Claude gives no exit code for a command in the background, but writes it under the output. */
export function writtenExitCode(text: string): number | undefined {
  const code = /\[exited with code (\d+)\]\s*$/.exec(text)?.[1];
  return code === undefined ? undefined : Number(code);
}

/** The bridges open a terminal for a command, and close it when the command itself ends. */
export function terminalState(update: { _meta?: unknown }): { opened: boolean; exit?: { code?: number } } {
  const meta = update._meta as { terminal_info?: unknown; terminal_exit?: { exit_code?: unknown } | null } | null | undefined;
  const code = meta?.terminal_exit?.exit_code;
  return {
    opened: Boolean(meta?.terminal_info),
    ...(meta?.terminal_exit ? { exit: typeof code === 'number' ? { code } : {} } : {}),
  };
}

/** An update that says nothing about the step itself, such as more output of a command, also one that ended turns ago. */
export function isOnlyMeta(update: object): boolean {
  return Object.entries(update).every(([key, value]) => value === undefined || ['sessionUpdate', 'toolCallId', '_meta'].includes(key));
}

export function normalizeToolStatus(raw: unknown): AcpActivityStatus | undefined {
  return typeof raw === 'string' && ACP_TOOL_STATUSES.has(raw as AcpActivityStatus)
    ? (raw as AcpActivityStatus)
    : undefined;
}

export function extractActivityPaths(locations: unknown): string[] {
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

function commandFolder(kind: acp.ToolKind, rawInput: unknown): string | undefined {
  if (kind !== 'execute' || !rawInput || typeof rawInput !== 'object') return undefined;
  const { cwd } = rawInput as Record<string, unknown>;
  return typeof cwd === 'string' && cwd ? cwd : undefined;
}

/** Adds a step, or what changed about one. `null` when the agent changed a step it never described. */
export function upsertActivity(
  activities: Map<string, AcpActivity>,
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
    const folder = commandFolder(kind, rawInput);
    const activity: AcpActivity = {
      id: rawId,
      title: typeof rawTitle === 'string' ? rawTitle : '',
      kind,
      status: normalizeToolStatus(rawStatus) ?? 'pending',
      paths: extractActivityPaths(rawLocations),
      ...(description ? { description } : {}),
      ...(folder ? { folder } : {}),
    };
    activities.set(rawId, activity);
    return activity;
  }

  const existing = activities.get(rawId);
  const hasTitle = typeof rawTitle === 'string' && rawTitle.length > 0;
  if (!existing && !hasTitle) return null;

  const kind = normalizeToolKind(rawKind) ?? existing?.kind ?? 'other';
  // The input arrives in pieces, so a later update can bring the description, or leave it out.
  const description = commandDescription(kind, rawInput) ?? existing?.description;
  const folder = commandFolder(kind, rawInput) ?? existing?.folder;
  const activity: AcpActivity = {
    id: rawId,
    title: hasTitle ? (rawTitle as string) : existing!.title,
    kind,
    status: normalizeToolStatus(rawStatus) ?? existing?.status ?? 'pending',
    paths: Array.isArray(rawLocations) ? extractActivityPaths(rawLocations) : [...(existing?.paths ?? [])],
    ...(description ? { description } : {}),
    ...(folder ? { folder } : {}),
  };
  activities.set(rawId, activity);
  return activity;
}

type SelectOption = Extract<acp.SessionConfigOption, { type: 'select' }>;

/** The model among an agent's settings. */
export function modelOption(options: readonly acp.SessionConfigOption[]): SelectOption | undefined {
  return options.find((option): option is SelectOption => option.type === 'select' && (option.category === 'model' || option.id === 'model'));
}

/** What a setting is now, and what it can be. */
export function optionChoices(option: SelectOption): ConversationModel {
  return {
    current: option.currentValue,
    options: option.options.flatMap((item) => 'options' in item ? item.options : [item])
      .map(({ value, name }) => ({ value, label: name })),
  };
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
