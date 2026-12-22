import type { LucideIcon } from 'lucide-react';
import { Eye, Hand, Pencil, ShieldAlert } from 'lucide-react';
import {
  agentAccess,
  FULL_ACCESS_MODES,
  type ConversationModel,
  type RoomParticipantSnapshot,
} from '../../../../src/agent/conversation-types.js';

/** The tile of each agent's sign and the stripe of its replies. The colours are its own, so they stay the same in every palette. */
const LOOKS: Record<string, { tile: string; stripe: string }> = {
  claude: { tile: 'bg-agent-claude text-agent-claude-mark', stripe: 'border-l-agent-claude' },
  codex: { tile: 'bg-agent-codex text-agent-codex-mark', stripe: 'border-l-agent-codex' },
};
const PLAIN = { tile: 'bg-card text-foreground ring-1 ring-inset ring-border', stripe: 'border-l-border-hover' };

export function agentLook(agent: string): { tile: string; stripe: string } {
  return (Object.hasOwn(LOOKS, agent) ? LOOKS[agent] : undefined) ?? PLAIN;
}

export interface AccessLook {
  words: string;
  /** What it means, as a sentence about the agent. */
  detail: string;
  Icon: LucideIcon;
  tone: 'edits' | 'full' | 'quiet';
}

/** What an agent may do with files, in the words the chat uses everywhere. */
export function accessLook(mode: Pick<ConversationModel, 'current'>): AccessLook {
  if (FULL_ACCESS_MODES.has(mode.current)) {
    return { words: 'Full access', detail: 'Runs commands and changes files without asking you.', Icon: ShieldAlert, tone: 'full' };
  }
  switch (agentAccess(mode)) {
    case 'edits': return { words: 'Can edit', detail: 'Changes files without asking you.', Icon: Pencil, tone: 'edits' };
    case 'read-only': return { words: 'Read-only', detail: 'Reads and plans. It does not change files.', Icon: Eye, tone: 'quiet' };
    default: return { words: 'Asks first', detail: 'Asks you each time before it changes a file.', Icon: Hand, tone: 'quiet' };
  }
}

/** The mode a menu shows as chosen: the one set for the next answer, or the one in use. */
export function chosenMode(participant: Pick<RoomParticipantSnapshot, 'mode' | 'nextMode'>): string | undefined {
  return participant.nextMode ?? participant.mode?.current;
}

/** A mode can be chosen while the agent works; it then counts from the next answer. */
export function canChooseMode(status: RoomParticipantSnapshot['status']): boolean {
  return status === 'ready' || status === 'working' || status === 'stopping';
}

export function modeLabel(mode: ConversationModel, value: string | undefined): string {
  return mode.options.find((option) => option.value === value)?.label ?? value ?? mode.current;
}
