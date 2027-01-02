/**
 * @module mobile/chats
 * The open chats of the workspaces a phone may use, to read along and take part in. What the phone may use is looked up
 * for everything it asks. Sign-in links and secret fields never leave this computer. A command or path does only for a
 * phone that may approve, while the agent waits for permission.
 */

import { createHash, randomUUID } from 'node:crypto';

import { z } from 'zod';

import { accessRank, agentAccess, FULL_ACCESS_MODES } from '../agent/conversation-types.js';
import { modeWords } from '../shared/agent-modes.js';
import type { PhoneWorkspaces } from '../shared/phone-access.js';
import { MAX_ATTACH_BYTES, MAX_ATTACH_PIECE, MAX_SAY_FILES } from '../shared/phone-chats.js';
import type { PhoneAccountUsage, PhoneAgent, PhoneArtifact, PhoneArtifacts, PhoneAttached, PhoneFile, PhonePiece, PhoneUsage, PhoneChat, PhoneChatCard, PhoneChatChoices, PhoneChatList, PhoneChatState, PhoneClosedChat, PhoneEarlierChat, PhoneInstalledAgent, PhoneMessage, PhoneOpened, PhoneQueued, PhoneSteps, PhonePermission, PhoneQuestion, PhoneQuestionField, PhoneSetting, PhoneSettingKind } from '../shared/phone-chats.js';
import { MAX_REPLY_CHARS, type ReplyOutcome } from '../shared/phone-turns.js';
import type { PhoneRequest } from './computer-link.js';
import { noticesOf } from './notices.js';
import { picturesOf, type ReplyPictures } from './pictures.js';
import { stepsOf, workOf } from './work.js';

const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 8_000;
/** All messages together. A chat has to fit in one answer to the phone. */
const MAX_CHAT_CHARS = 120_000;
const MAX_PREVIEW = 200;
const MAX_EARLIER = 50;
/** A longer permission is not shown in part: nobody should allow what they cannot see. */
const MAX_PERMISSION_CHARS = 4_000;
/** What a phone did is remembered this many times back, so doing it again does nothing. */
const MAX_DONE = 100;
/** With base64 around it, this fits in one answer to the phone. */
const PIECE_BYTES = 480 * 1024;
/** What this phone was told about is remembered this many files back. */
const MAX_FILES = 3_000;
const MAX_UPLOADS = 4;
/** An agent that looks at a screen makes many pictures. The last ones tell most. */
const MAX_STEP_PICTURES = 10;
/** Files of the workspace that the newest replies show or link to. Each one is looked up every time the phone asks. */
const MAX_REPLY_PICTURES = 60;
const UPLOAD_WAITS_MS = 10 * 60_000;

/** What there is to know of a picture in the workspace, by its path. Not there: it cannot be opened. */
type PicturesThere = ReadonlyMap<string, { readonly size: number; readonly at: number }>;

interface ChatFile { readonly id: string; readonly name: string; readonly size: number; readonly picture?: string }
/** A file in the chat has an id, any other one a path in the workspace. */
export type FileHere = { readonly id: string; readonly name: string; readonly path?: undefined } | { readonly id?: undefined; readonly path: string };

interface Upload {
  readonly name: string;
  readonly size: number;
  readonly bytes: Uint8Array;
  received: number;
  at: number;
  /** All of it is here. */
  saved?: Promise<PhoneAttached>;
}

interface SeenField {
  readonly key: string; readonly kind: PhoneQuestionField['kind']; readonly title?: string; readonly description?: string; readonly required: boolean;
  readonly choices?: readonly { readonly value: string; readonly label: string; readonly description?: string }[];
  readonly secret?: boolean; readonly customAnswerFor?: string;
}

