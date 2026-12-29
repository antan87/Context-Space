/**
 * @module core/board/screen-events
 * What the AI tells the screen, and the live feed that carries it there. A tool
 * (running in a separate MCP process) appends one line to a dedicated ledger,
 * and the app tails that ledger together with the chat ledger's questions and
 * pushes new lines to the screen. The ledger is its own file so a chatty agent
 * cannot crowd real handoff messages out of the chat ledger's small windows.
 *
 * Board events ("the board changed, read it again") have a ledger of their own,
 * for the same reason one level down: the board is the chattiest source there is
 * (every drag may save), and a long run of its events must not push what the AI
 * said out of the screen ledger's read window or the replay.
 *
 * Nothing here is trusted: every line is rebuilt field by field when read, so a
 * hand-edited or corrupt ledger can neither crash the screen nor point it at a
 * path outside the workspace.
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { readSwitch } from '../workspace-db-switch.js';

import {
  INPUT_REQUEST_HARNESS_LIMIT,
  cleanInputRequestText,
  ledgerEntryTime,
  parseInputAckEntry,
  parseInputRequestEntry,
} from '../questions/attention.js';
import { LEGACY_MANIFEST_FILE, PRIMARY_MANIFEST_FILE, resolveWorkspaceChatLedger } from '../../utils/constants.js';
import { subscribePullRequestsSettled } from '../commits/merge-detection.js';
import { PLAN_FILE, PLAN_NOW_FILE } from '../../shared/plan-file.js';
import { readLedgerTail } from '../questions/ledger-tail.js';
import { getWorkspaceRepoPaths } from '../../utils/multi-git.js';
import { resolveFeatureRepoPath } from '../../utils/feature.js';
import { createCommitWatcher } from '../workspace/repo-watch.js';
import { workspaceFileScope, workspaceFilesSignature } from '../documents/workspace-files.js';
import { resolveWorkspaceId, serverEventBus } from '../app/event-bus.js';
import { createWorkspaceFsWatcher } from './workspace-fs-watch.js';
import {
  cleanLineNumber as lineNumber,
  cleanRelativePath as relativePath,
  cleanRepoName as repoName,
  cleanScreenText as text,
} from './screen-clean.js';
import type { LiveEvent, MilestoneEventState, PullRequestTab, ScreenEvent } from '../../shared/screen.js';
export type {
  AnnotationTag, LiveEvent, MilestoneEventState, MilestoneProposalKind, PullRequestTab, ScreenEvent, ScreenReaderView,
} from '../../shared/screen.js';

export const SCREEN_EVENT_KIND = 'screen_event';
export const SCREEN_EVENTS_FILE = 'screen-events.jsonl';
/** Where board events are kept, in the same folder as {@link SCREEN_EVENTS_FILE}. */
export const BOARD_EVENTS_FILE = 'board-events.jsonl';
/** Events older than this are no longer replayed to a screen that connects. */
export const SCREEN_EVENT_MAX_AGE_MS = 24 * 60 * 60_000;
/** The same event from the same agent inside this window is shown once. */
export const SCREEN_EVENT_REPEAT_WINDOW_MS = 60_000;
/** Most events replayed to a screen that connects. */
export const SCREEN_EVENT_REPLAY_LIMIT = 50;
/** The ledger is rotated when it grows past this, so it cannot grow for ever. */
export const SCREEN_EVENTS_MAX_BYTES = 2 * 1024 * 1024;
/** The same for the board ledger, which is only ever read at its end and is written to far more often. */
export const BOARD_EVENTS_MAX_BYTES = 512 * 1024;
/** How much of a ledger's end each read looks at. */
const TAIL_BYTES = 256 * 1024;
/** Fallback poll interval when OS `fs.watch` is unavailable. */
export const SCREEN_FEED_POLL_MS = 1000;
/** Safety sweep interval while OS `fs.watch` and the server EventBus drive wakeups. */
export const SCREEN_FEED_FALLBACK_POLL_MS = 15_000;
/** How often the live feed looks for new or changed documents: a walk of the workspace's folders, so less often than the ledgers. */
export const SCREEN_FILES_POLL_MS = 3000;

