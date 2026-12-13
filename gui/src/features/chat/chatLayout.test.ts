import { beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'contextspace_chat_layout_v1';

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { data, api: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } } };
}
async function load(initial: Record<string, string> = {}) {
  const storage = fakeStorage(initial);
  vi.stubGlobal('localStorage', storage.api);
  vi.resetModules();
  return { ...(await import('./chatLayout')), storage };
}

beforeEach(() => { vi.unstubAllGlobals(); });

describe('chatLayout', () => {
  it('starts with the chat shown at its default width', async () => {
    const { chatLayout, CHAT_LAYOUT } = await load();
    expect(chatLayout.get()).toEqual({ hidden: false, percent: CHAT_LAYOUT.defaultPercent });
  });

  it('keeps the width within its limits, and ignores a width that is not a number', async () => {
    const { chatLayout, CHAT_LAYOUT, clampChatPercent } = await load();
    chatLayout.setPercent(5);
    expect(chatLayout.get().percent).toBe(CHAT_LAYOUT.minPercent);
    chatLayout.setPercent(99);
    expect(chatLayout.get().percent).toBe(CHAT_LAYOUT.maxPercent);
    chatLayout.setPercent(51.6);
    expect(chatLayout.get().percent).toBe(52);
    // The chat splits the screen equally by default.
    expect(CHAT_LAYOUT.defaultPercent).toBe(50);
    expect(clampChatPercent(Number.NaN)).toBe(CHAT_LAYOUT.defaultPercent);
    expect(clampChatPercent(Number.POSITIVE_INFINITY)).toBe(CHAT_LAYOUT.defaultPercent);
  });

  it('hides and shows the chat, and remembers both choices', async () => {
    const first = await load();
    first.chatLayout.toggleHidden();
    first.chatLayout.setPercent(55);
    expect(first.chatLayout.get()).toEqual({ hidden: true, percent: 55 });
    const second = await load({ [KEY]: first.storage.data.get(KEY)! });
    expect(second.chatLayout.get()).toEqual({ hidden: true, percent: 55 });
    second.chatLayout.setHidden(false);
    expect(second.chatLayout.get().hidden).toBe(false);
  });

  it('wakes nobody, and saves nothing, when a change changes nothing', async () => {
    const { chatLayout, storage } = await load();
    const listener = vi.fn();
    chatLayout.subscribe(listener);
    chatLayout.setHidden(false);
    chatLayout.setPercent(chatLayout.get().percent);
    expect(listener).not.toHaveBeenCalled();
    expect(storage.data.has(KEY)).toBe(false);
  });

  it('starts from the default when what was saved is unreadable or out of range', async () => {
    expect((await load({ [KEY]: '{nope' })).chatLayout.get()).toEqual({ hidden: false, percent: 50 });
    expect((await load({ [KEY]: JSON.stringify({ hidden: 'yes', percent: 500 }) })).chatLayout.get()).toEqual({ hidden: false, percent: 75 });
    expect((await load({ [KEY]: JSON.stringify({ percent: 'wide' }) })).chatLayout.get().percent).toBe(50);
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    vi.resetModules();
    const { chatLayout } = await import('./chatLayout');
    expect(() => chatLayout.setHidden(true)).not.toThrow();
    expect(chatLayout.get().hidden).toBe(true);
  });

  it('says whether a page is wide enough for a part beside the chat', async () => {
    const { hasRoomBeside, CHAT_LAYOUT } = await load();
    expect(hasRoomBeside(CHAT_LAYOUT.besideMinPx)).toBe(true);
    expect(hasRoomBeside(CHAT_LAYOUT.besideMinPx - 1)).toBe(false);
    expect(hasRoomBeside(0)).toBe(false);
  });
});