interface Setting {
  readonly current: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

interface Participant {
  readonly id: string; readonly status: string; readonly alias: string; readonly turnId?: string; readonly agent?: string;
  readonly model?: Setting | null; readonly effort?: Setting | null; readonly mode?: Setting | null; readonly nextMode?: string;
}

/** What this needs of a chat. The chat itself is a later part than this one. */
export interface OpenChat {
  readonly id: string;
  readonly entries: readonly {
    readonly kind: string; readonly status?: string; readonly text?: string; readonly tool?: string;
    readonly requestId?: string; readonly message?: string; readonly answerable?: boolean; readonly fields?: readonly SeenField[];
    readonly operation?: string; readonly detailKind?: 'command' | 'text'; readonly detail?: string; readonly command?: string;
    readonly title?: string; readonly paths?: readonly string[]; readonly description?: string; readonly startedAt?: number; readonly endedAt?: number;
    readonly background?: boolean; readonly tests?: { readonly passed: number; readonly failed: number };
    readonly files?: readonly ChatFile[];
    readonly fileCount?: number; readonly allowOnce?: boolean; readonly scope?: 'once' | 'turn'; readonly unknown?: boolean;
    /** With `command`, all of the request. Null: too long. Absent: the agent did not send what it would do. */
    readonly full?: string | null;
  }[];
  readonly queue?: readonly { readonly id: string; readonly text: string; readonly files?: readonly ChatFile[]; readonly targetParticipantIds?: readonly string[] }[];
  readonly queueHold?: string | null;
  readonly queuePaused?: boolean;
  readonly limitResume?: unknown;
  readonly room?: {
    readonly participants: readonly Participant[];
    readonly entryMeta: readonly { readonly entryId: string; readonly participantId?: string; readonly createdAt: number; readonly updatedAt?: number; readonly turnModeLabel?: string; readonly targetParticipantIds?: readonly string[]; readonly ownTurn?: boolean; readonly authorHarness?: string; readonly authorModelLabel?: string }[];
    readonly pendingHops: readonly { readonly status: string }[];
    readonly turnSequence?: unknown;
    readonly focusedParticipantId?: string | null;
  };
}

/** Another chat of a workspace than the one it shows. */
export interface OtherChat {
  readonly id: string; readonly title: string; readonly agent: string; readonly at: number; readonly state?: PhoneEarlierChat['state'];
}

interface SendOptions { targetParticipantIds?: string[]; files?: { id: string; name: string }[] }

interface Workspace {
  readonly id: string;
  readonly name: string;
  readonly cwd: string;
  /** When it was made. Another one may get the same id later. */
  readonly since?: string;
}

export interface ChatsOptions {
  readonly workspacesOf: (phoneId: string) => PhoneWorkspaces;
  /** Such as "Claude asks to run a command". */
  readonly permissionHeading: (entry: OpenChat['entries'][number], name: string) => string;
  /** Whether the phone may allow what an agent asks permission for. */
  readonly mayApprove: (phoneId: string) => boolean;
  /** Every workspace that is in use. */
  readonly everyWorkspace: () => Promise<readonly Workspace[]>;
  /** One workspace as it is now. Null when it is gone or archived. */
  readonly workspace: (id: string) => Promise<Workspace | null>;
  readonly lastQuestion: (text: string) => string | undefined;
  readonly start: {
    /** The chat the workspace shows, also when it is not open. */
    saved(cwd: string): OpenChat | null;
    /** The agents that are installed. */
    agents(cwd: string): Promise<readonly PhoneInstalledAgent[]>;
    /** Before an agent starts there. */
    prepare(cwd: string): Promise<void>;
    /**
     * A new chat, or without an agent the last one again. False when that is not `previous` any more. Asks once more
     * whether it may, right before it starts.
     */
    open(cwd: string, agent: string | null, previous: string | null, mayStill: () => boolean): Promise<boolean>;
  };
  /**
   * What a phone may do besides the chat that is open. What starts here asks before it changes files. False when the workspace
   * shows another chat than `shown` by now. Each asks once more whether it may, right before it does anything.
   */
  readonly others?: {
    list(cwd: string): readonly OtherChat[];
    start(cwd: string, agent: string, shown: string, mayStill: () => boolean): Promise<boolean>;
    show(cwd: string, id: string, shown: string, mayStill: () => boolean): Promise<boolean>;
    join(cwd: string, agent: string, shown: string, mayStill: () => boolean): Promise<boolean>;
    leave(cwd: string, id: string, participantId: string): Promise<void>;
  };
  /** Whether this phone is rung when an agent waits, when this computer can. */
  readonly ringOf?: (phoneId: string) => { readonly on: boolean } | undefined;
  /** What a phone may see of the files of a workspace. */
  readonly files?: {
    typeOf(name: string, picture?: string): Pick<PhoneFile, 'kind' | 'mime'>;
    /** What was written for the work, without what is there for the AI. */
    list(cwd: string): Promise<{ readonly more: boolean; readonly artifacts: readonly (Pick<PhoneArtifact, 'path' | 'name' | 'title' | 'size' | 'at' | 'partOf'> & { readonly excerpt: string })[] }>;
    /** Size and last change of a file by its path, without reading it. An error when it cannot be opened. */
    about(cwd: string, path: string): Promise<{ readonly size: number; readonly at: number }>;
    /** Null, or an error, when it is gone or too large. */
    read(cwd: string, file: FileHere, from: number, most: number): Promise<{ readonly bytes: Uint8Array; readonly size: number; readonly version: string } | null>;
    /** Keeps it with the files of the chat. */
    save(cwd: string, name: string, bytes: Uint8Array): Promise<ChatFile>;
  };
  /** This computer also tells what waits outside a chat. */
  readonly waits?: true;
  /** What the AI accounts have left. `check` asks them, and `known` starts nothing. */
  readonly usage?: { known(): readonly PhoneAccountUsage[]; check(): Promise<readonly PhoneAccountUsage[]> };
  readonly chats: {
    /** Null unless it is open. Without an id, the one the workspace shows. */
    get(cwd: string, id?: string): OpenChat | null;
    /** Every open chat of a workspace, also the ones it does not show. Not there: only the one it shows. */
    running?(cwd: string): readonly { readonly id: string; readonly title: string }[];
    send(cwd: string, id: string, text: string, options?: SendOptions): void;
    enqueue(cwd: string, id: string, queuedId: string, text: string, options?: SendOptions): void;
    answerQuestion(cwd: string, id: string, requestId: string, decision: 'accept' | 'decline', content?: unknown): void;
    answerPermission(cwd: string, id: string, requestId: string, decision: 'allow' | 'deny'): void;
    stopTurn(cwd: string, id: string, turnId: string, participantId: string): Promise<void>;
    resumeQueue(cwd: string, id: string): void;
    /** Changes a message that waits in line. */
    readonly line?: {
      edit(cwd: string, id: string, queuedId: string, text: string): void;
      remove(cwd: string, id: string, queuedId: string): void;
      now(cwd: string, id: string, queuedId: string): Promise<void>;
    };
    /** Done once the agent uses it, or will from its next answer. */
    set(cwd: string, id: string, participantId: string, kind: PhoneSettingKind, value: string): Promise<void>;
  };
}

interface Bound {
  readonly handle: string;
  readonly place: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly cwd: string;
  readonly chatId: string;
  readonly done: Map<string, { readonly what: string; readonly outcome: ReplyOutcome }>;
  /** What a phone last chose for a setting, per agent and kind, when that did not work. */
  readonly problems: Map<string, { readonly value: string; readonly text: string }>;
  /** Agents that were asked to leave. */
  readonly leaving: Set<string>;
  /** What this phone calls the other chats of the workspace, by their id here. */
  readonly earlier: Map<string, string>;
  /** The files this phone was told about, by what it calls them. The same ones after another chat was opened. */
  readonly files: Map<string, FileHere>;
  readonly uploads: Map<string, Upload>;
}

/** A shared workspace without an open chat. */
interface Closed {
  readonly handle: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly cwd: string;
  /** The last chat the phone was told about. */
  seen?: { readonly handle: string; readonly chatId: string | null };
}

type Room = NonNullable<OpenChat['room']>;
type OpenRoom = OpenChat & { readonly room: Room };

const requestId = z.string().regex(/^[\w-]{1,64}$/);
const one = { chat: z.string().max(64) };
const inputs = {
  chat: z.strictObject(one),
  say: z.strictObject({
    ...one, requestId, after: z.string().max(64).nullable(),
    text: z.string().max(MAX_REPLY_CHARS).refine((text) => !text.includes('\0')),
    to: z.string().max(64).optional(),
    files: z.array(z.string().max(64)).max(MAX_SAY_FILES).optional(),
  }).refine(({ text, files }) => text.trim() !== '' || Boolean(files?.length)),
  answer: z.strictObject({ ...one, requestId, question: z.string().max(200), content: z.record(z.string(), z.unknown()).nullable() }),
  permit: z.strictObject({ ...one, requestId, permission: z.string().max(64), allow: z.boolean() }),
  set: z.strictObject({ ...one, requestId, agent: z.string().max(64), kind: z.enum(['model', 'effort', 'mode']), from: z.string().max(200), to: z.string().max(200) }),
  stop: z.strictObject({ ...one, requestId }),
  resume: z.strictObject({ ...one, requestId }),
  happened: z.strictObject({ ...one, requestId }),
  closed: z.strictObject({ workspace: z.string().max(64) }),
  open: z.strictObject({ workspace: z.string().max(64), seen: z.string().max(64), agent: z.string().max(64).nullable(), requestId }),
  choices: z.strictObject(one),
  another: z.strictObject({ ...one, requestId, agent: z.string().max(64) }),
  earlier: z.strictObject({ ...one, requestId, earlier: z.string().max(64) }),
  join: z.strictObject({ ...one, requestId, agent: z.string().max(64) }),
  leave: z.strictObject({ ...one, requestId, agent: z.string().max(64) }),
  steps: z.strictObject({ ...one, work: z.string().max(64) }),
  line: z.strictObject({
    ...one, requestId, queued: z.string().max(200), act: z.enum(['edit', 'remove', 'now']), from: z.string().max(MAX_REPLY_CHARS),
    text: z.string().max(MAX_REPLY_CHARS).refine((text) => !text.includes('\0')).optional(),
  }).refine(({ act, text }) => (act === 'edit') === (text !== undefined)),
  usage: z.strictObject({ check: z.boolean().optional() }),
  artifacts: z.strictObject(one),
  piece: z.strictObject({ ...one, file: z.string().max(64), from: z.number().int().nonnegative() }),
  attach: z.strictObject({
    ...one, upload: requestId, name: z.string().min(1).max(200), size: z.number().int().positive().max(MAX_ATTACH_BYTES), from: z.number().int().nonnegative(),
    data: z.base64().min(1).max(Math.ceil(MAX_ATTACH_PIECE / 3) * 4),
  }),
};

const DOING: Readonly<Record<string, string>> = {
  read: 'is reading files', edit: 'is changing files', delete: 'is changing files', move: 'is changing files', search: 'is searching',
  execute: 'is running a command', fetch: 'is looking something up online', think: 'is thinking',
};
const BUSY: ReadonlySet<string> = new Set(['starting', 'working', 'stopping', 'changing-model']);

const short = (text: string) => {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim().slice(0, MAX_PREVIEW * 2));
  return chars.length > MAX_PREVIEW ? `${chars.slice(0, MAX_PREVIEW - 1).join('')}…` : chars.join('');
};