import {
  SCREEN_COMMENT_LIMIT, SCREEN_NOTE_LIMIT, SCREEN_REASON_LIMIT, SCREEN_TEXT_LIMIT, SCREEN_TITLE_LIMIT,
} from './screen-limits.js';
export {
  SCREEN_COMMENT_LIMIT, SCREEN_NOTE_LIMIT, SCREEN_REASON_LIMIT, SCREEN_TEXT_LIMIT, SCREEN_TITLE_LIMIT,
};

const PULL_REQUEST_TABS: readonly string[] = ['code', 'comments', 'checks'];
const MILESTONE_EVENT_STATES: readonly string[] = ['in_progress', 'blocked', 'done', 'reopened'];

export type ScreenEventName = ScreenEvent['event'];
export type ScreenEventInput = { [E in ScreenEvent as E['event']]: { event: E['event']; payload: E['payload'] } }[ScreenEventName];

// ─── Cleaning ───────────────────────────────────────────────────────────────

const STEP_ID = /^[a-zA-Z0-9_-]{1,100}$/;
const isCount = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;

/** Rebuilds a payload from untrusted input, or returns null when it does not make a usable event. */
function cleanPayload(event: ScreenEventName, raw: unknown): ScreenEvent['payload'] | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const optional = <K extends string, V>(key: K, value: V | undefined) => (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };

  switch (event) {
    case 'show': {
      const view = p.view === 'document' || p.view === 'file' || p.view === 'diff' || p.view === 'pull-request' ? p.view : null;
      if (!view) return null;
      const target = relativePath(p.path);
      if (view === 'pull-request') {
        const line = target ? lineNumber(p.line) : undefined;
        const endLine = target ? lineNumber(p.endLine) : undefined;
        const tab = typeof p.tab === 'string' && PULL_REQUEST_TABS.includes(p.tab) ? p.tab as PullRequestTab : undefined;
        return {
          view,
          ...optional('repo', repoName(p.repo)),
          ...optional('number', lineNumber(p.number)),
          ...optional('tab', tab),
          ...optional('path', target),
          ...optional('line', line),
          ...optional('endLine', line !== undefined && endLine !== undefined && endLine >= line ? endLine : undefined),
          ...optional('comment', text(p.comment, SCREEN_COMMENT_LIMIT)),
          ...optional('note', text(p.note, SCREEN_NOTE_LIMIT)),
        };
      }
      // A diff may name no file, meaning every change in the repository. Anything else needs a path.
      if (!target && view !== 'diff') return null;
      const line = lineNumber(p.line);
      const endLine = lineNumber(p.endLine);
      return {
        view,
        ...optional('path', target),
        ...optional('repo', repoName(p.repo)),
        ...optional('line', line),
        ...optional('endLine', line !== undefined && endLine !== undefined && endLine >= line ? endLine : undefined),
        ...optional('note', text(p.note, SCREEN_NOTE_LIMIT)),
      };
    }
    case 'annotate': {
      const target = relativePath(p.path);
      const line = lineNumber(p.line);
      const body = text(p.text, SCREEN_TEXT_LIMIT);
      const tag = p.tag === 'risk' || p.tag === 'todo' ? p.tag : 'question';
      if (!target || line === undefined || !body) return null;
      return { path: target, line, ...optional('endLine', lineNumber(p.endLine) !== undefined && Number(p.endLine) >= line ? lineNumber(p.endLine) : undefined), text: body, tag, ...optional('repo', repoName(p.repo)) };
    }
    case 'next': {
      const title = text(p.title, SCREEN_TITLE_LIMIT);
      const reason = text(p.reason, SCREEN_REASON_LIMIT);
      if (!title || !reason) return null;
      const target = relativePath(p.path);
      return { title, reason, ...optional('path', target), ...(target ? optional('repo', repoName(p.repo)) : {}), ...(target ? optional('line', lineNumber(p.line)) : {}) };
    }
    case 'milestone': {
      const state = typeof p.state === 'string' && MILESTONE_EVENT_STATES.includes(p.state) ? p.state as MilestoneEventState : null;
      if (typeof p.stepId !== 'string' || !STEP_ID.test(p.stepId) || !state) return null;
      return { stepId: p.stepId, state, ...optional('note', text(p.note, SCREEN_TEXT_LIMIT)) };
    }
    case 'milestone_proposal': {
      const proposal = p.proposal === 'reopen' || p.proposal === 'complete' ? p.proposal : null;
      const reason = text(p.reason, SCREEN_TEXT_LIMIT);
      if (typeof p.stepId !== 'string' || !STEP_ID.test(p.stepId) || !proposal || !reason) return null;
      return { stepId: p.stepId, proposal, reason };
    }
    case 'board': {
      // The revision is part of the payload on purpose: it makes every change a different event, so the repeat check
      // below never swallows the second of two quick changes.
      const { revision, changes } = p;
      if (!isCount(revision, 1_000_000_000) || !isCount(changes, 1000)) return null;
      return { revision, changes };
    }
    default:
      return null;
  }
}