describe('the whole width Review asks for', () => {
  it('hides the chat for this Review only: nothing is saved, and showing the chat ends it', async () => {
    const { chatLayout, storage } = await load();
    const listener = vi.fn();
    chatLayout.subscribe(listener);
    chatLayout.setReviewFull(true);
    expect(chatLayout.get().hidden).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(storage.data.has(KEY)).toBe(false);
    chatLayout.setReviewFull(false);
    expect(chatLayout.get().hidden).toBe(false);
    chatLayout.setReviewFull(true);
    chatLayout.setHidden(false);
    expect(chatLayout.get().hidden).toBe(false);
    chatLayout.setReviewFull(false);
    expect(chatLayout.get().hidden).toBe(false);
  });

  it('leaves a chat the person hid themselves hidden when Review lets go', async () => {
    const { chatLayout, storage } = await load();
    chatLayout.setHidden(true);
    chatLayout.setReviewFull(true);
    chatLayout.setReviewFull(false);
    expect(chatLayout.get().hidden).toBe(true);
    expect(JSON.parse(storage.data.get(KEY)!).hidden).toBe(true);
  });

  it('saves the width and the person\'s own choice, never Review\'s', async () => {
    const { chatLayout, storage } = await load();
    chatLayout.setReviewFull(true);
    chatLayout.setPercent(40);
    expect(JSON.parse(storage.data.get(KEY)!)).toEqual({ hidden: false, percent: 40 });
  });
});

describe('fittingChatPercent', () => {
  it('holds the saved share back so the panel, divider and rail fit, and gives it back on a wider body', async () => {
    const { fittingChatPercent } = await load();
    expect(fittingChatPercent(75, 1044)).toBe(Math.floor(((1044 - 360 - 52) / 1044) * 100));
    expect(fittingChatPercent(75, 1044) * 1044 / 100 + 360 + 52).toBeLessThanOrEqual(1044);
    expect(fittingChatPercent(75, 2000)).toBe(75);
    expect(fittingChatPercent(50, 1044)).toBe(50);
    expect(fittingChatPercent(75, 0)).toBe(75);
    expect(fittingChatPercent(Number.NaN, 1044)).toBe(50);
  });
});

describe('reviewChatPlacement', () => {
  it('puts Review beside the chat when there is room and the chat is shown', async () => {
    const { reviewChatPlacement, hasRoomBeside, CHAT_LAYOUT } = await load();
    expect(reviewChatPlacement(hasRoomBeside(CHAT_LAYOUT.besideMinPx), false)).toBe('beside');
  });

  it('gives Review the whole width while the chat is hidden, and keeps that choice when the chat comes back', async () => {
    const { reviewChatPlacement, chatLayout } = await load();
    chatLayout.setHidden(true);
    expect(reviewChatPlacement(true, chatLayout.get().hidden)).toBe('hidden');
    chatLayout.setHidden(false);
    expect(reviewChatPlacement(true, chatLayout.get().hidden)).toBe('beside');
    expect(chatLayout.get().percent).toBe(50);
  });

  it('shows one pane at a time where the two do not fit, whether or not the chat was hidden', async () => {
    const { reviewChatPlacement, hasRoomBeside, CHAT_LAYOUT } = await load();
    expect(hasRoomBeside(CHAT_LAYOUT.besideMinPx - 1)).toBe(false);
    expect(reviewChatPlacement(false, false)).toBe('apart');
    expect(reviewChatPlacement(false, true)).toBe('apart');
  });
});

describe('workspaceViewMode', () => {
  it('marks the chat view as current when it fills the window, including at 960px', async () => {
    const { workspaceViewMode } = await load();
    expect(workspaceViewMode('chat', { roomBeside: false, chatHidden: false, chatCovered: false })).toBe('terminal');
    expect(workspaceViewMode('chat', { roomBeside: true, chatHidden: false, chatCovered: false })).toBe('terminal');
    expect(workspaceViewMode('chat', { roomBeside: false, chatHidden: false, chatCovered: true })).toBeNull();
  });

  it('distinguishes Board from Split and clears the mode bar on other sections', async () => {
    const { workspaceViewMode } = await load();
    expect(workspaceViewMode('board', { roomBeside: false, chatHidden: false, chatCovered: false })).toBe('board');
    expect(workspaceViewMode('board', { roomBeside: true, chatHidden: true, chatCovered: false })).toBe('board');
    expect(workspaceViewMode('board', { roomBeside: true, chatHidden: false, chatCovered: false })).toBe('split');
    expect(workspaceViewMode('overview', { roomBeside: true, chatHidden: false, chatCovered: false })).toBeNull();
  });
});
