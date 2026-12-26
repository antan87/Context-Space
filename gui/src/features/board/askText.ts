/**
 * The line "Ask" puts into the chat for a step or a question of the plan: one short plain line
 * that names the item without internal ids or commands. It is only filled in; the person presses Send.
 */
export type AskCard =
  | { kind: 'question'; question: string; checkpoint?: string }
  | { kind: 'step'; id?: string; title: string; checkpoint?: string };

/** What a caller hands to `askAbout` to type a finished line as it is (a plain string is still "Regarding …"). */
export interface AskLine {
  readonly line: string;
  readonly preserveFocus?: boolean;
}
export const isAskLine = (value: unknown): value is AskLine => typeof value === 'object' && value !== null && typeof (value as AskLine).line === 'string';

const MAX_TITLE = 80;

/** One line of plain words: no control characters or line separators, marks that would break the quotes turned into ' and the length cut with "…". */
function words(text: string | undefined, max = MAX_TITLE): string {
  const plain = Array.from(text ?? '', (c) => { const n = c.charCodeAt(0); return n < 32 || (n >= 127 && n <= 159) || n === 0x2028 || n === 0x2029 ? ' ' : c; })
    .join('').replace(/["`“”]/g, "'").replace(/\s+/g, ' ').trim();
  const chars = Array.from(plain);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : plain;
}

export function askText(card: AskCard): string {
  switch (card.kind) {
    case 'step': {
      const title = words(card.title.replace(/[*_#]/g, ''), 100);
      const checkpoint = words(card.checkpoint);
      return `About the plan step "${title}"${checkpoint ? ` in ${checkpoint}` : ''}: `;
    }
    case 'question': {
      const question = words(card.question.replace(/[*_#]/g, ''), 100);
      const checkpoint = words(card.checkpoint);
      return `About the plan ${question ? `question "${question}"` : 'question'}${checkpoint ? ` (${checkpoint})` : ''}: `;
    }
  }
}

export const askCard = (card: AskCard): AskLine => ({ line: askText(card) });