function isScreenEventName(event: unknown): event is ScreenEventName {
  return typeof event === 'string' && ['show', 'annotate', 'next', 'milestone', 'milestone_proposal', 'board'].includes(event);
}

/** The screen event a ledger line holds, or null when it is not one or is not usable. */
export function parseScreenEntry(entry: unknown, now: number): ScreenEvent | null {
  if (!entry || typeof entry !== 'object') return null;
  const raw = entry as Record<string, unknown>;
  if (raw.kind !== SCREEN_EVENT_KIND) return null;
  const time = ledgerEntryTime(entry, now);
  if (time === null || typeof raw.id !== 'string' || !raw.id || !isScreenEventName(raw.event)) return null;
  const payload = cleanPayload(raw.event, raw.payload);
  if (!payload) return null;
  return {
    id: raw.id,
    timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : '',
    harness: cleanInputRequestText(raw.harness).slice(0, INPUT_REQUEST_HARNESS_LIMIT) || 'agent',
    event: raw.event,
    payload,
  } as ScreenEvent;
}

// ─── The ledger ─────────────────────────────────────────────────────────────

type Ledger = 'screen' | 'board';
/** Which ledger an event is kept in. */
const ledgerOf = (event: ScreenEventName): Ledger => (event === 'board' ? 'board' : 'screen');

async function ledgerPath(workspaceRoot: string, ledger: Ledger = 'screen'): Promise<{ file: string; dir: string }> {
  const chat = await resolveWorkspaceChatLedger(workspaceRoot);
  return { file: path.join(chat.chatDir, ledger === 'board' ? BOARD_EVENTS_FILE : SCREEN_EVENTS_FILE), dir: chat.chatDir };
}

/** The events a ledger holds. A line of the other kind in it is not counted, so one ledger cannot crowd the other. */
function parseLines(lines: readonly string[], now: number, ledger: Ledger): ScreenEvent[] {
  const events: ScreenEvent[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const event = parseScreenEntry(JSON.parse(trimmed), now);
      if (event && ledgerOf(event.event) === ledger) events.push(event);
    } catch {
      // A corrupt line is skipped.
    }
  }
  return events;
}

async function listFrom(
  workspaceRoot: string,
  ledger: Ledger,
  options: { sinceMs?: number; now?: number; limit?: number },
): Promise<ScreenEvent[]> {
  const now = options.now ?? Date.now();
  const since = Math.max(options.sinceMs ?? 0, now - SCREEN_EVENT_MAX_AGE_MS);
  const { file } = await ledgerPath(workspaceRoot, ledger);
  const tail = await readLedgerTail(file, since, TAIL_BYTES);
  return parseLines(tail.lines, now, ledger)
    .filter((event) => Date.parse(event.timestamp) >= since)
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    .slice(-(options.limit ?? SCREEN_EVENT_REPLAY_LIMIT));
}

/**
 * What the AI told the screen, from the last {@link SCREEN_EVENT_MAX_AGE_MS}, oldest first, at most `limit`. Reads only
 * the end of the ledger. Board events are not in it (see {@link listBoardEvents}).
 */
export async function listScreenEvents(
  workspaceRoot: string,
  options: { sinceMs?: number; now?: number; limit?: number } = {},
): Promise<ScreenEvent[]> {
  return listFrom(workspaceRoot, 'screen', options);
}

/** The board events from the last {@link SCREEN_EVENT_MAX_AGE_MS}, oldest first, at most `limit`. Reads only the end. */
export async function listBoardEvents(
  workspaceRoot: string,
  options: { sinceMs?: number; now?: number; limit?: number } = {},
): Promise<ScreenEvent[]> {
  return listFrom(workspaceRoot, 'board', options);
}

function sameEvent(a: ScreenEventInput, b: ScreenEvent): boolean {
  return a.event === b.event && JSON.stringify(a.payload) === JSON.stringify(b.payload);
}

let appendQueue: Promise<unknown> = Promise.resolve();

