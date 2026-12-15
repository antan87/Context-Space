/**
 * The line "Ask about this" puts into the chat for a board card or plan item: one short plain line
 * that names the item without internal ids or commands. It is only filled in; the person presses Send.
 */
export type AskCard =
  | { kind: 'note'; id?: string; title?: string; text?: string }
  | { kind: 'file'; id?: string; title?: string; path: string }
  | { kind: 'commit'; sha: string; subject?: string; repo?: string }
  | { kind: 'question'; question: string; checkpoint?: string }
  | { kind: 'step'; id?: string; title: string; checkpoint?: string };

/** What a caller hands to `askInCLI` to type a finished line as it is (a plain string is still "Regarding …"). */
export interface AskLine {
  readonly line: string;
  readonly preserveFocus?: boolean;
}
export const isAskLine = (value: unknown): value is AskLine => typeof value === 'object' && value !== null && typeof (value as AskLine).line === 'string';

/** The id of a card `board_read` can show: a real board card has a uuid. A generated card (`wsfile:…`, `document:…`, an answer card) has an id the board file does not know, so it is not named. */
export const boardCardId = (id: string | undefined): string | undefined => (id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : undefined);

export function fileAskCard({ path, title, repo }: { path: string; title?: string; repo?: { name: string } }, id?: string): Extract<AskCard, { kind: 'file' }> {
  return { kind: 'file', id: boardCardId(id), title, path: repo ? `${repo.name}/${path}` : path };
}

const MAX_TITLE = 80;

/** One line of plain words: no control characters or line separators, marks that would break the quotes turned into ' and the length cut with "…". */
function words(text: string | undefined, max = MAX_TITLE): string {
  const plain = Array.from(text ?? '', (c) => { const n = c.charCodeAt(0); return n < 32 || (n >= 127 && n <= 159) || n === 0x2028 || n === 0x2029 ? ' ' : c; })
    .join('').replace(/["`“”]/g, "'").replace(/\s+/g, ' ').trim();
  const chars = Array.from(plain);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : plain;
}

/** A path or id: never cut, only freed of control characters. */
function token(text: string): string {
  return Array.from(text, (c) => { const n = c.charCodeAt(0); return n < 32 || (n >= 127 && n <= 159) || n === 0x2028 || n === 0x2029 ? ' ' : c; }).join('').replace(/\s+/g, ' ').trim();
}

export function askText(card: AskCard): string {
  switch (card.kind) {
    case 'note': {
      const title = words(card.title) || words(card.text, 60);
      const what = title ? `the board note "${title}"` : 'this board note';
      return `About ${what}: `;
    }
    case 'file': {
      const path = token(card.path);
      const title = words(card.title);
      if (title && title !== path) return `About "${title}"${path ? ` (${path})` : ''}: `;
      return `About ${path || 'this file'}: `;
    }
    case 'commit': {
      const sha = token(card.sha).slice(0, 7);
      const subject = words(card.subject);
      const repo = card.repo ? token(card.repo) : '';
      return `About commit ${sha}${subject ? ` "${subject}"` : ''}${repo ? ` in ${repo}` : ''}: `;
    }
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
