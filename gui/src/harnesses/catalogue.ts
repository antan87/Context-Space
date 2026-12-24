/**
 * @module harnesses/catalogue
 * How each harness looks and is named in the app, one entry each. Shared code asks this
 * catalogue and never compares against an agent id; a new id in src/shared/harness-ids.ts fails to
 * compile until it has an entry here. Tests check the entries against the backend
 * (src/harnesses/registry.ts, src/agent/acp/catalogue.ts).
 */
import type { ComponentType } from 'react';
import { BsOpenai } from 'react-icons/bs';
import { SiClaude, SiCursor, SiGithubcopilot } from 'react-icons/si';
import { Pi } from 'lucide-react';
import { HARNESS_IDS, type HarnessId } from '../../../src/shared/harness-ids.js';
import { AntigravityMark } from '../components/icons/AntigravityIcon.js';

export type { HarnessId };

export interface HarnessLook {
  /** Short name in running text and lists: "Claude", "Codex". */
  name: string;
  /** The product's full name, where the tool itself is meant: "Claude Code". */
  product: string;
  /** Other words people search with, and labels the API or authors carry ("agy", "openai"). */
  aliases: readonly string[];
  /** The program that starts it in a terminal (must match the registry's `binary`). */
  cli: string;
  Icon: ComponentType<{ className?: string }>;
  /** The icon is a full logo, drawn larger on its tile than a glyph. */
  logo?: boolean;
  /** Solid tile behind the icon in session lists. */
  tile: string;
  /** Status badge tone. */
  tone: 'warning' | 'success' | 'accent' | 'info';
  /** The filled tile of its sign in the chat. Its own colours, the same in every palette. */
  sign: string;
  /** The stripe beside its replies in the chat. */
  stripe: string;
  /** How its sign moves while it works in the chat. */
  working: 'turn' | 'breathe';
  /** It runs in the chat over ACP (must match src/agent/acp/catalogue.ts). */
  chat: boolean;
  /** Its past sessions are listed (must match `history` in src/harnesses/registry.ts). */
  history: boolean;
  /** The command that resumes a past session in a terminal (must match the registry's binary and resumeArgs). */
  resumeCommand: (sessionId: string) => string;
  /** How detection reports it: Copilot is a gh extension, so a found command counts. */
  detectedBy?: 'command';
  /** Until detection answers, offer it (Antigravity is the default harness). */
  assumeInstalled?: boolean;
  /** Its own app next to the CLI, when one can open its sessions or the workspace. */
  app?: { name: string; targetId: string; opensSessions?: boolean };
}

/** The chat's look for a harness without colours of its own, and for an agent the app does not know. */
export const PLAIN_SIGN = { sign: 'bg-card text-foreground ring-1 ring-inset ring-border', stripe: 'border-l-border-hover' };

export const HARNESS_LOOK = {
  claude: {
    name: 'Claude', product: 'Claude Code', aliases: ['claude code', 'anthropic'], cli: 'claude', Icon: SiClaude,
    tile: 'bg-[#D97757] text-white', tone: 'warning',
    sign: 'bg-agent-claude text-agent-claude-mark', stripe: 'border-l-agent-claude',
    working: 'turn', chat: true, history: true, resumeCommand: (id) => `claude --resume ${id}`,
  },
  antigravity: {
    name: 'Antigravity', product: 'Antigravity', aliases: ['antigravity (agy)', 'agy', 'google antigravity'], cli: 'agy', Icon: AntigravityMark, logo: true,
    tile: 'border border-border/80 bg-card p-0.5', tone: 'accent',
    ...PLAIN_SIGN,
    working: 'breathe', chat: true, history: true, resumeCommand: (id) => `agy --conversation ${id}`,
    assumeInstalled: true, app: { name: 'IDE', targetId: 'antigravity' },
  },
  codex: {
    name: 'Codex', product: 'Codex', aliases: ['openai', 'openai codex'], cli: 'codex', Icon: BsOpenai,
    tile: 'bg-foreground text-background', tone: 'success',
    sign: 'bg-agent-codex text-agent-codex-mark', stripe: 'border-l-agent-codex',
    working: 'breathe', chat: true, history: true, resumeCommand: (id) => `codex resume ${id}`,
    app: { name: 'Desktop', targetId: 'codex-desktop', opensSessions: true },
  },
  copilot: {
    name: 'Copilot', product: 'GitHub Copilot', aliases: ['github copilot', 'microsoft'], cli: 'copilot', Icon: SiGithubcopilot,
    tile: 'bg-gradient-to-tr from-purple-600 via-indigo-500 to-blue-600 text-white', tone: 'info',
    ...PLAIN_SIGN,
    working: 'breathe', chat: false, history: true, resumeCommand: (id) => `copilot --resume ${id}`, detectedBy: 'command',
  },
  cursor: {
    name: 'Cursor', product: 'Cursor Agent', aliases: ['cursor-agent'], cli: 'cursor-agent', Icon: SiCursor,
    tile: 'border border-border/80 bg-muted', tone: 'info',
    ...PLAIN_SIGN,
    working: 'breathe', chat: false, history: false, resumeCommand: (id) => `cursor-agent --resume ${id}`,
  },
  pi: {
    name: 'Pi', product: 'Pi', aliases: [], cli: 'pi', Icon: Pi, logo: true,
    tile: 'border border-border/80 bg-muted p-0.5', tone: 'info',
    ...PLAIN_SIGN,
    working: 'breathe', chat: false, history: true, resumeCommand: (id) => `pi --session ${id}`,
  },
} as const satisfies Record<HarnessId, HarnessLook>;

/** Every harness in registry order, which is display order. */
export const HARNESSES_IN_ORDER = HARNESS_IDS.map((id) => ({ id, ...(HARNESS_LOOK[id] as HarnessLook) }));

/** The harness an id, product name or alias names ("claude", "Claude Code", "Antigravity (agy)", "openai"), if any. */
export function harnessOf(idOrLabel: string | undefined): HarnessId | undefined {
  const key = idOrLabel?.toLowerCase().trim();
  if (!key) return undefined;
  if (Object.hasOwn(HARNESS_LOOK, key)) return key as HarnessId;
  return HARNESSES_IN_ORDER.find((harness) => harness.product.toLowerCase() === key || harness.aliases.includes(key))?.id;
}

export function harnessLook(idOrLabel: string | undefined): (HarnessLook & { id: HarnessId }) | undefined {
  const id = harnessOf(idOrLabel);
  return id && { id, ...HARNESS_LOOK[id] };
}