/** -1 when there is none. */
function lastIndex<T>(all: readonly T[], fits: (one: T, index: number) => boolean): number {
  let index = all.length - 1;
  while (index >= 0 && !fits(all[index]!, index)) index -= 1;
  return index;
}

/** A card that can be answered from a phone. One with something secret in it cannot. */
function questionOf(chat: OpenRoom): PhoneQuestion | undefined {
  const index = chat.entries.findIndex(({ kind, status, answerable, fields }) => kind === 'question' && status === 'waiting' && answerable && fields?.length && !fields.some(({ secret }) => secret));
  const entry = chat.entries[index];
  if (!entry?.requestId) return undefined;
  return {
    id: entry.requestId, from: nameOf(chat.room, index), message: entry.message ?? '',
    fields: entry.fields!.map(({ key, kind, title, description, required, choices, customAnswerFor }) => ({
      key, kind, required, ...(title ? { title } : {}), ...(description ? { description } : {}), ...(customAnswerFor ? { otherFor: customAnswerFor } : {}),
      ...(choices ? { choices: choices.map(({ value, label, description: about }) => ({ value, label, ...(about ? { description: about } : {}) })) } : {}),
    })),
  };
}

/**
 * Marks that are not seen, or look like a plain space, are written out, so a command cannot look like another one. So is the
 * bracket they are written in: whatever stands in one was put there here.
 */
const plain = (text: string) => text.replace(/[^\P{C}\n\t]|[^\P{Z} ]|[\p{Default_Ignorable_Code_Point}\u2800⟦]/gu,
  (mark) => `⟦U+${mark.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟧`);

/** The permission an agent waits for, as a phone that may give it sees it, and whose it is on this computer. */
function permissionOf(chat: OpenRoom, headingOf: ChatsOptions['permissionHeading']): { readonly requestId: string; readonly shown: PhonePermission | null } | undefined {
  const index = chat.entries.findIndex(({ kind, status }) => kind === 'permission' && status === 'waiting');
  const entry = chat.entries[index];
  if (!entry?.requestId) return undefined;
  const { requestId, detail = '', detailKind, unknown, allowOnce, scope, full } = entry;
  const command = detailKind === 'command' ? detail : entry.command;
  const text = full ?? (detailKind === 'command' ? '' : detail);
  if (full === null || text.length + (command?.length ?? 0) > MAX_PERMISSION_CHARS) return { requestId, shown: null };
  const heading = plain(headingOf(entry, nameOf(chat.room, index)).replace(/\s+/g, ' '));
  const what = {
    heading, ...(text ? { detail: plain(text) } : {}), ...(command ? { command: plain(command) } : {}),
    ...(allowOnce && !unknown && full !== undefined ? { allow: scope ?? 'once' } : {}),
  };
  return { requestId, shown: { id: createHash('sha256').update(JSON.stringify([requestId, text, command, what])).digest('hex').slice(0, 32), ...what } };
}

function nameOf(room: Room, index: number): string {
  const by = room.entryMeta[index]?.participantId;
  return room.participants.find(({ id }) => id === by)?.alias ?? 'Agent';
}

const isBusy = (room: Room) => Boolean(room.turnSequence) || room.participants.some(({ status }) => BUSY.has(status));

function doingIn(chat: OpenRoom): string | undefined {
  const busy = chat.room.participants.find(({ status }) => BUSY.has(status));
  if (!busy) return undefined;
  if (busy.status === 'changing-model') return `${busy.alias} is changing its settings`;
  if (busy.status === 'starting' || busy.status === 'stopping') return `${busy.alias} is ${busy.status}`;
  const step = lastIndex(chat.entries, ({ kind, status }, index) => kind === 'activity' && status === 'in_progress' && chat.room.entryMeta[index]?.participantId === busy.id);
  return `${busy.alias} ${DOING[chat.entries[step]?.tool ?? ''] ?? 'is working'}`;
}

function stateOf(chat: OpenRoom, asks: PhoneQuestion | PhonePermission | undefined): PhoneChatState {
  if (asks) return 'asks';
  const held = chat.entries.some(({ kind, status }) => status === 'waiting' && (kind === 'permission' || kind === 'question' || kind === 'sign-in'));
  if (held || chat.limitResume || chat.room.pendingHops.some(({ status }) => status === 'waiting')) return 'computer';
  if (isBusy(chat.room)) return 'working';
  return chat.entries[lastIndex(chat.entries, ({ kind }) => kind === 'user' || kind === 'agent')]?.kind === 'agent' ? 'waiting' : 'free';
}

function authorOf(room: Room, index: number): Pick<PhoneMessage, 'kind' | 'model'> {
  const { authorHarness: kind, authorModelLabel: model } = room.entryMeta[index]!;
  return { ...(kind ? { kind } : {}), ...(model ? { model } : {}) };
}

const kindsOf = (agents: readonly Participant[]) => (agents.every(({ agent }) => agent) ? { kinds: agents.map(({ agent }) => agent!) } : {});

/** Less asking than now. One that waits for the next answer counts too, so it cannot be a step on the way. */
function asksLess({ mode, nextMode }: Participant, value: string): boolean {
  if (agentAccess({ current: value }) !== 'edits') return false;
  const now = Math.min(accessRank(mode), nextMode ? accessRank({ current: nextMode }) : Infinity);
  // Two levels of the same rank can still differ, such as Accept edits and Auto.
  return accessRank({ current: value }) >= now;
}

function settingsOf(agent: Participant, problems: Bound['problems']): PhoneSetting[] {
  return (['model', 'effort', 'mode'] as const).flatMap((kind) => {
    const setting = agent[kind];
    if (!setting) return [];
    const next = kind === 'mode' ? agent.nextMode : undefined;
    const problem = problems.get(`${agent.id} ${kind}`);
    return [{
      kind, current: setting.current, ...(next ? { next } : {}),
      choices: setting.options.map(({ value, label }) => {
        if (kind !== 'mode') return { value, label };
        const about = modeWords(value);
        return {
          value, label, ...(about ? { about } : {}), ...(value !== (next ?? setting.current) && asksLess(agent, value) ? { needs: 'approval' as const } : {}),
          ...(FULL_ACCESS_MODES.has(value) ? { full: true as const } : {}),
        };
      }),
      canChange: agent.status === 'ready' || (kind === 'mode' && (agent.status === 'working' || agent.status === 'stopping')),
      ...(problem && problem.value !== setting.current ? { problem: problem.text } : {}),
    }];
  });
}

/** What a phone calls a file. */
type FileOf = (file: ChatFile) => PhoneFile;
const onlyName: FileOf = ({ name, size }) => ({ file: '', name, size, kind: 'download' });
const wordsOf = (text: string, files: readonly { readonly name: string }[] = []) => text.trim() ? text : files.map(({ name }) => name).join(', ');

