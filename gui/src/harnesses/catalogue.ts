/**
 * @module harnesses/catalogue
 * How each harness looks and is named in the app, one entry each. Shared code asks this
 * catalogue and never compares against an agent id; a new id in src/harnesses/ids.ts fails to
 * compile until it has an entry here. Tests check the entries against the backend
 * (src/harnesses/registry.ts, src/agent/acp/catalogue.ts).
 */
import type { ComponentType } from 'react';
import { BsOpenai } from 'react-icons/bs';
import { SiClaude, SiCursor, SiGithubcopilot } from 'react-icons/si';
import { Pi } from 'lucide-react';
import { HARNESS_IDS, type HarnessId } from '../../../src/harnesses/ids.js';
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
  /** Soft tint for avatars and badges. */
  tint: string;
  /** Status badge tone. */
  tone: 'warning' | 'success' | 'accent' | 'info';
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

export const HARNESS_LOOK = {
  claude: {
    name: 'Claude', product: 'Claude Code', aliases: ['claude code', 'anthropic'], cli: 'claude', Icon: SiClaude,
    tile: 'bg-[#D97757] text-white', tint: 'border-[#D97757]/40 bg-[#D97757]/15 text-[#D97757]', tone: 'warning',
    working: 'turn', chat: true, history: true, resumeCommand: (id) => `claude --resume ${id}`,
  },
  antigravity: {
    name: 'Antigravity', product: 'Antigravity', aliases: ['antigravity (agy)', 'agy', 'google antigravity', 'gemini'], cli: 'agy', Icon: AntigravityMark, logo: true,
    tile: 'border border-border/80 bg-card p-0.5', tint: 'border-primary/40 bg-primary/15 text-primary', tone: 'accent',
    working: 'breathe', chat: true, history: true, resumeCommand: (id) => `agy --conversation ${id}`,
    assumeInstalled: true, app: { name: 'IDE', targetId: 'antigravity' },
  },
  codex: {
    name: 'Codex', product: 'Codex', aliases: ['openai', 'openai codex'], cli: 'codex', Icon: BsOpenai,
    tile: 'bg-foreground text-background', tint: 'border-emerald-500/40 bg-emerald-500/15 text-success-foreground', tone: 'success',
    working: 'breathe', chat: true, history: true, resumeCommand: (id) => `codex resume ${id}`,
    app: { name: 'Desktop', targetId: 'codex-desktop', opensSessions: true },
  },
  copilot: {
    name: 'Copilot', product: 'GitHub Copilot', aliases: ['github copilot', 'microsoft'], cli: 'copilot', Icon: SiGithubcopilot,
    tile: 'bg-gradient-to-tr from-purple-600 via-indigo-500 to-blue-600 text-white', tint: 'border-blue-500/40 bg-blue-500/15 text-blue-400', tone: 'info',
    working: 'breathe', chat: false, history: true, resumeCommand: (id) => `copilot --resume ${id}`, detectedBy: 'command',
  },
  cursor: {
    name: 'Cursor', product: 'Cursor Agent', aliases: ['cursor-agent'], cli: 'cursor-agent', Icon: SiCursor,
    tile: 'border border-border/80 bg-muted', tint: 'border-border bg-muted text-foreground', tone: 'info',
    working: 'breathe', chat: false, history: false, resumeCommand: (id) => `cursor-agent --resume ${id}`,
  },
  pi: {
    name: 'Pi', product: 'Pi', aliases: [], cli: 'pi', Icon: Pi, logo: true,
    tile: 'border border-border/80 bg-muted p-0.5', tint: 'border-border bg-muted text-foreground', tone: 'info',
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

/** Like harnessOf, but also finds a harness named inside a longer label ("claude-reviewer", "Codex (review)"). */
export function harnessIn(text: string | undefined): HarnessId | undefined {
  const key = text?.toLowerCase() ?? '';
  return harnessOf(key) ?? HARNESSES_IN_ORDER.find((harness) =>
    [harness.id, ...harness.aliases].some((word) => word.length > 2 && key.includes(word)))?.id;
}

export function harnessLook(idOrLabel: string | undefined): (HarnessLook & { id: HarnessId }) | undefined {
  const id = harnessOf(idOrLabel);
  return id && { id, ...HARNESS_LOOK[id] };
}
