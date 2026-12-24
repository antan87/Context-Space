import { isAskLine, type AskLine } from '../../features/board/askText.js';
import { pointAndAskText, type LineRange } from '../../features/board/lineNotes.js';

/** What the chat's message starts with when something on screen is asked about: a card's own words, some lines of a file, or a name. */
export function askDraft(context: string | AskLine, range?: LineRange): { text: string; preserveFocus?: boolean } {
  if (isAskLine(context)) return { text: context.line, preserveFocus: context.preserveFocus };
  return { text: range ? pointAndAskText(context, range.line, range.endLine) : `Regarding ${context}: ` };
}
