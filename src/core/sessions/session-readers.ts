/**
 * @module core/sessions/session-readers
 * The reader of each tool whose saved sessions the app lists. The type comes from the harness registry, so a tool with
 * `history: true` and no reader does not compile.
 */

import type { SessionSource } from '../../harnesses/cli-harnesses.js';
import { antigravitySessions } from './readers/antigravity.js';
import { claudeSessions } from './readers/claude.js';
import { codexSessions } from './readers/codex.js';
import { copilotSessions } from './readers/copilot.js';
import { piSessions } from './readers/pi.js';
import type { SessionReader } from './session-reader.js';

type HarnessSessionSource = Exclude<SessionSource, 'workspace'>;

const READERS: Record<HarnessSessionSource, SessionReader> = {
  antigravity: antigravitySessions,
  claude: claudeSessions,
  codex: codexSessions,
  copilot: copilotSessions,
  pi: piSessions,
};

export const SESSION_READERS = Object.entries(READERS) as Array<[HarnessSessionSource, SessionReader]>;

export function sessionReader(source: string): SessionReader | undefined {
  return Object.hasOwn(READERS, source) ? READERS[source as HarnessSessionSource] : undefined;
}
