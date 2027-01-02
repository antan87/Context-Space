/**
 * @module shared/phone-chats
 * What a phone can see and do in a chat: start one, read along, write at any moment, answer a question card and stop the agent.
 *
 * | Ask       | With                                         | Answer          |
 * |-----------|----------------------------------------------|-----------------|
 * | `chats`   |                                              | `PhoneChatList` |
 * | `chat`    | `{ chat }`                                   | `PhoneChat`, or null when it is not open any more |
 * | `say`     | `{ chat, requestId, text, after, to?, files? }` | `{ outcome }` |
 * | `answer`  | `{ chat, requestId, question, content }`     | `{ outcome }`   |
 * | `permit`  | `{ chat, requestId, permission, allow }`     | `{ outcome }`   |
 * | `set`     | `{ chat, requestId, agent, kind, from, to }` | `{ outcome }`   |
 * | `stop`    | `{ chat, requestId }`                        | `{ outcome }`   |
 * | `resume`  | `{ chat, requestId }`                        | `{ outcome }`   |
 * | `happened`| `{ chat, requestId }`                        | `{ outcome }`   |
 * | `closed`  | `{ workspace }`                              | `PhoneClosedChat`, or null when there is one open or it is not shared |
 * | `open`    | `{ workspace, seen, agent, requestId }`      | `PhoneOpened`   |
 * | `choices` | `{ chat }`                                   | `PhoneChatChoices`, or null when it is not open any more |
 * | `another` | `{ chat, agent, requestId }`                 | `PhoneOpened`   |
 * | `earlier` | `{ chat, earlier, requestId }`               | `PhoneOpened`   |
 * | `join`    | `{ chat, agent, requestId }`                 | `PhoneOpened`   |
 * | `leave`   | `{ chat, agent, requestId }`                 | `{ outcome }`   |
 * | `usage`   | `{ check? }`                                 | `PhoneUsage`    |
 * | `artifacts`| `{ chat }`                                  | `PhoneArtifacts`, or null when it is not open any more |
 * | `piece`   | `{ chat, file, from }`                       | `PhonePiece`, or null when the file is gone or too large |
 * | `ring`    | `{ target }`                                 | `{ on }`, or null when this computer cannot ring |
 * | `steps`   | `{ chat, work }`                             | `PhoneSteps`, or null when they are gone |
 * | `line`    | `{ chat, requestId, queued, act, from, text? }` | `{ outcome }` |
 * | `attach`  | `{ chat, upload, name, size, from, data }`   | `PhoneAttached` |
 *
 * `after` is the id of the last message of an agent that the person saw, or null. When an agent that is done said something
 * since, the outcome is `stale` and nothing is sent. `content` has an answer per field key, or is null to skip the question.
 * `resume` lets what is `queued` go on after a stop. `happened` is for a phone that lost the connection after any of these;
 * they are also safe to send again with the same `requestId`. When `happened` says `unknown`, it was not done: the phone may
 * send exactly the same again. For `open`, `agent` is null to go on with the last chat. It never makes a second one: when a
 * chat is open already, the phone gets that one, and the same `requestId` gets the same answer. `seen` is from `closed`: when
 * the last chat is another one by now, the outcome is `stale` and nothing starts.
 *
 * `set` changes a setting of one agent. `from` is what the phone showed (`next`, else `current`); when that changed, the
 * outcome is `stale`. `accepted` means that the agent is asked: only `current` says what it uses, and `problem` that it did
 * not work. A choice with `needs` is refused for a phone that may not approve, and the phone is unlocked for it first. The
 * app does not send it again by itself.
 *
 * Only with `others` in the chat: `another` starts a new chat while this one is open, and `earlier` goes back to one from
 * `choices`. The computer's window shows that chat then too, and the agents of this one go on. `chat` is the one the person
 * saw: when the window shows another by now, the outcome is `stale`. `join` adds an agent, `leave` takes the one with this id
 * from `people` out, also while it works. The last one cannot leave. What starts this way asks before it changes files, also
 * an agent that had more freedom before: `set` gives it more. For `another`, `earlier` and `join` the same `requestId` gets
 * the same answer. `happened` does not know them; the phone sends exactly the same again.
 *
 * Only with `ring` in the list: with a `RingTarget` this phone is rung when an agent waits and nobody looked, and with
 * `target: null` no more. Send it again when the token changes. A phone that pairs again has it off.
 *
 * Only with `work` in the chat: `steps` is what an agent did in one of those.
 *
 * Only with `line` in the chat: `line` changes a message in `queued`. `act` is `edit` (to `text`), `remove`, or `now`, which
 * stops the agent and sends it. `from` is the `whole` the phone showed: when the message is another one by now, or it went
 * already, the outcome is `stale`.
 *
 * Only with `usage` in the list: `usage` answers at once with what is known. With `check` the accounts are asked, which can take
 * more than 20 seconds. The app does that when the person asks for it, never by itself on a timer. Within five minutes the
 * answer is what is known.
 *
 * Only with `files` in the chat: `artifacts` is what was written for this work. `piece` reads any `PhoneFile`, from a byte on;
 * go on from `from` plus the length until `size`, and start again when `version` is another one. `attach` sends a file in
 * pieces of at most `MAX_ATTACH_PIECE` bytes, one after the other. `upload` is made up by the phone, once per file. The answer
 * says where to go on (`next`), also after a piece that arrived twice, and has `file` when it is all there. `say` takes up to
 * `MAX_SAY_FILES` of those, and may then have no text. It is `invalid` when one of them is gone: attach it again.
 */