function messagesOf({ entries, room }: OpenRoom, fileOf: FileOf = onlyName): { messages: PhoneMessage[]; earlier: boolean } {
  type Found = Omit<PhoneMessage, 'files' | 'id'> & { id: string; files: readonly ChatFile[] };
  const found: Found[] = [];
  const done = (earlier: boolean) => ({
    messages: found.reverse().map(({ files, ...message }): PhoneMessage => ({ ...message, ...(files.length ? { files: files.map(fileOf) } : {}) })), earlier,
  });
  /** The pictures each agent made in its steps, since the message after them. They are one message, as in the window here. */
  const made = new Map<string | undefined, Found>();
  let left = MAX_CHAT_CHARS;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const { kind, text = '', files = [] } = entries[index]!;
    const meta = room.entryMeta[index];
    const isStep = kind === 'activity';
    if ((kind !== 'user' && kind !== 'agent' && !isStep) || !((!isStep && text.trim()) || files.length) || !meta) continue;
    const together = isStep ? made.get(meta.participantId) : undefined;
    if (together) {
      // The first one names the message, so it stays the same one while more come.
      together.id = meta.entryId;
      together.files = [...files, ...together.files.filter(({ id }) => !files.some((other) => other.id === id))].slice(-MAX_STEP_PICTURES);
      continue;
    }
    if (found.length === MAX_MESSAGES || left <= 0) return done(true);
    const most = Math.min(MAX_MESSAGE_CHARS, left);
    const all = isStep ? '' : text;
    const kept = all.length > most ? Array.from(all.slice(0, most)).slice(0, -1).join('') : all;
    if (!kept && !files.length) return done(true);
    left -= kept.length;
    const message: Found = {
      id: meta.entryId, from: kind === 'user' ? null : nameOf(room, index), ...(kind === 'user' ? {} : authorOf(room, index)), text: kept, at: meta.updatedAt ?? meta.createdAt,
      ...(kept.length < all.length ? { cut: true as const } : {}), files: isStep ? files.slice(-MAX_STEP_PICTURES) : files,
    };
    if (isStep) made.set(meta.participantId, message);
    else made.clear();
    found.push(message);
  }
  return done(false);
}

/** The last message of an agent, as the phone sees it. */
function lastOfAgent(chat: OpenRoom) {
  const last = messagesOf(chat).messages.reverse().find(({ from }) => from !== null);
  return last && chat.room.entryMeta.find(({ entryId }) => entryId === last.id);
}

/** Who gets what the person writes, unless they choose: the agent they read last, or else the one the chat itself would take. */
function readerOf(chat: OpenRoom): string | undefined {
  const there = (id: string | null | undefined) => chat.room.participants.find((agent) => agent.id === id && agent.status !== 'ended')?.id;
  return there(lastOfAgent(chat)?.participantId) ?? there(chat.room.focusedParticipantId);
}

export class PhoneChats {
  /** Per phone, every chat it was told about. Kept while a phone is away, so it can still ask what happened. */
  private readonly bound = new Map<string, readonly Bound[]>();
  /** Per phone. One that has an open chat now stays, for a phone that did not hear that it started. */
  private readonly closed = new Map<string, readonly Closed[]>();
  /** Per folder, so that asking twice starts one chat. */
  private readonly opening = new Map<string, Promise<boolean>>();
  /** Per phone, what it asked to open. A chat that ended meanwhile is not started again by the same request. */
  private readonly opened = new Map<string, Map<string, { readonly what: string; readonly result: Promise<PhoneOpened> }>>();

  constructor(private readonly options: ChatsOptions) {}

  static knows(ask: string): boolean {
    return ask === 'chats' || Object.hasOwn(inputs, ask);
  }

  async handle(phone: { readonly id: string }, { ask, with: input }: PhoneRequest): Promise<PhoneChatList | PhoneChat | PhoneClosedChat | PhoneChatChoices | PhoneOpened | PhoneUsage | PhoneArtifacts | PhonePiece | PhoneAttached | PhoneSteps | null> {
    if (ask === 'chats') return this.list(phone.id);
    if (ask === 'chat') {
      const bound = this.find(phone.id, inputs.chat.parse(input).chat);
      const before = bound && this.open(bound);
      if (!before) return null;
      const found = await this.lookUp(phone.id, bound, before);
      if (found.size && !await this.isStillThere(phone.id, bound)) return null;
      // The chat went on meanwhile.
      const chat = this.open(bound);
      return chat ? this.whole(phone.id, bound, chat, found) : null;
    }
    if (ask === 'closed') return this.whatIsClosed(phone.id, inputs.closed.parse(input).workspace);
    if (ask === 'open') {
      const parsed = inputs.open.safeParse(input);
      return parsed.success ? this.once(phone.id, ask, parsed.data, () => this.start(phone.id, parsed.data)) : { outcome: 'invalid' };
    }
    if (ask === 'choices') return this.choicesOf(phone.id, inputs.choices.parse(input).chat);
    if (ask === 'another' || ask === 'join') {
      const parsed = inputs[ask].safeParse(input);
      return parsed.success ? this.once(phone.id, ask, parsed.data, () => this.beside(phone.id, parsed.data.chat, async (others, { cwd, chatId }, mayStill) => {
        const { agent } = parsed.data;
        if (!(await this.options.start.agents(cwd)).some((known) => known.agent === agent)) return 'invalid';
        return await others[ask === 'join' ? 'join' : 'start'](cwd, agent, chatId, mayStill) ? 'accepted' : 'stale';
      })) : { outcome: 'invalid' };
    }
    if (ask === 'earlier') {
      const parsed = inputs.earlier.safeParse(input);
      return parsed.success ? this.once(phone.id, ask, parsed.data, () => this.beside(phone.id, parsed.data.chat, async (others, { cwd, chatId, earlier }, mayStill) => {
        const id = [...earlier].find(([, handle]) => handle === parsed.data.earlier)?.[0];
        if (!id) return 'invalid';
        return await others.show(cwd, id, chatId, mayStill) ? 'accepted' : 'stale';
      })) : { outcome: 'invalid' };
    }
    if (ask === 'usage') {
      const { check } = inputs.usage.parse(input ?? {});
      const { usage, workspacesOf } = this.options;
      if (!usage || !workspacesOf(phone.id).length) return null;
      return { accounts: check ? await usage.check() : usage.known() };
    }
    if (ask === 'steps') {
      const { chat: handle, work } = inputs.steps.parse(input);
      const bound = this.find(phone.id, handle);
      const chat = bound && this.open(bound);
      return chat ? stepsOf(chat, bound.cwd, work, this.options.mayApprove(phone.id), plain) : null;
    }
    if (ask === 'line') return this.do(phone.id, ask, inputs.line.safeParse(input), (bound, chat, wanted) => this.line(bound, chat, wanted));
    if (ask === 'artifacts') return this.artifactsOf(phone.id, inputs.artifacts.parse(input).chat);
    if (ask === 'piece') return this.pieceOf(phone.id, inputs.piece.parse(input));
    if (ask === 'attach') {
      const parsed = inputs.attach.safeParse(input);
      return parsed.success ? this.attach(phone.id, parsed.data) : { outcome: 'invalid' };
    }
    if (ask === 'leave') return this.do(phone.id, ask, inputs.leave.safeParse(input), (bound, chat, { agent }) => this.leave(bound, chat, agent));
    if (ask === 'say') return this.do(phone.id, ask, inputs.say.safeParse(input), (bound, chat, wanted) => this.say(bound, chat, wanted));
    if (ask === 'answer') return this.do(phone.id, ask, inputs.answer.safeParse(input), (bound, chat, { question, content }) => this.answer(bound, chat, question, content));
    if (ask === 'permit') return this.do(phone.id, ask, inputs.permit.safeParse(input), (bound, chat, { permission, allow }) => this.permit(phone.id, bound, chat, permission, allow));
    if (ask === 'set') return this.do(phone.id, ask, inputs.set.safeParse(input), (bound, chat, wanted) => this.set(phone.id, bound, chat, wanted));
    if (ask === 'stop') {
      return this.do(phone.id, ask, inputs.stop.safeParse(input), (bound, { room }) => {
        // It takes a moment, and the chat shows how it goes. An agent that does not listen is ended by the chat itself.
        for (const { id, turnId } of room.participants) if (turnId) void this.options.chats.stopTurn(bound.cwd, bound.chatId, turnId, id).catch(() => undefined);
        return 'accepted';
      });
    }
    if (ask === 'resume') {
      return this.do(phone.id, ask, inputs.resume.safeParse(input), ({ cwd, chatId }) => {
        this.options.chats.resumeQueue(cwd, chatId);
        return 'accepted';
      });
    }
    if (ask !== 'happened') throw new Error('Not known.');
    const parsed = inputs.happened.safeParse(input);
    if (!parsed.success) return { outcome: 'invalid' };
    const bound = this.find(phone.id, parsed.data.chat);
    return { outcome: bound ? bound.done.get(parsed.data.requestId)?.outcome ?? 'unknown' : 'unavailable' };
  }

