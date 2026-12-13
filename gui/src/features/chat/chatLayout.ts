import { useSyncExternalStore } from 'react';

/**
 * How the chat sits with the other parts of a workspace. The chat is the centre of the
 * screen and takes most of it. Plan, Changes, Documents and the rest open as a narrower
 * panel beside it when asked for, and closing the panel gives the chat the whole width
 * back. Two choices belong to the user and are remembered: how much of the width the chat
 * keeps while a panel is open, and whether the chat is hidden for now.
 */
const STORAGE_KEY = 'contextspace_chat_layout_v1';

export const CHAT_LAYOUT = {
  defaultPercent: 50,
  minPercent: 25,
  maxPercent: 75,
  /** Below this width there is no room for a usable chat and a panel side by side, so the panel gets the screen. */
  besideMinPx: 1000,
  /** The least width the panel (the Board) keeps beside the chat, so the chat cannot be dragged over it. */
  panelMinPx: 360,
  /** What sits beside the two panes in the same row: the workspace rail (compact, 44 px) and the divider. */
  edgePx: 52,
} as const;

export interface ChatLayoutState {
  /** Hidden by the user: the other parts take the whole width. */
  hidden: boolean;
  /** The chat's share of the width while a panel is open beside it, in percent. */
  percent: number;
}

export const clampChatPercent = (percent: number): number =>
  Number.isFinite(percent) ? Math.max(CHAT_LAYOUT.minPercent, Math.min(CHAT_LAYOUT.maxPercent, Math.round(percent))) : CHAT_LAYOUT.defaultPercent;

const DEFAULT_STATE: ChatLayoutState = { hidden: false, percent: CHAT_LAYOUT.defaultPercent };

function load(): ChatLayoutState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATE;
    const parsed = JSON.parse(raw) as Partial<ChatLayoutState> | null;
    return {
      hidden: parsed?.hidden === true,
      percent: typeof parsed?.percent === 'number' ? clampChatPercent(parsed.percent) : CHAT_LAYOUT.defaultPercent,
    };
  } catch {
    return DEFAULT_STATE;
  }
}

let saved: ChatLayoutState = load();
/**
 * Review asked for the whole width for as long as it is open. Never saved: closing Review, another workspace or a reload give the chat back
 * as the person had it. It reads as `hidden`, so every part of the page treats the chat as hidden meanwhile.
 */
let reviewFull = false;
let current: ChatLayoutState = { ...saved };
const listeners = new Set<() => void>();

function publish() {
  const next = { hidden: saved.hidden || reviewFull, percent: saved.percent };
  if (next.hidden === current.hidden && next.percent === current.percent) return;
  current = next;
  for (const listener of listeners) listener();
}

function update(next: ChatLayoutState) {
  if (next.hidden === saved.hidden && next.percent === saved.percent) return;
  saved = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(saved)); } catch { /* Storage can be unavailable. */ }
  publish();
}

export const chatLayout = {
  get: () => current,
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  /** Showing the chat also ends Review's whole-width choice; hiding it is the person's own, saved choice. */
  setHidden: (hidden: boolean) => { if (!hidden) reviewFull = false; update({ ...saved, hidden }); publish(); },
  toggleHidden: () => chatLayout.setHidden(!current.hidden),
  setPercent: (percent: number) => update({ ...saved, percent: clampChatPercent(percent) }),
  /** Review's "Full width": for this open Review only, not remembered. */
  setReviewFull: (full: boolean) => { reviewFull = full; publish(); },
};

export function useChatLayout(): ChatLayoutState {
  return useSyncExternalStore(chatLayout.subscribe, chatLayout.get, () => DEFAULT_STATE);
}

/** Whether a panel can open beside the chat in a page this wide. */
export function hasRoomBeside(widthPx: number): boolean {
  return widthPx >= CHAT_LAYOUT.besideMinPx;
}

/**
 * The chat's share that really fits a body this wide: the saved share, held back so the panel, the divider and the
 * workspace rail always stay on screen. The saved share itself is not changed, so a wider window gives it back.
 */
export function fittingChatPercent(percent: number, bodyPx: number): number {
  if (!(bodyPx > 0)) return clampChatPercent(percent);
  const room = Math.floor(((bodyPx - CHAT_LAYOUT.panelMinPx - CHAT_LAYOUT.edgePx) / bodyPx) * 100);
  return Math.max(CHAT_LAYOUT.minPercent, Math.min(clampChatPercent(percent), room));
}

/**
 * How the Review panel and the chat share the screen: `beside` (side by side), `hidden` (the person gave Review the whole width, one
 * button brings the chat back) or `apart` (no room for two, so one shows at a time and one button switches).
 */
export type ReviewChatPlacement = 'beside' | 'hidden' | 'apart';

export function reviewChatPlacement(roomBeside: boolean, hidden: boolean): ReviewChatPlacement {
  return !roomBeside ? 'apart' : hidden ? 'hidden' : 'beside';
}

export type WorkspaceViewMode = 'board' | 'split' | 'terminal';

/** Which mode in the top view-mode bar matches the view on screen. */
export function workspaceViewMode(
  subTab: string,
  { roomBeside, chatHidden, chatCovered }: { roomBeside: boolean; chatHidden: boolean; chatCovered: boolean },
): WorkspaceViewMode | null {
  if (subTab === 'chat') return chatCovered ? null : 'terminal';
  if (subTab === 'board') return !roomBeside || chatHidden ? 'board' : 'split';
  return null;
}
