import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { askCard, askText, boardCardId, isAskLine, type AskCard } from './askText.js';

const hasBreak = (line: string) => Array.from(line).some((c) => c.charCodeAt(0) < 32 || c === '\u2028' || c === '\u2029');

describe('askText', () => {
  it('names a note by title without internal commands', () => {
    expect(askText({ kind: 'note', id: 'card-7', title: 'Export rules' })).toBe('About the board note "Export rules": ');
  });
  it('falls back from a note title to the start of its text, then to the kind', () => {
    expect(askText({ kind: 'note', id: 'n1', title: '  ', text: 'First words of the body' })).toBe('About the board note "First words of the body": ');
    expect(askText({ kind: 'note', id: 'n1', title: ' ', text: '  ' })).toBe('About this board note: ');
  });
  it('names a file or picture by title and workspace path without internal card ids', () => {
    expect(askText({ kind: 'file', id: 'f1', title: 'Login screen', path: 'board-pictures/login.png' })).toBe('About "Login screen" (board-pictures/login.png): ');
    expect(askText({ kind: 'file', id: '00000000-0000-4000-8000-000000000002', title: 'Export screen', path: 'board-pictures/export.png' }))
      .toBe('About "Export screen" (board-pictures/export.png): ');
    expect(askText({ kind: 'file', id: 'f1', title: '', path: 'a/b.md' })).toBe('About a/b.md: ');
  });
  it('names a reader view with no card by title and path, or path alone', () => {
    expect(askText({ kind: 'file', path: 'explain/x.md', title: 'explain/x.md' })).toBe('About explain/x.md: ');
    expect(askText({ kind: 'file', path: 'explain/x.md', title: 'How do we save?' })).toBe('About "How do we save?" (explain/x.md): ');
    expect(askText({ kind: 'file', path: '  ', title: 'Export screen' })).toBe('About "Export screen": ');
    expect(askText({ kind: 'file', path: '  ' })).toBe('About this file: ');
  });
  it('names a commit by short sha, subject and repository', () => {
    expect(askText({ kind: 'commit', sha: 'abcdef1234567', subject: 'fix: save drafts', repo: 'NexusFlow' })).toBe('About commit abcdef1 "fix: save drafts" in NexusFlow: ');
    expect(askText({ kind: 'commit', sha: 'abcdef1', subject: '' })).toBe('About commit abcdef1: ');
  });
  it('names a plan question without its marks, and the checkpoint', () => {
    expect(askText({ kind: 'question', question: 'Which **time zone** for `export`?', checkpoint: 'Reports' })).toBe("About the plan question \"Which time zone for 'export'?\" (Reports): ");
    expect(askText({ kind: 'question', question: '  ' })).toBe('About the plan question: ');
  });
  it('names a plan step by its title and its Area without internal commands', () => {
    expect(askText({ kind: 'step', id: 'store-the-draft', title: 'Store the draft', checkpoint: 'Drafts' }))
      .toBe('About the plan step "Store the draft" in Drafts: ');
    expect(askText({ kind: 'step', id: 's7k2qv', title: 'DB4b: a **picture** linked to its step', checkpoint: 'The board\'s data' }))
      .toBe('About the plan step "DB4b: a picture linked to its step" in The board\'s data: ');
    expect(askText({ kind: 'step', title: 'Tidy up' })).toBe('About the plan step "Tidy up": ');
  });

  it('cuts a long title with an ellipsis, never a path', () => {
    const long = 'x'.repeat(300);
    const note = askText({ kind: 'note', id: 'n', title: long });
    expect(note).toContain(`"${'x'.repeat(79)}…"`);
    const path = `dir/${'p'.repeat(300)}.png`;
    expect(askText({ kind: 'file', path })).toBe(`About ${path}: `);
  });
  it('keeps quotes and backticks from breaking the line', () => {
    const line = askText({ kind: 'note', id: 'n', title: 'say "hi" and `ls`' });
    expect(line).toBe("About the board note \"say 'hi' and 'ls'\": ");
  });
  const nasty = 'a\nb\rc\u2028d\u2029e\u0000f\u001bg\td';
  const cards: AskCard[] = [
    { kind: 'note', id: nasty, title: nasty, text: nasty },
    { kind: 'file', id: nasty, title: nasty, path: nasty },
    { kind: 'commit', sha: nasty, subject: nasty, repo: nasty },
    { kind: 'step', id: nasty, title: nasty, checkpoint: nasty },
    { kind: 'question', question: nasty, checkpoint: nasty },
  ];
  it.each(cards.map((card) => [card.kind, card] as const))('never puts a line break or control character in a %s line, so the CLI never sends early', (_kind, card) => {
    const line = askText(card);
    expect(hasBreak(line)).toBe(false);
    expect(line.endsWith(': ')).toBe(true);
  });
  it('wraps a line so the page types it as it is', () => {
    expect(isAskLine(askCard({ kind: 'note', id: 'n' }))).toBe(true);
    expect(isAskLine('Regarding x')).toBe(false);
  });
});