  private async list(phoneId: string): Promise<PhoneChatList> {
    const { everyWorkspace, workspacesOf } = this.options;
    const workspaces = await everyWorkspace();
    // Listing them took a moment, in which the phone may have lost one, or everything. Nothing waits from here on.
    for (const known of [this.bound, this.closed, this.opened]) for (const id of known.keys()) if (!workspacesOf(id).length) known.delete(id);
    const before = this.bound.get(phoneId) ?? [];
    const now: Bound[] = [];
    const chats: PhoneChatCard[] = [];
    const sharedWorkspaces: string[] = [];
    const closed: Closed[] = [];
    const close = (workspaceId: string, name: string, cwd: string) => {
      const known = this.closed.get(phoneId)?.find((one) => one.workspaceId === workspaceId && one.cwd === cwd && one.name === name);
      closed.push(known ?? { handle: randomUUID(), workspaceId, name, cwd });
    };
    for (const { id, name, cwd, since } of workspaces) {
      if (!this.mayUse(phoneId, id)) continue;
      sharedWorkspaces.push(name);
      const shown = this.options.chats.get(cwd)?.id;
      const running = this.options.chats.running?.(cwd) ?? [];
      const mine = before.filter((one) => one.workspaceId === id && one.cwd === cwd);
      // A file the phone was told about is the same one in every chat of the workspace.
      const { files, uploads } = mine[0] ?? { files: new Map<string, FileHere>(), uploads: new Map<string, Upload>() };
      const here: { readonly bound: Bound; readonly chat: OpenRoom }[] = [];
      for (const chatId of new Set([...(shown === undefined ? [] : [shown]), ...running.map((one) => one.id)])) {
        const known = mine.find((one) => one.chatId === chatId && one.name === name);
        const bound = known ?? { handle: randomUUID(), place: createHash('sha256').update(JSON.stringify([phoneId, id, since])).digest('hex').slice(0, 32), workspaceId: id, name, cwd, chatId, done: new Map(), problems: new Map(), leaving: new Set<string>(), earlier: new Map(), files, uploads };
        const chat = this.open(bound);
        // One without a message that the window does not show has nothing to come back to.
        if (chat && (chatId === shown || chat.entries.some(({ kind }) => kind === 'user'))) here.push({ bound, chat });
        // Its agents ended. The phone may still ask what happened to what it sent.
        else if (known) now.push(known);
      }
      if (!this.isOpen(cwd)) close(id, name, cwd);
      for (const { bound, chat } of here) {
        now.push(bound);
        const title = here.length > 1 && running.find((one) => one.id === bound.chatId)?.title;
        chats.push({ ...this.card(phoneId, bound, chat), ...(title ? { title: short(title) } : {}) });
      }
    }
    if (now.length) this.bound.set(phoneId, now);
    else this.bound.delete(phoneId);
    const opened = this.closed.get(phoneId)?.filter(({ workspaceId }) => now.some((one) => one.workspaceId === workspaceId) && !closed.some((one) => one.workspaceId === workspaceId)) ?? [];
    if (closed.length || opened.length) this.closed.set(phoneId, [...closed, ...opened]);
    else this.closed.delete(phoneId);
    const ring = this.options.ringOf?.(phoneId);
    return { ...(ring ? { ring } : {}), ...(this.options.usage && sharedWorkspaces.length ? { usage: true as const } : {}), ...(this.options.waits ? { waits: true as const } : {}), chats, sharedWorkspaces, closed: closed.map(({ handle, name }) => ({ workspace: handle, workspaceName: name })) };
  }

  /** What waits for the person in the workspaces of this phone, each with a name of its own. Nothing here is for the phone. */
  async waiting(phoneId: string): Promise<string[]> {
    const workspaces = await this.options.everyWorkspace();
    return workspaces.flatMap(({ id, cwd }) => {
      if (!this.mayUse(phoneId, id) || !this.isOpen(cwd)) return [];
      const chat = this.options.chats.get(cwd) as OpenRoom;
      const permission = this.options.mayApprove(phoneId) ? permissionOf(chat, this.options.permissionHeading)?.shown ?? undefined : undefined;
      const state = stateOf(chat, questionOf(chat) ?? permission);
      if (state === 'working' || state === 'free') return [];
      const held = chat.entries.find(({ status, requestId }) => status === 'waiting' && requestId)?.requestId;
      return [JSON.stringify([id, chat.id, held ?? lastOfAgent(chat)?.entryId ?? state])];
    });
  }

  private async whatIsClosed(phoneId: string, handle: string): Promise<PhoneClosedChat | null> {
    const one = this.findClosed(phoneId, handle);
    if (!one) return null;
    const agents = await this.options.start.agents(one.cwd).catch(() => []);
    if (!await this.isStillThere(phoneId, one) || this.isOpen(one.cwd)) return null;
    const saved = this.options.start.saved(one.cwd);
    const chatId = saved?.id ?? null;
    if (!one.seen || one.seen.chatId !== chatId) one.seen = { handle: randomUUID(), chatId };
    const said = saved?.room && messagesOf(saved as OpenRoom).messages.at(-1);
    return {
      workspace: handle, workspaceName: one.name, seen: one.seen.handle,
      agents: agents.map(({ agent, name, suggested }) => ({ agent, name, ...(suggested ? { suggested } : {}) })),
      ...(said && saved.room?.participants.length ? { last: { agents: saved.room.participants.map(({ alias }) => alias), ...kindsOf(saved.room.participants), preview: short(wordsOf(said.text, said.files)), at: said.at } } : {}),
    };
  }

