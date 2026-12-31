/**
 * @module shared/phone-turns
 * What a phone sees of a chat, and what it can say back. Which chat, which agent and which folder stay on this computer.
 */

export type TurnCard =
  /** Something that is only answered at the computer. */
  | { readonly kind: 'desktop'; readonly reason: 'permission' | 'question' | 'sign-in' | 'handover' }
  | { readonly kind: 'reply' | 'finished'; readonly agent: string; readonly preview: string; readonly at: number; readonly turn: string };

export interface TurnItem {
  /** Made up for this phone. It says nothing about the workspace. */
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly card: TurnCard;
}

export interface TurnList {
  readonly items: readonly TurnItem[];
  readonly sharedWorkspaces: readonly string[];
}

/** `unknown`: it may or may not have arrived, so it must not be sent again by itself. */
export type ReplyOutcome = 'accepted' | 'unknown' | 'stale' | 'invalid' | 'unavailable';

export const MAX_REPLY_CHARS = 4000;