describe('boardCardId', () => {
  it('names a real board card (a uuid) and nothing a generated card has as its id', () => {
    expect(boardCardId('00000000-0000-4000-8000-000000000002')).toBe('00000000-0000-4000-8000-000000000002');
    for (const id of ['wsfile:board-pictures/x.png', 'wsfile:step:s:a.md', 'document:abc', 'qcard:q1.md#1', 'file:pic', '', undefined]) expect(boardCardId(id)).toBeUndefined();
  });
  it('a generated file asks as "About "<title>" (<path>)", with no card id', () => {
    expect(askText({ kind: 'file', id: boardCardId('wsfile:board-pictures/x.png'), title: 'x.png', path: 'board-pictures/x.png' })).toBe('About "x.png" (board-pictures/x.png): ');
  });
  it('the file card and the reader share the file prompt helper and send only a real card id', () => {
    const source = readFileSync(new URL('askText.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/kind: 'file', id: boardCardId\(id\)/);
    for (const file of ['cards/FileCard.tsx', 'BoardReader.tsx']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source).toMatch(/fileAskCard\((data, id|target, target\.card)\)/);
      expect(source).not.toMatch(/kind: 'file', id: (id|target\.card),/);
    }
  });
});

describe('the callers', () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  it.each([
    ['cards/NoteCard.tsx', 2, "kind: 'note'"],
    ['cards/FileCard.tsx', 1, 'fileAskCard(data, id)'],
    ['cards/CommitCards.tsx', 1, "kind: 'commit'"],
    ['cards/DecisionCards.tsx', 2, "kind: 'question'"],
    ['cards/cardParts.tsx', 1, 'askCard(card)'],
    ['BoardReader.tsx', 1, 'fileAskCard(target, target.card)'],
  ])('%s builds its line with askCard (%i)', (file, count, kind) => {
    const source = read(file);
    expect(source.match(/askInCLI\??\.?\??\(askCard\(|onAskInCLI\(askCard\(/g)?.length).toBe(count);
    expect(source).toContain(kind);
  });
  it('both decision cards ask about a question, and no card writes a summary of its own', () => {
    expect(read('cards/DecisionCards.tsx').match(/kind: 'question'/g)?.length).toBe(2);
    for (const file of ['cards/DecisionCards.tsx', 'cards/CommitCards.tsx']) expect(read(file)).not.toMatch(/commitSummary|noteSummary/);
  });
  it('the page types an AskLine as it is, and still wraps a plain string', () => {
    const page = readFileSync(new URL('../../pages/WorkspacesPage.tsx', import.meta.url), 'utf8');
    expect(page).toContain('if (isAskLine(context)) return askInChat(context.line, undefined, context.preserveFocus);');
    expect(page).toContain('`Regarding ${context}: `');
  });
});