/**
 * Appends a line unless the file has already grown past `limit`, and says whether it did. The size is read from the
 * open file itself, so it cannot be another file than the one written to.
 */
async function appendWithin(file: string, line: string, limit: number): Promise<boolean> {
  const handle = await fs.open(file, 'a');
  try {
    if ((await handle.stat()).size > limit) return false;
    await handle.appendFile(line, 'utf8');
    return true;
  } finally {
    await handle.close();
  }
}

/** Who wrote a line of the ledger: the AI (the default), or the person at the app. */
export type ScreenEventAuthor = 'agent' | 'human';

/**
 * Records one event. An identical event from the same agent inside
 * {@link SCREEN_EVENT_REPEAT_WINDOW_MS} is not recorded again, because an agent
 * that calls a tool twice should not make the screen jump twice.
 * @throws When the payload does not make a usable event.
 */
export async function appendScreenEvent(
  workspaceRoot: string,
  input: ScreenEventInput & { harness?: string; author?: ScreenEventAuthor },
  now: number = Date.now(),
): Promise<{ status: 'shown' | 'already_shown'; event: ScreenEvent }> {
  const payload = cleanPayload(input.event, input.payload);
  if (!payload) throw new Error(`That is not a usable ${input.event} event.`);
  const harness = cleanInputRequestText(input.harness).slice(0, INPUT_REQUEST_HARNESS_LIMIT) || 'agent';
  const clean = { event: input.event, payload } as ScreenEventInput;

  const ledger = ledgerOf(input.event);
  const run = async () => {
    const { file, dir } = await ledgerPath(workspaceRoot, ledger);
    const recent = await listFrom(workspaceRoot, ledger, { sinceMs: now - SCREEN_EVENT_REPEAT_WINDOW_MS, now, limit: 100 });
    const repeat = recent.find((event) => event.harness === harness && sameEvent(clean, event));
    if (repeat) return { status: 'already_shown' as const, event: repeat };

    await fs.mkdir(dir, { recursive: true });
    const event = { id: randomUUID(), timestamp: new Date(now).toISOString(), harness, ...clean } as ScreenEvent;
    const line = JSON.stringify({ ...event, author: input.author === 'human' ? 'human' : 'agent', kind: SCREEN_EVENT_KIND }) + '\n';
    if (!(await appendWithin(file, line, ledger === 'board' ? BOARD_EVENTS_MAX_BYTES : SCREEN_EVENTS_MAX_BYTES))) {
      // Keep one earlier file. The feed reads only the current file, so lines written after the
      // feed's last read and before this rotation are never delivered, and a screen that connects later does not replay them.
      await fs.rm(`${file}.1`, { force: true });
      await fs.rename(file, `${file}.1`).catch(() => {});
      await fs.appendFile(file, line, 'utf8');
    }
    serverEventBus.notifyWorkspace(workspaceRoot, input.event === 'board' ? 'board' : 'screen');
    return { status: 'shown' as const, event };
  };
  const result = appendQueue.then(run, run);
  appendQueue = result.catch(() => {});
  return result;
}

// ─── The live feed ──────────────────────────────────────────────────────────

/** The manifest changes when repositories are added or isolated, so what the feed watches is worked out again then. */
async function manifestSignature(workspaceRoot: string): Promise<string> {
  return signature([path.join(workspaceRoot, PRIMARY_MANIFEST_FILE), path.join(workspaceRoot, LEGACY_MANIFEST_FILE)]);
}

async function signature(files: readonly string[]): Promise<string> {
  const parts = await Promise.all(files.map((file) => fs.stat(file).then((s) => `${s.size}:${s.mtimeMs}`, () => 'none')));
  return parts.join('|');
}

/** Every file the feed reads. The chat ledger may not exist yet (the first question creates it), so its path is always included. */
async function liveFiles(workspaceRoot: string): Promise<{ screen: string; board: string; chat: string[] }> {
  const ledger = await resolveWorkspaceChatLedger(workspaceRoot);
  const { file } = await ledgerPath(workspaceRoot, 'screen');
  const board = await ledgerPath(workspaceRoot, 'board');
  return { screen: file, board: board.file, chat: [...new Set([ledger.chatPath, ...ledger.readPaths])] };
}