import type { ReplyOutcome } from './phone-turns.js';

/**
 * `waiting`: an agent is done and it is the person's turn. `asks`: a question card, or a permission this phone may give,
 * holds the agent. `computer`: only the computer can go on. `free`: nothing was said yet, or nobody waits.
 */
export type PhoneChatState = 'waiting' | 'asks' | 'computer' | 'working' | 'free';

export interface PhoneChatCard {
  /** Made up for this phone. It says nothing about the workspace. */
  readonly chat: string;
  /** The same for this phone and this workspace, also after a restart. Two workspaces with one name have their own. */
  readonly place: string;
  readonly workspaceName: string;
  /** What this chat is about. Only when more chats of this workspace are in the list. */
  readonly title?: string;
  /** The window on the computer shows another chat of this workspace. `choices`, `another`, `earlier` and `join` do not work here. */
  readonly aside?: true;
  readonly state: PhoneChatState;
  readonly agents: readonly string[];
  /** Which program each of `agents` is, such as `claude`, for its logo. Not there: an older computer. */
  readonly kinds?: readonly string[];
  /** One or two lines: the question, or the last words. */
  readonly preview: string;
  readonly at: number;
}

/** A file that `piece` can read. */
export interface PhoneFile {
  /** Made up for this phone. The same for the same file, also after a restart. */
  readonly file: string;
  readonly name: string;
  readonly size: number;
  readonly kind: 'markdown' | 'html' | 'text' | 'image' | 'video' | 'pdf' | 'download';
  /** Such as `image/png`. */
  readonly mime?: string;
  /** When it was changed last. Only for a file that can change: another time means it has to be read again. */
  readonly at?: number;
}

export interface PhoneArtifact extends PhoneFile {
  /** In the workspace, with `/`. A page or a document names its pictures from here. */
  readonly path: string;
  readonly title: string;
  /** Its first words. */
  readonly about?: string;
  readonly at: number;
  /**
   * It is only a part of the artifact with this `path`, or, when no artifact has it, of the app or series of pictures in
   * that folder. The list shows one row for all of those.
   */
  readonly partOf?: string;
}

export interface PhoneArtifacts {
  /** The newest first, and after them the ones that are a part of something. */
  readonly artifacts: readonly PhoneArtifact[];
  /** There are older ones on the computer. */
  readonly more?: true;
}

export interface PhonePiece {
  /** Base64. */
  readonly data: string;
  readonly from: number;
  readonly size: number;
  /** Another one: the file changed, so earlier pieces do not fit. */
  readonly version: string;
}

/** Base64 of this fits in one message to the computer. */
export const MAX_ATTACH_PIECE = 40 * 1024;
export const MAX_ATTACH_BYTES = 10 * 1024 * 1024;
export const MAX_SAY_FILES = 10;

export interface PhoneAttached {
  /** `invalid`: it is empty or too large, or it is not what was announced. `unavailable`: start again. */
  readonly outcome: ReplyOutcome;
  readonly next?: number;
  readonly file?: PhoneFile;
}

export interface PhoneUsageWindow {
  /** Such as "Weekly limit". */
  readonly label: string;
  /** Null: the account only said that it is `reached`, or nearly. */
  readonly usedPercent: number | null;
  readonly resetsAt: number | null;
  readonly status: 'ok' | 'warning' | 'reached';
}

export interface PhoneAccountUsage {
  /** Which program, such as `claude`. */
  readonly agent: string;
  readonly name: string;
  /** False: this one never tells. */
  readonly reported: boolean;
  readonly windows: readonly PhoneUsageWindow[];
  /** When these numbers were true. */
  readonly at?: number;
  /** Why the last check did not work, for the person. */
  readonly problem?: string;
}