  /** What starts something: with the same id it gets the same answer, and nothing starts again. */
  private once(phoneId: string, ask: string, input: { readonly requestId: string }, act: () => Promise<PhoneOpened>): Promise<PhoneOpened> {
    const asked = this.opened.get(phoneId) ?? new Map<string, { readonly what: string; readonly result: Promise<PhoneOpened> }>();
    this.opened.set(phoneId, asked);
    const what = JSON.stringify([ask, input]);
    const known = asked.get(input.requestId);
    if (known) return known.what === what ? known.result : Promise.resolve({ outcome: 'invalid' });
    const result = act().then((opened) => {
      // Nothing started, so the person may try the same again.
      if (opened.outcome !== 'accepted') asked.delete(input.requestId);
      return opened;
    });
    asked.set(input.requestId, { what, result });
    if (asked.size > MAX_DONE) asked.delete(asked.keys().next().value!);
    return result;
  }

  private async start(phoneId: string, { workspace, seen, agent }: z.infer<typeof inputs.open>): Promise<PhoneOpened> {
    const one = this.findClosed(phoneId, workspace);
    if (!one) return { outcome: 'unavailable' };
    const { cwd, workspaceId } = one;
    const { start } = this.options;
    try {
      if (agent !== null && !(await start.agents(cwd)).some((known) => known.agent === agent)) return { outcome: 'invalid' };
      if (!await this.isStillThere(phoneId, one)) return { outcome: 'unavailable' };
      if (!this.isOpen(cwd)) {
        const previous = one.seen;
        if (previous?.handle !== seen) return { outcome: 'stale' };
        let opening = this.opening.get(cwd);
        if (!opening) {
          opening = (async () => {
            await start.prepare(cwd);
            // That took a moment, in which it may have been archived.
            if (!await this.isStillThere(phoneId, one)) throw new Error('No longer shared with this phone.');
            return start.open(cwd, agent, previous.chatId, () => this.mayUse(phoneId, workspaceId));
          })().finally(() => this.opening.delete(cwd));
          this.opening.set(cwd, opening);
        }
        if (!await opening) return { outcome: 'stale' };
      }
      await this.list(phoneId);
    } catch {
      return { outcome: 'unavailable' };
    }
    const chat = this.shownOf(phoneId, workspaceId);
    return chat && this.open(chat) && this.mayUse(phoneId, workspaceId) ? { outcome: 'accepted', chat: chat.handle } : { outcome: 'unavailable' };
  }

  private async choicesOf(phoneId: string, handle: string): Promise<PhoneChatChoices | null> {
    const bound = this.find(phoneId, handle);
    const { others } = this.options;
    if (!bound || !others || !this.isShown(bound)) return null;
    const agents = await this.options.start.agents(bound.cwd).catch(() => []);
    if (!await this.isStillThere(phoneId, bound) || !this.isShown(bound)) return null;
    const earlier = others.list(bound.cwd).filter(({ id }) => id !== bound.chatId).sort((a, b) => b.at - a.at).slice(0, MAX_EARLIER);
    return {
      agents: agents.map(({ agent, name, suggested }) => ({ agent, name, ...(suggested ? { suggested } : {}) })),
      earlier: earlier.map(({ id, title, agent, at, state }) => {
        const known = bound.earlier.get(id) ?? randomUUID();
        bound.earlier.set(id, known);
        return { earlier: known, title: short(title), agent, at, ...(state ? { state } : {}) };
      }),
    };
  }

  /** Starts, opens or adds something from the chat that the phone shows. */
  private async beside(
    phoneId: string, handle: string,
    act: (others: NonNullable<ChatsOptions['others']>, bound: Bound, mayStill: () => boolean) => Promise<ReplyOutcome>,
  ): Promise<PhoneOpened> {
    const bound = this.find(phoneId, handle);
    const { others, start } = this.options;
    if (!bound || !others) return { outcome: 'unavailable' };
    if (!this.isShown(bound)) return { outcome: 'stale' };
    try {
      await start.prepare(bound.cwd);
      if (!await this.isStillThere(phoneId, bound)) return { outcome: 'unavailable' };
      const outcome = await act(others, bound, () => this.mayUse(phoneId, bound.workspaceId));
      if (outcome !== 'accepted') return { outcome };
      // An agent that was added is in the same chat.
      if (this.isShown(bound)) return { outcome, chat: bound.handle };
      await this.list(phoneId);
    } catch {
      return { outcome: 'unavailable' };
    }
    const now = this.shownOf(phoneId, bound.workspaceId);
    return now && this.open(now) && this.mayUse(phoneId, bound.workspaceId) ? { outcome: 'accepted', chat: now.handle } : { outcome: 'unavailable' };
  }

  private leave({ cwd, chatId, leaving }: Bound, { room }: OpenRoom, id: string): ReplyOutcome {
    const { others } = this.options;
    const staying = room.participants.filter((agent) => agent.status !== 'ended' && !leaving.has(agent.id));
    if (!others || !staying.some((agent) => agent.id === id)) return 'unavailable';
    if (staying.length === 1) return 'invalid';
    leaving.add(id);
    // One that is at work is stopped first. The chat shows when it has left.
    void others.leave(cwd, chatId, id).catch(() => { leaving.delete(id); });
    return 'accepted';
  }

  /** What the phone was told about is still that workspace, in use, and the phone may still use it. */
  private async isStillThere(phoneId: string, { workspaceId, cwd }: Pick<Closed, 'workspaceId' | 'cwd'>): Promise<boolean> {
    if (!this.mayUse(phoneId, workspaceId)) return false;
    const now = await this.options.workspace(workspaceId).catch(() => null);
    return now?.cwd === cwd && this.mayUse(phoneId, workspaceId);
  }

  private isOpen(cwd: string): boolean {
    return Boolean(this.options.chats.get(cwd)?.room?.participants.some(({ status }) => status !== 'ended'));
  }

  private findClosed(phoneId: string, handle: string): Closed | undefined {
    const one = this.closed.get(phoneId)?.find((known) => known.handle === handle);
    return one && this.mayUse(phoneId, one.workspaceId) ? one : undefined;
  }

  private card(phoneId: string, bound: Bound, chat: OpenRoom): PhoneChatCard {
    const { handle, place, name } = bound;
    const question = questionOf(chat);
    const permission = this.options.mayApprove(phoneId) ? permissionOf(chat, this.options.permissionHeading)?.shown ?? undefined : undefined;
    const state = stateOf(chat, question ?? permission);
    const last = messagesOf(chat).messages.at(-1);
    const words = last ? wordsOf(last.text, last.files) : '';
    const preview = {
      asks: () => question?.message ?? permission!.heading,
      computer: () => 'Something waits for you on the computer',
      working: () => doingIn(chat) ?? 'Working',
      waiting: () => this.options.lastQuestion(last?.text ?? '') ?? words,
      free: () => words,
    }[state]();
    const agents = chat.room.participants.filter(({ status }) => status !== 'ended');
    return {
      chat: handle, place, workspaceName: name, ...(this.isShown(bound) ? {} : { aside: true as const }), state, preview: short(preview), at: last?.at ?? 0,
      agents: agents.map(({ alias }) => alias), ...kindsOf(agents),
    };
  }