async function collect(
  workspaceRoot: string,
  sinceMs: number,
  now: number,
): Promise<Array<{ key: string; time: number; event: LiveEvent }>> {
  const { screen: file, board: boardFile, chat } = await liveFiles(workspaceRoot);
  const found: Array<{ key: string; time: number; event: LiveEvent }> = [];

  // Two ledgers, read one after the other, so a busy board never takes room in what the AI said.
  for (const [ledger, ledgerFile, prefix] of [['screen', file, 's'], ['board', boardFile, 'b']] as const) {
    const tail = await readLedgerTail(ledgerFile, sinceMs, TAIL_BYTES);
    for (const event of parseLines(tail.lines, now, ledger)) {
      const time = Date.parse(event.timestamp);
      if (time >= sinceMs) found.push({ key: `${prefix}:${event.id}`, time, event: { type: 'screen', event } });
    }
  }

  for (const chatFile of chat) {
    const tail = await readLedgerTail(chatFile, sinceMs, TAIL_BYTES);
    for (const line of tail.lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let entry: unknown;
      try { entry = JSON.parse(trimmed); } catch { continue; }
      const request = parseInputRequestEntry(entry, sinceMs, now);
      if (request) {
        const { time, ...rest } = request;
        found.push({ key: `q:${request.id}`, time, event: { type: 'question', request: rest } });
        continue;
      }
      const ack = parseInputAckEntry(entry, now);
      if (ack !== null && ack >= sinceMs) {
        found.push({ key: `a:${(entry as { id?: string }).id ?? ack}`, time: ack, event: { type: 'answered', timestamp: new Date(ack).toISOString() } });
      }
    }
  }
  return found.sort((a, b) => a.time - b.time);
}

function pause(ms: number, signal?: AbortSignal, onWakeReady?: (wake: () => void) => void): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      onWakeReady?.(() => {});
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
    onWakeReady?.(done);
  });
}

/**
 * Forgets the remembered events that have left the read window. What the feed reads is the end of each file, and a
 * file only grows at its end, so an event that has left the window cannot be read again: remembering it would only
 * make the memory grow. This keeps what is remembered as large as the window, however many events there are, and
 * never forgets one that could still be read.
 *
 * A kind of event (its key's first letter) is left alone while the window holds none of it. That is how a file that
 * could not be read for a moment looks, and forgetting its events would send them again when it can be read.
 */
function forgetLeft(remembered: Set<string>, window: ReadonlySet<string>): void {
  const present = new Set([...window].map((key) => key[0]));
  for (const key of remembered) {
    if (present.has(key[0]!) && !window.has(key)) remembered.delete(key);
  }
}

const lastExportScan = new Map<string, string>();
const exportRetryAfter = new Map<string, number>();
export const DB_EXPORT_FAILURE_BACKOFF_MS = 15_000;

/** A moved workspace's revision, questions to the person, finished checks and pending drafts. A busy poll keeps the last token. */
export async function dbPollToken(
  workspaceRoot: string,
  last: string | null | undefined = null,
  nowMs: number = Date.now(),
): Promise<string | null> {
  if (readSwitch(workspaceRoot)?.state !== 'on') {
    lastExportScan.delete(workspaceRoot);
    exportRetryAfter.delete(workspaceRoot);
    return null;
  }
  const { readAppDb } = await import('../database/workspace-db-app.js');
  const { readAsksSeq, readDbId, readRevision } = await import('../workspace-db/index.js');
  const { exportDiskSignature, pendingDraftInfo } = await import('../database/workspace-db-drafts.js');
  const { runDbWrite } = await import('../database/workspace-db-write.js');
  const read = () => readAppDb(workspaceRoot, (view) => {
    const { complete } = view.sqlite.prepare("SELECT count(*) AS complete FROM check_runs WHERE legacy = 0 AND status != 'running'").get() as { complete: number };
    const revision = `${readDbId(view.sqlite)}:${readRevision(view.sqlite)}`;
    const { pendingDrafts, pendingDraftDigest } = pendingDraftInfo(view);
    const asks = readAsksSeq(view.sqlite);
    const token = `${revision}${asks ? `:asks=${asks}` : ''}${complete ? `:${complete}` : ''}${pendingDrafts ? `:drafts=${pendingDrafts}:${pendingDraftDigest}` : ''}`;
    return { revision, token };
  });
  const state = await read().catch(() => null);
  if (!state) return last ?? null;
  const retryAt = exportRetryAfter.get(workspaceRoot);
  if (retryAt !== undefined && nowMs < retryAt) return state.token;
  try {
    const signature = `${state.revision}/${await manifestSignature(workspaceRoot)}/${await exportDiskSignature(workspaceRoot)}`;
    if (lastExportScan.get(workspaceRoot) === signature) {
      exportRetryAfter.delete(workspaceRoot);
      return state.token;
    }
    const refreshed = await runDbWrite(workspaceRoot, { type: 'draft-refresh' });
    exportRetryAfter.delete(workspaceRoot);
    // Cache the pre-scan inputs even when draft-refresh returns false (archived workspaces),
    // so repeated wakeups never re-run draft-refresh and spin on lock-file churn.
    if (lastExportScan.size >= 256) lastExportScan.delete(lastExportScan.keys().next().value!);
    lastExportScan.set(workspaceRoot, signature);
    if (!refreshed) return state.token;
    return (await read()).token;
  } catch {
    if (exportRetryAfter.size >= 256) exportRetryAfter.delete(exportRetryAfter.keys().next().value!);
    exportRetryAfter.set(workspaceRoot, nowMs + DB_EXPORT_FAILURE_BACKOFF_MS);
    return state.token;
  }
}