export interface PhoneUsage {
  readonly accounts: readonly PhoneAccountUsage[];
}

export interface PhoneChatList {
  /** Whether this phone is rung when an agent waits. Not there: this computer cannot ring. */
  readonly ring?: { readonly on: boolean };
  /** `usage` works. Not there: an older computer. */
  readonly usage?: true;
  /** `waits` and `decide` work, see phone-waits.ts. Not there: an older computer. */
  readonly waits?: true;
  readonly chats: readonly PhoneChatCard[];
  readonly sharedWorkspaces: readonly string[];
  /** Shared workspaces that show no open chat. Another chat of one can still be in `chats`. */
  readonly closed: readonly { readonly workspace: string; readonly workspaceName: string }[];
}

/** What can be started in a workspace without an open chat. */
export interface PhoneClosedChat {
  readonly workspace: string;
  readonly workspaceName: string;
  /** Stands for the last chat, also when there is none. */
  readonly seen: string;
  /** Installed on the computer. */
  readonly agents: readonly PhoneInstalledAgent[];
  /** The chat that was there last. */
  readonly last?: { readonly agents: readonly string[]; readonly kinds?: readonly string[]; readonly preview: string; readonly at: number };
}

export interface PhoneMessage {
  readonly id: string;
  /** The agent's name. Null: the person wrote it. */
  readonly from: string | null;
  /** Which program wrote it, such as `claude`, also when that agent left. */
  readonly kind?: string;
  /** The model it used, such as "Opus 5.6". */
  readonly model?: string;
  /** Markdown. Can be empty when there are `files`. */
  readonly text: string;
  readonly files?: readonly PhoneFile[];
  /** The pictures that `text` shows, by what it calls them. One that is not here cannot be shown on the phone. */
  readonly pictures?: readonly { readonly href: string; readonly file: PhoneFile }[];
  readonly at: number;
  /** The rest is on the computer. */
  readonly cut?: true;
}

export interface PhoneQuestionField {
  readonly key: string;
  readonly kind: 'choice' | 'multi-choice' | 'text' | 'number' | 'integer' | 'boolean';
  readonly title?: string;
  readonly description?: string;
  readonly required: boolean;
  /** This text is the person's own answer to the choice with this key. */
  readonly otherFor?: string;
  readonly choices?: readonly { readonly value: string; readonly label: string; readonly description?: string }[];
}

export interface PhoneQuestion {
  readonly id: string;
  readonly from: string;
  readonly message: string;
  readonly fields: readonly PhoneQuestionField[];
}

/** What an agent may only do after a yes. The phone shows all of it, or it is not here. */
export interface PhonePermission {
  /** Stands for exactly this text. Another command never has the same one. */
  readonly id: string;
  /** Such as "Claude asks to run a command". */
  readonly heading: string;
  readonly detail?: string;
  readonly command?: string;
  /** What a yes counts for: this once, or the rest of the agent's answer. Not there: it can only be refused. */
  readonly allow?: 'once' | 'turn';
}

export type PhoneSettingKind = 'model' | 'effort' | 'mode';

export interface PhoneSettingChoice {
  readonly value: string;
  readonly label: string;
  /** What it means, in a few words. */
  readonly about?: string;
  /** The agent asks less than now: only for a phone that may approve, after unlocking it. */
  readonly needs?: 'approval';
  /** The agent no longer asks for anything. Shown as a warning. */
  readonly full?: true;
}

export interface PhoneSetting {
  /** `mode` is what the agent may do without asking. */
  readonly kind: PhoneSettingKind;
  /** What the agent itself says it uses. */
  readonly current: string;
  /** Chosen while it worked. It counts from its next answer. */
  readonly next?: string;
  readonly choices: readonly PhoneSettingChoice[];
  /** Model and effort only change while the agent is not at work. */
  readonly canChange: boolean;
  /** The last change from this phone did not work. */
  readonly problem?: string;
}

export interface PhoneAgent {
  /** The same as long as the agent is in the chat. */
  readonly id: string;
  readonly name: string;
  /** Which program it is, such as `claude`. */
  readonly kind: string;
  /** Only those that it offers, in this order: model, effort, mode. */
  readonly settings: readonly PhoneSetting[];
  /** It was asked to leave. */
  readonly leaving?: true;
}