  /** Looks for the pictures that the newest replies name. An agent can name one that is not there. */
  private async lookUp(phoneId: string, { cwd }: Bound, chat: OpenRoom): Promise<PicturesThere> {
    const { files } = this.options;
    if (!files) return new Map();
    const pictures = picturesOf(chat, cwd, this.options.mayApprove(phoneId));
    const paths = messagesOf(chat).messages.reverse().flatMap(({ id }) => {
      const { shown = [], below = [] } = pictures.get(id) ?? {};
      return [...shown.map(({ path }) => path), ...below];
    });
    const found = await Promise.all([...new Set(paths)].slice(0, MAX_REPLY_PICTURES).map(async (path) => {
      const about = await files.about(cwd, path).catch(() => null);
      return about ? [[path, about] as const] : [];
    }));
    return new Map(found.flat());
  }

  private withPictures(phoneId: string, bound: Bound, chat: OpenRoom, messages: readonly PhoneMessage[], found: PicturesThere): PhoneMessage[] {
    const pictures = found.size ? picturesOf(chat, bound.cwd, this.options.mayApprove(phoneId)) : new Map<string, ReplyPictures>();
    const file = (path: string) => {
      const about = found.get(path);
      return about && { ...this.fileOf(bound, { path, name: path.split('/').pop()!, size: about.size }), at: about.at };
    };
    return messages.map((message) => {
      const { shown = [], below = [] } = pictures.get(message.id) ?? {};
      const inText = shown.flatMap(({ href, path }) => { const one = file(path); return one ? [{ href, file: one }] : []; });
      const files = [...message.files ?? [], ...below.flatMap((path) => file(path) ?? [])];
      return { ...message, ...(files.length ? { files } : {}), ...(inText.length ? { pictures: inText } : {}) };
    });
  }

  private whole(phoneId: string, bound: Bound, chat: OpenRoom, found: PicturesThere): PhoneChat {
    const question = questionOf(chat);
    const wanted = permissionOf(chat, this.options.permissionHeading);
    const mayApprove = this.options.mayApprove(phoneId);
    const doing = doingIn(chat);
    const people: PhoneAgent[] = chat.room.participants.filter(({ status }) => status !== 'ended')
      .map((agent) => ({ id: agent.id, name: agent.alias, kind: agent.agent ?? '', settings: settingsOf(agent, bound.problems), ...(bound.leaving.has(agent.id) ? { leaving: true as const } : {}) }));
    const to = readerOf(chat);
    const { messages, earlier } = messagesOf(chat, (file) => this.fileOf(bound, file));
    const said = { messages: this.withPictures(phoneId, bound, chat, messages, found), earlier };
    const notices = noticesOf(chat, messages);
    return {
      ...this.card(phoneId, bound, chat), people, ...(to ? { to } : {}), ...(this.options.others ? { others: true as const, draftKey: createHash('sha256').update(JSON.stringify([bound.place, bound.chatId])).digest('hex').slice(0, 32) } : {}), ...(mayApprove ? { mayApprove } : {}), ...(this.options.files ? { files: true as const } : {}), ...said, work: workOf(chat, bound.cwd, said.messages), ...(notices.length ? { notices } : {}), ...(this.options.chats.line ? { line: true as const } : {}), ...(doing ? { doing } : {}), ...(question ? { question } : {}),
      ...(!wanted ? {} : !mayApprove ? { held: 'off' as const } : wanted.shown ? { permission: wanted.shown } : { held: 'long' as const }),
      queued: (chat.queue ?? []).map(({ id, text, files, targetParticipantIds: to }): PhoneQueued => ({
        id, text: short(wordsOf(text, files)), ...(text.length <= MAX_REPLY_CHARS ? { whole: text } : {}), ...(chat.queueHold === id ? { held: true as const } : {}),
        ...(to?.length ? { to: to.flatMap((one) => chat.room.participants.find((agent) => agent.id === one)?.alias ?? []) } : {}),
      })),
      ...(chat.queuePaused && chat.queue?.length ? { queuePaused: true as const } : {}),
      canStop: chat.room.participants.some(({ status, turnId }) => status === 'working' && turnId !== undefined),
    };
  }

  /** Everything a phone changes goes through here once: with the same id it gets the same outcome, and nothing happens again. */
  private do<T extends { chat: string; requestId: string }>(
    phoneId: string, ask: string, parsed: { success: true; data: T } | { success: false }, act: (bound: Bound, chat: OpenRoom, input: T) => ReplyOutcome,
  ): { outcome: ReplyOutcome } {
    if (!parsed.success) return { outcome: 'invalid' };
    const bound = this.find(phoneId, parsed.data.chat);
    if (!bound) return { outcome: 'unavailable' };
    const what = JSON.stringify([ask, parsed.data]);
    const known = bound.done.get(parsed.data.requestId);
    if (known) return { outcome: known.what === what ? known.outcome : 'invalid' };
    const chat = this.open(bound);
    if (!chat) return { outcome: 'unavailable' };
    let outcome: ReplyOutcome;
    try {
      outcome = act(bound, chat, parsed.data);
    } catch (error) {
      outcome = (error as { status?: unknown }).status === 400 ? 'invalid' : 'unavailable';
    }
    // Only what was done is remembered. After anything else the person may try the same again.
    if (outcome === 'accepted') {
      bound.done.set(parsed.data.requestId, { what, outcome });
      if (bound.done.size > MAX_DONE) bound.done.delete(bound.done.keys().next().value!);
    }
    return { outcome };
  }

  /** What this phone calls a file. It is remembered, so the phone can ask for it. */
  private fileOf({ place, files }: Bound, file: ChatFile | (FileHere & { readonly name: string; readonly size: number })): PhoneFile {
    const here: FileHere = file.id !== undefined ? { id: file.id, name: file.name } : { path: (file as { path: string }).path };
    const handle = createHash('sha256').update(JSON.stringify([place, here])).digest('hex').slice(0, 32);
    files.delete(handle);
    files.set(handle, here);
    if (files.size > MAX_FILES) files.delete(files.keys().next().value!);
    return { file: handle, name: file.name, size: file.size, ...(this.options.files?.typeOf(file.name, 'picture' in file ? file.picture : undefined) ?? { kind: 'download' }) };
  }

  private async artifactsOf(phoneId: string, handle: string): Promise<PhoneArtifacts | null> {
    const bound = this.find(phoneId, handle);
    const { files } = this.options;
    if (!bound || !files || !this.open(bound)) return null;
    const { artifacts, more } = await files.list(bound.cwd);
    if (!await this.isStillThere(phoneId, bound)) return null;
    return {
      artifacts: artifacts.map(({ path, name, title, excerpt, size, at, partOf }) => ({
        ...this.fileOf(bound, { path, name, size }), path, title, at, ...(excerpt ? { about: short(excerpt) } : {}), ...(partOf ? { partOf } : {}),
      })),
      ...(more ? { more: true as const } : {}),
    };
  }

  private async pieceOf(phoneId: string, { chat, file, from }: z.infer<typeof inputs.piece>): Promise<PhonePiece | null> {
    const bound = this.find(phoneId, chat);
    const here = bound?.files.get(file);
    if (!bound || !here || !this.options.files) return null;
    const read = await this.options.files.read(bound.cwd, here, from, PIECE_BYTES).catch(() => null);
    if (!read || !await this.isStillThere(phoneId, bound)) return null;
    return { data: Buffer.from(read.bytes).toString('base64'), from, size: read.size, version: read.version };
  }

