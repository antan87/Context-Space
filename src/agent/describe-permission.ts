import type { RequestPermissionRequest } from '@agentclientprotocol/sdk/unstable';
import type { AcpActivity } from './acp/content.js';
import type { ConversationPermission } from './conversation-types.js';

export { permissionHeading } from './conversation-types.js';

type PermissionDescription = Pick<ConversationPermission,
  'operation' | 'detailKind' | 'detail' | 'fileCount' | 'command' | 'unknown'>;

type AccessLevel = 'none' | 'read' | 'write';

const MAX_TOOL_ARG_LINES = 6;
const MAX_TOOL_ARG_CHARS = 160;
const MAX_FULL_CHARS = 4_000;
/** Says which tool it is, or what the person is asked, but not what the tool is given. */
const TOOL_LABELS: ReadonlySet<string> = new Set(['server', 'serverName', 'tool', 'toolName', 'description', 'message', 'schema']);
const NEW_TEXT_RE = /^(content|new_?(string|text|source)|(unified_?)?diff|patch)$/i;
const LINE_BREAK_RE = /(?:\r\n|[\r\n\v\f\u0085\u2028\u2029])+/g;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

function hasExtraActiveKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.entries(obj).some(([key, value]) => !allowed.includes(key) && hasActiveValue(value));
}

function nonempty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function flattenLineBreaks(value: string): string {
  return value.replace(LINE_BREAK_RE, ' ');
}

function escapeLineBreaksInJson(json: string): string {
  return json.replace(/\u0085/g, '\\u0085').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function inlineText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = flattenLineBreaks(value);
  return cleaned.trim() ? cleaned : undefined;
}

/**
 * A path as sent, if it names anything. Paths stay raw until they are shown (`describe` flattens line breaks then), so two
 * different paths that only differ by a hidden line break are still counted, and given access, as two.
 */
function rawText(value: unknown): string | undefined {
  return inlineText(value) === undefined ? undefined : value as string;
}

function pathsFrom(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap(item => rawText(item) ?? rawText(record(item).path) ?? [])
    : [];
}

