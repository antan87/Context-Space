/**
 * @module shared/agent-modes
 * What each permission level of an agent means, in a few plain words, for every screen that offers them.
 */

const WORDS: Readonly<Record<string, string>> = {
  plan: 'Reads and plans. Changes nothing.',
  default: 'Asks before it changes files or runs commands.',
  'read-only': 'Asks before it changes files or goes online.',
  acceptEdits: 'Changes files. Asks before most commands.',
  'accept-edits': 'Changes files. Asks before most commands.',
  'workspace-write': 'Changes files here. Asks before it goes elsewhere or online.',
  auto: 'Decides itself when to ask.',
  dontAsk: 'Never asks. Skips what was not allowed before.',
  bypassPermissions: 'Runs commands and changes files without asking.',
  'agent-full-access': 'Runs commands and changes files without asking.',
};

/** Undefined for a level that is not known here: its own name has to do. */
export const modeWords = (mode: string): string | undefined => (Object.hasOwn(WORDS, mode) ? WORDS[mode] : undefined);