  private async attach(phoneId: string, { chat, upload: id, name, size, from, data }: z.infer<typeof inputs.attach>): Promise<PhoneAttached> {
    const bound = this.find(phoneId, chat);
    const { files } = this.options;
    if (!bound || !files) return { outcome: 'unavailable' };
    const { uploads } = bound;
    const now = Date.now();
    for (const [key, { at }] of uploads) if (now - at > UPLOAD_WAITS_MS) uploads.delete(key);
    let upload = uploads.get(id);
    if (upload && (upload.name !== name || upload.size !== size)) return { outcome: 'invalid' };
    if (!upload) {
      // The computer does not have the start of it any more.
      if (from > 0) return { outcome: 'unavailable' };
      // One that is still coming in is not dropped for a new one.
      const done = [...uploads].find(([, { saved }]) => saved)?.[0];
      if (uploads.size >= MAX_UPLOADS && !done) return { outcome: 'unavailable' };
      if (uploads.size >= MAX_UPLOADS) uploads.delete(done!);
      upload = { name, size, bytes: new Uint8Array(size), received: 0, at: now };
      uploads.set(id, upload);
    }
    upload.at = now;
    if (upload.saved) return upload.saved;
    if (from === upload.received) {
      const piece = Buffer.from(data, 'base64');
      if (from + piece.length > size) return { outcome: 'invalid' };
      upload.bytes.set(piece, from);
      upload.received += piece.length;
    }
    if (upload.received < size) return { outcome: 'accepted', next: upload.received };
    const { bytes } = upload;
    upload.saved = (async (): Promise<PhoneAttached> => {
      if (!await this.isStillThere(phoneId, bound)) return { outcome: 'unavailable' };
      return { outcome: 'accepted', next: size, file: this.fileOf(bound, await files.save(bound.cwd, name, bytes)) };
    })().catch((): PhoneAttached => ({ outcome: 'unavailable' })).then((result) => {
      // The bytes are in the workspace now, or the phone starts again.
      if (result.outcome === 'accepted') uploads.set(id, { name, size, bytes: new Uint8Array(), received: size, at: now, saved: Promise.resolve(result) });
      else uploads.delete(id);
      return result;
    });
    return upload.saved;
  }

  private say({ cwd, chatId, leaving, files: known }: Bound, chat: OpenRoom, { text, after, requestId: id, to: chosen, files: wanted = [] }: z.infer<typeof inputs.say>): ReplyOutcome {
    const { chats } = this.options;
    const busy = isBusy(chat.room);
    const last = lastOfAgent(chat);
    // The person answers what they saw. While an agent works there is always something newer, and what they write waits.
    if (!busy && (last?.entryId ?? null) !== after) return 'stale';
    // It goes to the agent they read last, unless they name one themselves.
    if (chosen !== undefined && (leaving.has(chosen) || !chat.room.participants.some((agent) => agent.id === chosen && agent.status !== 'ended'))) return 'unavailable';
    const to = chosen ?? (text.includes('@') ? undefined : readerOf(chat));
    const files = wanted.flatMap((handle) => {
      const here = known.get(handle);
      return here?.id !== undefined ? [{ id: here.id, name: here.name }] : [];
    });
    if (files.length < wanted.length) return 'invalid';
    const options = to || files.length ? { ...(to ? { targetParticipantIds: [to] } : {}), ...(files.length ? { files } : {}) } : undefined;
    try {
      if (busy) chats.enqueue(cwd, chatId, id, text, options);
      else chats.send(cwd, chatId, text, options);
    } catch (error) {
      // It is in line, though something after that failed. Saying it did not arrive would make the person send it twice.
      if (!chats.get(cwd, chatId)?.queue?.some((queued) => queued.id === id)) throw error;
    }
    return 'accepted';
  }

  private line({ cwd, chatId }: Bound, chat: OpenRoom, { queued, act, from, text }: z.infer<typeof inputs.line>): ReplyOutcome {
    const { line } = this.options.chats;
    if (!line) return 'unavailable';
    const item = chat.queue?.find(({ id }) => id === queued);
    // It went already, or it was changed on the computer.
    if (item?.text !== from) return 'stale';
    if (chat.queueHold === queued) return 'unavailable';
    if (act === 'edit') {
      if (!text!.trim() && !item.files?.length) return 'invalid';
      line.edit(cwd, chatId, queued, text!);
    } else if (act === 'remove') line.remove(cwd, chatId, queued);
    // Stopping the agent takes a moment. When it does not work, the message is still in line.
    else void line.now(cwd, chatId, queued).catch(() => undefined);
    return 'accepted';
  }

  private answer({ cwd, chatId }: Bound, chat: OpenRoom, question: string, content: Record<string, unknown> | null): ReplyOutcome {
    if (questionOf(chat)?.id !== question) return 'stale';
    this.options.chats.answerQuestion(cwd, chatId, question, content ? 'accept' : 'decline', content ?? undefined);
    return 'accepted';
  }

  private permit(phoneId: string, { cwd, chatId }: Bound, chat: OpenRoom, permission: string, allow: boolean): ReplyOutcome {
    if (!this.options.mayApprove(phoneId)) return 'unavailable';
    const wanted = permissionOf(chat, this.options.permissionHeading);
    if (!wanted?.shown || wanted.shown.id !== permission) return 'stale';
    if (allow && !wanted.shown.allow) return 'invalid';
    this.options.chats.answerPermission(cwd, chatId, wanted.requestId, allow ? 'allow' : 'deny');
    return 'accepted';
  }

  private set(phoneId: string, { cwd, chatId, problems }: Bound, chat: OpenRoom, { agent: id, kind, from, to }: z.infer<typeof inputs.set>): ReplyOutcome {
    const agent = chat.room.participants.find((one) => one.id === id && one.status !== 'ended');
    const setting = agent && settingsOf(agent, problems).find((one) => one.kind === kind);
    if (!setting) return 'unavailable';
    if ((setting.next ?? setting.current) !== from) return 'stale';
    const choice = setting.choices.find(({ value }) => value === to);
    if (!choice) return 'invalid';
    if (!setting.canChange || (choice.needs && !this.options.mayApprove(phoneId))) return 'unavailable';
    if (to === from) return 'accepted';
    const key = `${id} ${kind}`;
    problems.delete(key);
    this.options.chats.set(cwd, chatId, id, kind, to)
      .catch(() => { problems.set(key, { value: to, text: `Couldn’t switch to ${choice.label}.` }); });
    return 'accepted';
  }

  /** The window on this computer shows this chat, and not another one of the workspace. */
  private isShown(bound: Bound): boolean {
    return this.open(bound) !== undefined && this.options.chats.get(bound.cwd)?.id === bound.chatId;
  }

  private shownOf(phoneId: string, workspaceId: string): Bound | undefined {
    return this.bound.get(phoneId)?.find((one) => one.workspaceId === workspaceId && this.isShown(one));
  }

  /** The chat while it is open and an agent is there, also when the window shows another one. */
  private open({ cwd, chatId }: Bound): OpenRoom | undefined {
    const chat = this.options.chats.get(cwd, chatId);
    return chat?.id === chatId && chat.room?.participants.some(({ status }) => status !== 'ended') ? chat as OpenRoom : undefined;
  }

  private find(phoneId: string, handle: string): Bound | undefined {
    const bound = this.bound.get(phoneId)?.find((one) => one.handle === handle);
    return bound && this.mayUse(phoneId, bound.workspaceId) ? bound : undefined;
  }

  private mayUse(phoneId: string, workspaceId: string): boolean {
    const granted = this.options.workspacesOf(phoneId);
    return granted === 'all' || granted.includes(workspaceId);
  }
}