function truncateValue(text: string, maxChars = MAX_TOOL_ARG_CHARS): string {
  const chars = Array.from(text);
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('')}…` : text;
}

function formatToolString(value: string): string {
  // Runs of spaces are squeezed so a value cannot pad itself onto what looks like its own line.
  const flattened = flattenLineBreaks(value).replace(/[^\S\n]{2,}/g, ' ');
  return value.trim() === '' ? escapeLineBreaksInJson(JSON.stringify(value)) : flattened;
}

function formatToolValue(value: unknown): string | undefined {
  if (typeof value === 'string') return formatToolString(value);
  const json = JSON.stringify(value);
  return json === undefined ? undefined : flattenLineBreaks(json);
}

function formatToolArguments(rawInput: unknown): string[] {
  if (rawInput == null) return [];
  if (typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    const raw = formatToolValue(rawInput);
    return raw ? [truncateValue(raw)] : [];
  }
  const lines: string[] = [];
  for (const [key, value] of Object.entries(rawInput)) {
    if (value === undefined) continue;
    const formatted = formatToolValue(value);
    if (formatted === undefined) continue;
    lines.push(`${formatToolString(key)}: ${truncateValue(formatted)}`);
  }
  if (lines.length <= MAX_TOOL_ARG_LINES) return lines;
  const shown = MAX_TOOL_ARG_LINES - 1;
  return [...lines.slice(0, shown), `… and ${lines.length - shown} more`];
}

function toSnakeCase(value: string): string {
  return value.trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toLowerCase();
}

function hasActiveValue(value: unknown): boolean {
  if (value == null || value === false || value === '') return false;
  if (Array.isArray(value)) return value.some(hasActiveValue);
  if (typeof value === 'object') return Object.values(value).some(hasActiveValue);
  return true;
}

function parseAccess(access: unknown): AccessLevel | undefined {
  if (typeof access !== 'string') return undefined;
  const normalized = toSnakeCase(flattenLineBreaks(access));
  if (normalized === 'read' || normalized === 'read_only' || normalized === 'readonly') return 'read';
  if (normalized === 'write' || normalized === 'read_write' || normalized === 'readwrite' || normalized === 'read_and_write') return 'write';
  if (normalized === 'none' || normalized === 'deny') return 'none';
  return undefined;
}

function formatAccess(level: AccessLevel, target: string): string {
  if (level === 'read') return `Read: ${target}`;
  if (level === 'write') return `Read and write: ${target}`;
  return `No access: ${target}`;
}

function optionalSubpath(value: unknown): { ok: true; subpath?: string } | { ok: false } {
  if (value == null || value === '') return { ok: true };
  if (typeof value !== 'string') return { ok: false };
  const cleaned = inlineText(value);
  return cleaned ? { ok: true, subpath: cleaned } : { ok: false };
}

function humanizeSpecialName(value: string): string | undefined {
  const normalized = toSnakeCase(flattenLineBreaks(value));
  if (normalized === 'current_working_directory') return 'current working directory';
  if (normalized === 'project_roots') return 'project folders';
  if (normalized === 'minimal') return 'basic system files';
  if (normalized === 'root') return 'all files (/)';
  if (normalized === 'slash_tmp') return '/tmp';
  if (normalized === 'tmpdir' || normalized === 'tmp_dir') return 'the temporary folder';
  return undefined;
}

function describeSpecialScope(value: unknown, outerSubpath?: string): string | undefined {
  const cleanOuter = inlineText(outerSubpath);
  if (typeof value === 'string') {
    const base = humanizeSpecialName(value);
    if (!base) return undefined;
    return cleanOuter ? `${base} (${cleanOuter})` : base;
  }
  if (isPlainObject(value)) {
    const tagged = inlineText(value.type) ?? inlineText(value.kind);
    if (tagged) {
      if (hasExtraActiveKeys(value, ['type', 'kind', 'subpath'])) return undefined;
      const base = humanizeSpecialName(tagged);
      if (!base) return undefined;
      const parsedSubpath = optionalSubpath(value.subpath);
      if (!parsedSubpath.ok) return undefined;
      const subpath = parsedSubpath.subpath ?? cleanOuter;
      return subpath ? `${base} (${subpath})` : base;
    }
    const entries = Object.entries(value);
    if (entries.length === 1) {
      const [key, nested] = entries[0];
      const base = humanizeSpecialName(key);
      if (!base) return undefined;
      let nestedSubpath: string | undefined;
      if (nested != null) {
        if (typeof nested === 'string') {
          const parsed = optionalSubpath(nested);
          if (!parsed.ok) return undefined;
          nestedSubpath = parsed.subpath;
        } else if (isPlainObject(nested)) {
          if (hasExtraActiveKeys(nested, ['subpath'])) return undefined;
          const parsed = optionalSubpath(nested.subpath);
          if (!parsed.ok) return undefined;
          nestedSubpath = parsed.subpath;
        } else {
          return undefined;
        }
      }
      const subpath = nestedSubpath ?? cleanOuter;
      return subpath ? `${base} (${subpath})` : base;
    }
  }
  return undefined;
}

function networkHost(input: Record<string, unknown>, title: string | undefined): string | undefined {
  const host = inlineText(record(input.networkApprovalContext).host) ?? inlineText(input.host)
    ?? inlineText(title?.match(/\bnetwork access to (\S+)\s*$/i)?.[1]);
  if (host) return host;
  const url = inlineText(input.url);
  if (!url) return;
  try {
    return inlineText(new URL(url).host);
  } catch {
    return undefined;
  }
}

export function describePermission(
  request: Pick<RequestPermissionRequest, 'toolCall' | '_meta'>,
  earlierTool?: Pick<AcpActivity, 'title' | 'kind' | 'paths'>,
  turnAccess = false,
): PermissionDescription {
  const call = request.toolCall;
  const input = record(call.rawInput);
  const name = inlineText(call.name);
  const title = inlineText(call.title) ?? inlineText(earlierTool?.title);
  const kind = call.kind ?? earlierTool?.kind;
  const command = nonempty(input.command);
  const query = inlineText(input.query);
  const paths = [...new Set([
    ...pathsFrom(call.locations), ...pathsFrom(input.locations), ...pathsFrom(input.paths), ...pathsFrom(input.changes),
    ...pathsFrom([input.file_path, input.path]), ...pathsFrom(earlierTool?.paths),
  ])];

  const fallback = title ?? 'ACP action';
  const server = inlineText(input.server) ?? inlineText(input.serverName);
  const tool = inlineText(input.tool) ?? inlineText(input.toolName);
  const mcpApproval = request._meta?.is_mcp_tool_approval === true;
  const mcpTitle = server && tool ? `${server}: ${tool}`
    : mcpApproval ? [inlineText(call.title), inlineText(earlierTool?.title)].find(candidate => /^\S+: \S/.test(candidate ?? '')) : undefined;

  const profileSource = input.permissions ?? input.additionalPermissions;
  const profile = record(profileSource);
  const fileSystem = record(profile.fileSystem);
  const networkProfile = record(profile.network);
  const network = networkProfile.enabled;
  let hasUnrecognizedProfile = profileSource != null && !isPlainObject(profileSource);
  if (profile.fileSystem != null && !isPlainObject(profile.fileSystem)) {
    hasUnrecognizedProfile = true;
  }
  if (profile.network != null && !isPlainObject(profile.network)) {
    hasUnrecognizedProfile = true;
  }
  for (const [key, value] of Object.entries(profile)) {
    if (key !== 'fileSystem' && key !== 'network' && hasActiveValue(value)) hasUnrecognizedProfile = true;
  }
  for (const [key, value] of Object.entries(fileSystem)) {
    if (key === 'read' || key === 'write' || key === 'entries') continue;
    if (key === 'globScanMaxDepth' || key === 'glob_scan_max_depth') {
      if (value != null && !(typeof value === 'number' && Number.isSafeInteger(value) && value >= 1)) {
        hasUnrecognizedProfile = true;
      }
      continue;
    }
    if (hasActiveValue(value)) hasUnrecognizedProfile = true;
  }
  for (const [key, value] of Object.entries(networkProfile)) {
    if (key !== 'enabled' && hasActiveValue(value)) hasUnrecognizedProfile = true;
  }
  if (network != null && typeof network !== 'boolean') {
    hasUnrecognizedProfile = true;
  }
  for (const list of [fileSystem.read, fileSystem.write, fileSystem.entries]) {
    if (list != null && !Array.isArray(list)) hasUnrecognizedProfile = true;
  }
  const pathAccess = new Map<string, 'read' | 'write'>();
  const deniedPaths = new Set<string>();
  const recordPath = (path: string, level: AccessLevel) => {
    if (level === 'none') {
      deniedPaths.add(path);
      return;
    }
    const prev = pathAccess.get(path);
    if (!prev || (prev === 'read' && level === 'write')) pathAccess.set(path, level);
  };
  const readFileSystemPaths = (list: unknown, level: 'read' | 'write') => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item === 'string') {
        const entryPath = rawText(item);
        if (entryPath) recordPath(entryPath, level);
        else if (hasActiveValue(item)) hasUnrecognizedProfile = true;
        continue;
      }
      if (isPlainObject(item)) {
        if (hasExtraActiveKeys(item, ['path'])) {
          hasUnrecognizedProfile = true;
          continue;
        }
        const entryPath = rawText(item.path);
        if (entryPath) recordPath(entryPath, level);
        else if (hasActiveValue(item)) hasUnrecognizedProfile = true;
        continue;
      }
      if (hasActiveValue(item)) hasUnrecognizedProfile = true;
    }
  };
  readFileSystemPaths(fileSystem.read, 'read');
  readFileSystemPaths(fileSystem.write, 'write');
  const extraProfileLines: string[] = [];
  if (Array.isArray(fileSystem.entries)) {
    for (const entry of fileSystem.entries) {
      if (!hasActiveValue(entry)) continue;
      if (!isPlainObject(entry) || hasExtraActiveKeys(entry, ['access', 'path'])) {
        hasUnrecognizedProfile = true;
        continue;
      }
      const { access, path } = entry;
      const level = parseAccess(access);
      if (!level) {
        hasUnrecognizedProfile = true;
        continue;
      }
      if (typeof path === 'string') {
        const entryPath = rawText(path);
        if (entryPath) recordPath(entryPath, level);
        else hasUnrecognizedProfile = true;
        continue;
      }
      if (!isPlainObject(path)) {
        hasUnrecognizedProfile = true;
        continue;
      }
      if (path.type === 'path') {
        const entryPath = !hasExtraActiveKeys(path, ['type', 'path']) ? rawText(path.path) : undefined;
        if (entryPath) recordPath(entryPath, level);
        else hasUnrecognizedProfile = true;
      } else if (path.type === 'glob_pattern') {
        const pattern = !hasExtraActiveKeys(path, ['type', 'pattern']) ? rawText(path.pattern) : undefined;
        if (pattern) extraProfileLines.push(formatAccess(level, `files matching ${pattern}`));
        else hasUnrecognizedProfile = true;
      } else if (path.type === 'special' && path.value != null) {
        const parsedSubpath = optionalSubpath(path.subpath);
        const scopeLabel = !hasExtraActiveKeys(path, ['type', 'value', 'subpath']) && parsedSubpath.ok
          ? describeSpecialScope(path.value, parsedSubpath.subpath)
          : undefined;
        if (scopeLabel) extraProfileLines.push(formatAccess(level, scopeLabel));
        else hasUnrecognizedProfile = true;
      } else {
        hasUnrecognizedProfile = true;
      }
    }
  }
  const profileDetails = [...new Set([
    ...[...pathAccess].map(([path, level]) => formatAccess(level, path)),
    ...[...deniedPaths].map(path => formatAccess('none', path)),
    ...extraProfileLines,
    ...(network === true ? ['Internet access'] : []),
  ])];
  const hasUnlabeledAccessPath = paths.some(path => !pathAccess.has(path) && !deniedPaths.has(path));
  const safeAccessDetails = hasUnrecognizedProfile || hasUnlabeledAccessPath ? [] : profileDetails;
  const host = networkHost(input, title);

  function describe(
    operation: PermissionDescription['operation'],
    details: string[],
    detailKind: PermissionDescription['detailKind'] = 'text',
    extraCommand?: string,
  ): PermissionDescription {
    const safeDetails = detailKind === 'command' ? details : details.map(flattenLineBreaks);
    return {
      operation, detail: safeDetails.join('\n') || fallback, detailKind, unknown: safeDetails.length === 0,
      ...(extraCommand ? { command: extraCommand } : {}),
    };
  }

  // Claude sends the tool's arguments directly, so identity comes from the call.
  const claudeMcpName = name?.match(/^mcp__([\w-]+?)__(.+)$/);
  const claudeMcpTitle = claudeMcpName ? `${claudeMcpName[1]}: ${claudeMcpName[2]}`
    : kind === 'other' && /^[\w-]+: [\w.-]+$/.test(title ?? '') ? title : undefined;
  if (!mcpApproval && claudeMcpTitle) {
    if (paths.length) return describe('tool', [claudeMcpTitle, ...paths], 'text', command);
    const urlHost = networkHost(input, undefined);
    if (urlHost) return describe('tool', [claudeMcpTitle, urlHost], 'text', command);
    if (command) return describe('tool', [claudeMcpTitle], 'text', command);
    if (query) return describe('tool', [claudeMcpTitle, query]);
    return describe('tool', [claudeMcpTitle, ...formatToolArguments(call.rawInput)]);
  }

  if (mcpApproval || mcpTitle) {
    return describe('tool', mcpTitle ? [mcpTitle, ...paths] : []);
  }
  if (query && (name === 'WebSearch' || (kind === 'fetch' && title?.startsWith('Search "')))) {
    return describe('tool', ['WebSearch', query]);
  }
  const url = inlineText(input.url);
  if (url && (name === 'WebFetch' || (kind === 'fetch' && title?.startsWith('Fetch ')))) {
    return describe('tool', ['WebFetch', url]);
  }
  const skill = inlineText(input.skill);
  if (skill && (name === 'Skill' || (kind === 'other' && title?.startsWith('Load skill: ')))) {
    return describe('tool', ['Skill', skill]);
  }
  const task = inlineText(input.description) ?? inlineText(input.prompt);
  if (task && (name === 'Agent' || name === 'Task')) {
    return describe('tool', [name, task]);
  }
  if (turnAccess || input.permissions != null) {
    return describe('access', safeAccessDetails);
  }
  if (host) {
    if (input.additionalPermissions != null && hasUnrecognizedProfile) {
      return describe('network', [], 'text', command);
    }
    return describe('network', [host, ...(input.additionalPermissions != null ? profileDetails : [])], 'text', command);
  }
  if (command && input.additionalPermissions != null) {
    if (hasUnrecognizedProfile) return describe('command', [], 'text', command);
    if (profileDetails.length) return describe('command', profileDetails, 'text', command);
  }
  if (command) return describe('command', [command], 'command');
  if (kind === 'execute') return describe('command', []);
  if (kind === 'edit') return { ...describe('edit', paths), ...(paths.length ? { fileCount: paths.length } : {}) };
  if (input.additionalPermissions != null) {
    return describe('access', safeAccessDetails);
  }
  return describe('other', paths);
}

/** Whether another kind of value would look the same: the text `false`, and false itself. */
function looksLikeValue(text: string): boolean {
  try {
    return JSON.stringify(JSON.parse(text)) === text;
  } catch {
    return false;
  }
}

/** One field in full. Its further lines are indented, so none of them can pass for a field of its own. */
function fullLine(key: string, value: unknown): string {
  const text = typeof value === 'string' && !looksLikeValue(value) ? value : JSON.stringify(value) ?? String(value);
  return `${/^[\w.-]+$/.test(key) ? key : JSON.stringify(key)}: ${text.replace(/\n/g, '\n    ')}`;
}

/** The files whose new text is in the input itself, or in its list of edits. One without a name belongs to `target`. */
function filesWithNewText(input: Record<string, unknown>, target: string | undefined): string[] {
  const steps = [input.edits, input.changes].flatMap((list) => (Array.isArray(list) ? list.filter(isPlainObject) : []));
  return [input, ...steps].flatMap((step) => {
    const file = rawText(step.file_path) ?? rawText(step.path) ?? target;
    return file && Object.entries(step).some(([key, text]) => NEW_TEXT_RE.test(key) && typeof text === 'string') ? [file] : [];
  });
}

/**
 * Everything a request holds, except the command that is shown beside it. See `ConversationPermission.full`. It says things
 * twice rather than work out what was said already: whatever is left out here, someone allows without knowing.
 */
export function fullPermission(
  request: Pick<RequestPermissionRequest, 'toolCall' | '_meta'>,
  { operation, detailKind, detail, command, unknown }: PermissionDescription,
): string | null | undefined {
  const { name, title, kind, rawInput, content, locations } = request.toolCall;
  if (unknown) return undefined;
  const fields: (readonly [string, unknown])[] = isPlainObject(rawInput)
    ? Object.entries(rawInput).filter(([, value]) => value !== undefined) : rawInput == null ? [] : [['input', rawInput]];
  if (operation === 'tool') {
    if (rawInput == null) return undefined;
    const isApproval = request._meta?.is_mcp_tool_approval === true;
    if (!name?.startsWith('mcp__') && (isApproval || fields.length > 0) && fields.every(([key]) => TOOL_LABELS.has(key))) return undefined;
  }
  const shownCommand = detailKind === 'command' ? detail : command;
  const described = detailKind === 'command' ? [] : detail.split('\n');
  const files = operation === 'edit' || operation === 'other' ? described : [];
  // Of a tool only its name: what it is given follows whole.
  const lines = operation === 'tool' ? described.slice(0, 1) : [...described];
  const isNamed = operation === 'tool' ? name === lines[0] || name === `mcp__${lines[0].replace(': ', '__')}` : name === 'Bash' && shownCommand !== undefined;
  if (name && !isNamed) lines.push(fullLine('tool', name));
  if (operation === 'edit' || operation === 'other') {
    if (kind && kind !== 'edit') lines.push(fullLine('kind', kind));
    if (title) lines.push(fullLine('title', title));
  }
  for (const [key, value] of fields) {
    if (key === 'command' && value === shownCommand) continue;
    // With several files the name of the field tells which is which.
    if ((key === 'file_path' || key === 'path') && files.length === 1 && files[0] === value) continue;
    lines.push(fullLine(key, value));
  }
  for (const { path, line } of locations ?? []) {
    if (line != null) lines.push(fullLine('location', `${path}, line ${line}`));
    else if (!files.includes(path)) lines.push(fullLine('location', path));
  }
  const input = record(rawInput);
  const told = new Set(filesWithNewText(input, files.length === 1 ? files[0] : undefined));
  for (const part of content ?? []) {
    if (part.type === 'diff') {
      const { path, oldText, newText, _meta } = part;
      if (typeof newText === 'string') told.add(path);
      const isInput = path === input.file_path && typeof newText === 'string' && newText === (input.new_string ?? input.content);
      if (!isInput) lines.push(fullLine('file', path));
      if (oldText && !(isInput && oldText === input.old_string)) lines.push(fullLine('old', oldText));
      if (!isInput) lines.push(fullLine('new', newText));
      if (_meta) lines.push(fullLine('about', _meta));
    } else if (part.type === 'content' && part.content.type === 'text') {
      const { text } = part.content;
      // Every field is on screen already, so its exact text again tells nothing more.
      if (!fields.some(([, value]) => value === text)) lines.push(fullLine('note', text));
    } else if (part.type !== 'terminal') {
      // A terminal is only where output will appear.
      lines.push(fullLine('content', part));
    }
  }
  const untold = operation === 'edit' ? files.filter((file) => !told.has(file)) : [];
  if (untold.length) lines.push(`The request does not say what changes in ${untold.join(', ')}`);
  const full = lines.join('\n');
  return full.length > MAX_FULL_CHARS ? null : full;
}
