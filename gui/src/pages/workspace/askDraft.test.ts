import { describe, expect, it } from 'vitest';
import { pointAndAskText } from '../../features/board/lineNotes.js';
import { askDraft } from './askDraft.js';

describe('what the chat message starts with', () => {
  it('uses the words of a card as they are, and leaves the keyboard where the card asks for it', () => {
    expect(askDraft({ line: 'Why this step?' })).toEqual({ text: 'Why this step?' });
    expect(askDraft({ line: 'Why this step?', preserveFocus: true })).toEqual({ text: 'Why this step?', preserveFocus: true });
  });

  it('introduces a name', () => {
    expect(askDraft('src/app.ts')).toEqual({ text: 'Regarding src/app.ts: ' });
  });

  it('points at the lines when there are some', () => {
    expect(askDraft('src/app.ts', { line: 3, endLine: 5 })).toEqual({ text: pointAndAskText('src/app.ts', 3, 5) });
  });
});