/**
 * The live feed for one workspace: what the AI told the screen, the questions it
 * asked and when they were answered, oldest first. It first replays what is
 * recent (since `since`, at most the last {@link SCREEN_EVENT_REPLAY_LIMIT}), then yields
 * each new line as it is written. Driven by the in-process server EventBus and OS-native
 * `fs.watch`, with a low-frequency fallback sweep ({@link SCREEN_FEED_FALLBACK_POLL_MS})
 * for environments where OS watchers miss nested edits. Stops when `signal` aborts.
 */
export async function* watchLiveEvents(
  workspaceRoot: string,
  options: {
    since?: number;
    signal?: AbortSignal;
    pollMs?: number;
    /** How often documents are looked at; only tests change it. */
    filesPollMs?: number;
    /** Explicit full workspace ID (e.g. `user/alice/work`); falls back to manifest resolution. */
    workspaceId?: string;
    now?: () => number;
    /** Called after each read of the files with how many events it held and how many the feed remembers. For tests and diagnostics. */
    onRead?: (state: { window: number; remembered: number }) => void;
    /** Called once per feed iteration (even when ledgers are unchanged). For tests and diagnostics. */
    onCycle?: () => void;
  } = {},
): AsyncGenerator<LiveEvent> {
  const clock = options.now ?? Date.now;
  const explicitPollMs = options.pollMs;
  const filesPollMs = options.filesPollMs ?? SCREEN_FILES_POLL_MS;
  const minFilesScanGapMs = Math.min(filesPollMs, 1_000);
  const explicitWorkspaceId = options.workspaceId;
  // What was sent, and what was left out of the first replay: both only as far as the files can still be read.
  const seen = new Set<string>();
  const heldBack = new Set<string>();
  let last = '';
  let first = true;
  const planFile = path.join(workspaceRoot, PLAN_FILE);
  // Saying which step is being worked on reads the plan again too.
  const nowFile = path.join(workspaceRoot, PLAN_NOW_FILE);
  const lineNotesFile = path.join(workspaceRoot, '.contextspace', 'line-notes.json');
  let planLast: string | undefined;
  let lineNotesLast: string | undefined;
  let dbLast: string | null | undefined;
  const pendingPrRepos = new Set<string>();
  // Commits and documents are noticed from `stat`s alone: no `git`, no file read. Which repositories and folders to
  // look at comes from the manifest, which is read again only when it changes.
  const commitWatcher = createCommitWatcher();
  let scope: { signature: string; value: Awaited<ReturnType<typeof workspaceFileScope>> | null } | undefined;
  let commitsLast: string | undefined;
  let filesLast: string | undefined;
  let lastFilesCheckMs = -Infinity;
  let pendingFilesScan = false;
  const currentScope = async () => {
    const signature = await manifestSignature(workspaceRoot);
    if (!scope || scope.signature !== signature) {
      scope = { signature, value: await workspaceFileScope(workspaceRoot).catch(() => null) };
    }
    return scope.value;
  };
  const currentWorkspaceId = (wsScope?: Awaited<ReturnType<typeof workspaceFileScope>> | null): string | undefined =>
    explicitWorkspaceId
    ?? wsScope?.feature.branchName
    ?? wsScope?.feature.id
    ?? resolveWorkspaceId(workspaceRoot);
  let wakePause: (() => void) | null = null;
  let wakePending = false;
  let wokeByFs = false;
  let wokeByFilesEvent = false;
  let nestedDocDirs: string[] = [];
  const MAX_NESTED_DOC_WATCHES = 64;
  const requestWake = (source: 'fs' | 'files' | 'other') => {
    wakePending = true;
    if (source === 'fs') wokeByFs = true;
    else if (source === 'files') wokeByFilesEvent = true;
    wakePause?.();
  };
  const unsubscribeBus = serverEventBus.subscribeWorkspace(workspaceRoot, (kind) => {
    requestWake(kind === 'files' ? 'files' : 'other');
  });
  const fsWatcher = createWorkspaceFsWatcher(() => {
    requestWake('fs');
  }, { debounceMs: explicitPollMs !== undefined ? Math.min(50, Math.max(5, explicitPollMs)) : 50 });
  const unsubscribePrs = subscribePullRequestsSettled((repoPath) => {
    pendingPrRepos.add(path.resolve(repoPath));
    requestWake('other');
  });
  // Attach initial watches BEFORE the first scan so edits arriving during startup wake immediately.
  fsWatcher.update([
    workspaceRoot,
    path.join(workspaceRoot, '.contextspace'),
    path.join(workspaceRoot, 'explain'),
    path.join(workspaceRoot, 'design'),
    path.join(workspaceRoot, 'plans'),
    path.join(workspaceRoot, 'docs'),
  ]);

  const drainSettledCommitsEvent = async (now: number): Promise<LiveEvent | null> => {
    if (pendingPrRepos.size === 0) return null;
    const settled = [...pendingPrRepos];
    pendingPrRepos.clear();
    const workspaceRepos = await getWorkspaceRepoPaths(workspaceRoot).catch(() => []);
    if (workspaceRepos.length === 0) return null;
    const normalizedRepos = new Set(
      await Promise.all(workspaceRepos.map(async (r) => fs.realpath(r.path).catch(() => path.resolve(r.path)))),
    );
    const normalizedSettled = await Promise.all(settled.map(async (p) => fs.realpath(p).catch(() => path.resolve(p))));
    return normalizedSettled.some((p) => normalizedRepos.has(p))
      ? { type: 'commits', timestamp: new Date(now).toISOString() }
      : null;
  };

  try {
    while (!options.signal?.aborted) {
      options.onCycle?.();
      wakePending = false;
      const shouldScanFiles = wokeByFs || wokeByFilesEvent;
      if (shouldScanFiles) pendingFilesScan = true;
      wokeByFs = false;
      wokeByFilesEvent = false;
      const now = clock();
      const wallNow = Date.now();
      const commitsEvent = await drainSettledCommitsEvent(now);
      if (commitsEvent) yield commitsEvent;
      const commitsYielded = Boolean(commitsEvent);
      const workspaceScope = await currentScope();
      const workspaceId = currentWorkspaceId(workspaceScope);
      // A plan written by any tool is on screen within a wake, not at the next read of the plan.
      const planNow = await signature([planFile, nowFile]);
      if (planLast !== undefined && planNow !== planLast) {
        serverEventBus.emitAppEventCoalesced('plan', workspaceId, 75);
        yield { type: 'plan', timestamp: new Date(now).toISOString() };
      }
      planLast = planNow;
      const lineNotesNow = await signature([lineNotesFile]);
      if (lineNotesLast !== undefined && lineNotesNow !== lineNotesLast) {
        serverEventBus.emitAppEventCoalesced('line-notes', workspaceId, 75);
      }
      lineNotesLast = lineNotesNow;
      let repoPaths: string[] = [];
      if (workspaceScope) {
        repoPaths = workspaceScope.feature.repos.map((repo) => path.resolve(resolveFeatureRepoPath(workspaceScope.feature, workspaceRoot, repo)));
        const commitsNow = await commitWatcher.signature(repoPaths);
        if (commitsLast !== undefined && commitsNow !== commitsLast && !commitsYielded) {
          serverEventBus.emitAppEventCoalesced('commits', workspaceId, 75);
          yield { type: 'commits', timestamp: new Date(now).toISOString() };
        }
        commitsLast = commitsNow;
        const filesGapElapsed = wallNow - lastFilesCheckMs >= minFilesScanGapMs;
        if (first || (filesGapElapsed && (pendingFilesScan || wallNow - lastFilesCheckMs >= filesPollMs))) {
          lastFilesCheckMs = wallNow;
          pendingFilesScan = false;
          const discovered: string[] = [];
          const filesNow = await workspaceFilesSignature(workspaceRoot, workspaceScope, (dir) => {
            if (discovered.length < MAX_NESTED_DOC_WATCHES) discovered.push(dir);
          });
          nestedDocDirs = discovered;
          if (filesLast !== undefined && filesNow !== filesLast) {
            serverEventBus.emitAppEventCoalesced('files', workspaceId, 75);
            yield { type: 'files', timestamp: new Date(now).toISOString() };
          }
          filesLast = filesNow;
        }
      }
      // A database edit, check, or restore makes the open screen read the plan and board again.
      const token = await dbPollToken(workspaceRoot, dbLast, wallNow);
      if (dbLast !== undefined && token !== null && token !== dbLast) {
        const timestamp = new Date(now).toISOString();
        serverEventBus.emitAppEventCoalesced('plan', workspaceId, 75);
        serverEventBus.emitAppEventCoalesced('board', workspaceId, 75);
        yield { type: 'plan', timestamp };
        const revision = Number(token.split(':', 2)[1]);
        yield { type: 'screen', event: { id: `db-${token}`, timestamp, harness: 'contextspace', event: 'board', payload: { revision, changes: 0 } } };
      }
      dbLast = token;
      // Re-read which files exist every time: a ledger that appears after the feed started must still be seen.
      const files = await liveFiles(workspaceRoot);
      // Keep OS directory watches aligned with the workspace root, ledger dirs, nested doc dirs, and git dirs.
      fsWatcher.update([
        workspaceRoot,
        path.dirname(files.screen),
        ...files.chat.map((chatFile) => path.dirname(chatFile)),
        path.join(workspaceRoot, 'explain'),
        path.join(workspaceRoot, 'design'),
        path.join(workspaceRoot, 'plans'),
        path.join(workspaceRoot, 'docs'),
        ...nestedDocDirs,
        ...commitWatcher.watchedDirs(repoPaths),
      ]);
      const current = await signature([files.screen, files.board, ...files.chat]);
      if (first || current !== last) {
        last = current;
        const since = Math.max(options.since ?? 0, now - SCREEN_EVENT_MAX_AGE_MS);
        let events = await collect(workspaceRoot, since, now);
        const window = new Set(events.map((e) => e.key));
        forgetLeft(seen, window);
        forgetLeft(heldBack, window);
        if (first) {
          // A board event only says "read the board again", and a screen that opens reads it anyway, so none is replayed.
          // Replay only the newest few of the rest, so a long-running workspace does not flood a screen that just opened.
          // What is held back counts as seen: the next read covers the same window, and must not send it after all.
          const screens = events.filter((e) => e.key.startsWith('s:'));
          const held = [...screens.slice(0, Math.max(0, screens.length - SCREEN_EVENT_REPLAY_LIMIT)), ...events.filter((e) => e.key.startsWith('b:'))].map((e) => e.key);
          for (const key of held) heldBack.add(key);
          events = events.filter((e) => !heldBack.has(e.key));
        }
        for (const entry of events) {
          if (seen.has(entry.key) || heldBack.has(entry.key)) continue;
          seen.add(entry.key);
          if (!first && (entry.event.type === 'question' || entry.event.type === 'answered')) {
            serverEventBus.emitAppEventCoalesced('attention', workspaceId, 75);
          }
          yield entry.event;
        }
        options.onRead?.({ window: window.size, remembered: seen.size + heldBack.size });
        first = false;
      }
      if (pendingPrRepos.size === 0 && !wakePending) {
        let sleepMs = explicitPollMs ?? (fsWatcher.active ? SCREEN_FEED_FALLBACK_POLL_MS : SCREEN_FEED_POLL_MS);
        if (pendingFilesScan && workspaceScope) {
          const remaining = Math.max(10, minFilesScanGapMs - (Date.now() - lastFilesCheckMs));
          sleepMs = Math.min(sleepMs, remaining);
        }
        await pause(sleepMs, options.signal, (wake) => { wakePause = wake; });
      }
      wakePause = null;
    }
  } finally {
    wakePause = null;
    fsWatcher.close();
    unsubscribeBus();
    unsubscribePrs();
  }
}
