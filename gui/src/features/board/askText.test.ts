import { describe, expect, it } from 'vitest';
import { askCard, askText, isAskLine, type AskCard } from './askText.js';

const hasBreak = (line: string) => Array.from(line).some((c) => c.charCodeAt(0) < 32 || c === '\u2028' || c === '\u2029');

describe('askText', () => {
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

  it('cuts a long title with an ellipsis', () => {
    expect(askText({ kind: 'step', title: 'x'.repeat(300) })).toContain(`"${'x'.repeat(99)}…"`);
  });
  it('keeps quotes and backticks from breaking the line', () => {
    expect(askText({ kind: 'step', title: 'say "hi" and `ls`' })).toBe("About the plan step \"say 'hi' and 'ls'\": ");
  });
  const nasty = 'a\nb\rc\u2028d\u2029e\u0000f\u001bg\td';
  const cards: AskCard[] = [
    { kind: 'step', id: nasty, title: nasty, checkpoint: nasty },
    { kind: 'question', question: nasty, checkpoint: nasty },
  ];
  it.each(cards.map((card) => [card.kind, card] as const))('never puts a line break or control character in a %s line, so the CLI never sends early', (_kind, card) => {
    const line = askText(card);
    expect(hasBreak(line)).toBe(false);
    expect(line.endsWith(': ')).toBe(true);
  });
  it('wraps a line so the page types it as it is', () => {
    expect(isAskLine(askCard({ kind: 'step', title: 'n' }))).toBe(true);
    expect(isAskLine('Regarding x')).toBe(false);
  });
});