/** What can be started, opened or added from a chat. */
export interface PhoneChatChoices {
  /** Installed on the computer. */
  readonly agents: readonly PhoneInstalledAgent[];
  /** The other chats of this workspace, the one used last first. */
  readonly earlier: readonly PhoneEarlierChat[];
}

export interface PhoneInstalledAgent {
  readonly agent: string;
  readonly name: string;
  readonly suggested?: true;
}

export interface PhoneEarlierChat {
  /** Made up for this phone, and good while the same chat is open. */
  readonly earlier: string;
  /** The first words the person wrote. */
  readonly title: string;
  /** The name of its agent. With more agents, one of them. */
  readonly agent: string;
  readonly at: number;
  /** Its agents are still there: at work, or waiting for the person. Not there: opening it starts them again. */
  readonly state?: 'working' | 'waiting';
}

/** Everything one agent did between two messages, in one line. */
/** Something the app itself said in the chat, such as that another agent took over. */
export interface PhoneNotice {
  readonly id: string;
  /** The message to show it under. Null: there is none. */
  readonly after: string | null;
  readonly text: string;
  readonly at: number;
}

export interface PhoneWork {
  /** The same while it grows. */
  readonly work: string;
  /** The message to show it under. Null: there is none. */
  readonly after: string | null;
  readonly from: string;
  readonly kind?: string;
  readonly steps: number;
  /** How many files it changed. */
  readonly changed: number;
  readonly failed?: number;
  /** The agent is still on it. */
  readonly going?: true;
  readonly seconds?: number;
}

export interface PhoneStep {
  readonly id: string;
  /** Such as `read`, `edit`, `search`, `execute` or `fetch`. */
  readonly tool?: string;
  /** What it was, such as the command. For a phone that may not approve only "Ran a command". */
  readonly title: string;
  /** What the agent says it is for. */
  readonly about?: string;
  readonly state: 'running' | 'done' | 'failed' | 'stopped';
  readonly seconds?: number;
  readonly tests?: { readonly passed: number; readonly failed: number };
}

export interface PhoneSteps {
  readonly steps: readonly PhoneStep[];
  /** There were more before these. */
  readonly more?: true;
  readonly changed: number;
  /** Their names, only for a phone that may approve. */
  readonly files?: readonly string[];
}

export interface PhoneQueued {
  readonly id: string;
  /** One or two lines. */
  readonly text: string;
  /** All of it, to change it. Not there: it is too long for that. */
  readonly whole?: string;
  /** The names of the agents it is for, when it is for certain ones. */
  readonly to?: readonly string[];
  /** Someone changes it on the computer now. */
  readonly held?: true;
}

export interface PhoneChat extends PhoneChatCard {
  /** Not there: an older computer. */
  readonly work?: readonly PhoneWork[];
  /** In the order they came. Not there: none, or an older computer. */
  readonly notices?: readonly PhoneNotice[];
  /** `line` works. Not there: an older computer. */
  readonly line?: true;
  /** The agents that are in the chat now. Not there: an older computer. */
  readonly people?: readonly PhoneAgent[];
  /** The id in `people` of who gets a message without `to` and without an @. */
  readonly to?: string;
  /**
   * The same for this phone and this chat, also after a restart and after another chat was open, so what the person has not
   * sent yet stays with it. It says nothing about the chat. There whenever `others` is.
   */
  readonly draftKey?: string;
  /** `choices`, `another`, `earlier`, `join` and `leave` work here. Not there: an older computer. */
  readonly others?: true;
  /** `artifacts`, `piece`, `attach` and `files` in `say` work here. Not there: an older computer. */
  readonly files?: true;
  /** This phone may approve, and so choose what `needs` it. */
  readonly mayApprove?: true;
  /** The newest last. */
  readonly messages: readonly PhoneMessage[];
  /** There are older ones on the computer. */
  readonly earlier: boolean;
  /** In a few plain words, without commands, paths or file names. */
  readonly doing?: string;
  /** Written while an agent worked. They go by themselves when it is done. */
  readonly queued: readonly PhoneQueued[];
  /** After a stop they wait for the person. */
  readonly queuePaused?: true;
  readonly question?: PhoneQuestion;
  readonly permission?: PhonePermission;
  /** A permission waits that this phone cannot give: approving is off for it, or the text is too long to show whole. */
  readonly held?: 'off' | 'long';
  readonly canStop: boolean;
}

export interface PhoneChatOutcome {
  readonly outcome: ReplyOutcome;
}

export interface PhoneOpened extends PhoneChatOutcome {
  /** With `accepted`: the chat, which may still be starting. */
  readonly chat?: string;
}
