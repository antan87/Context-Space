import { describe, expect, it } from 'vitest';
import { arrangePanes } from './arrangePanes.js';

const arrange = (over: Partial<Parameters<typeof arrangePanes>[0]>) => {
  const { chat, panel, reviewBeside } = arrangePanes({ section: 'board', archived: false, reviewOpen: false, roomBeside: true, chatHidden: false, ...over });
  return [chat && 'chat', panel && 'panel', reviewBeside && 'review beside'].filter(Boolean).join(' + ');
};

describe('what of the workspace is on screen', () => {
  it('puts the open part beside the chat when there is room for both', () => {
    expect(arrange({})).toBe('chat + panel');
    expect(arrange({ section: 'chat' })).toBe('chat');
  });

  it('shows one at a time when there is no room, or when the person gave the part the whole width', () => {
    expect(arrange({ roomBeside: false })).toBe('panel');
    expect(arrange({ chatHidden: true })).toBe('panel');
    expect(arrange({ section: 'chat', roomBeside: false })).toBe('chat');
    expect(arrange({ section: 'chat', chatHidden: true })).toBe('chat');
  });

  it('puts Review beside the chat, also when only the chat was open', () => {
    expect(arrange({ reviewOpen: true })).toBe('chat + panel + review beside');
    expect(arrange({ reviewOpen: true, section: 'chat' })).toBe('chat + panel + review beside');
  });

  it('takes the chat off the screen under a Review that has the page to itself', () => {
    expect(arrange({ reviewOpen: true, section: 'chat', roomBeside: false })).toBe('');
    expect(arrange({ reviewOpen: true, section: 'chat', chatHidden: true })).toBe('');
    expect(arrange({ reviewOpen: true, roomBeside: false })).toBe('panel');
  });

  it('never shows a chat or Review for archived work', () => {
    expect(arrange({ archived: true })).toBe('panel');
    expect(arrange({ archived: true, reviewOpen: true })).toBe('panel');
  });

  it('tells Review how it shares the screen with the chat', () => {
    const placement = (roomBeside: boolean, chatHidden: boolean) =>
      arrangePanes({ section: 'board', archived: false, reviewOpen: true, roomBeside, chatHidden }).reviewPlacement;
    expect([placement(true, false), placement(true, true), placement(false, false), placement(false, true)]).toEqual(['beside', 'hidden', 'apart', 'apart']);
  });
});
