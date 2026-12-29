import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addVideoNote,
  getVideoNotes,
  removeVideoNote,
  resetVideoNotesCacheForTest,
  videoNoteKey,
} from './videoNotesStore.js';

describe('videoNotesStore', () => {
  beforeEach(() => {
    const bag = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => bag.get(k) ?? null,
      setItem: (k: string, v: string) => { bag.set(k, v); },
      removeItem: (k: string) => { bag.delete(k); },
    });
    resetVideoNotesCacheForTest();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetVideoNotesCacheForTest();
  });

  it('adds sorted timestamp notes, persists across reloads, and removes them', () => {
    const key = videoNoteKey('ws-1', 'demos/onboarding.mp4');
    const later = addVideoNote(key, 9.1, 'CTA arrives late');
    const earlier = addVideoNote(key, 3.4, 'Card jitter');
    expect(addVideoNote(key, 1, '   ')).toBeNull();

    expect(getVideoNotes(key).map((n) => n.id)).toEqual([earlier!.id, later!.id]);

    resetVideoNotesCacheForTest();
    expect(getVideoNotes(key).map((n) => n.text)).toEqual(['Card jitter', 'CTA arrives late']);

    removeVideoNote(key, earlier!.id);
    expect(getVideoNotes(key).map((n) => n.id)).toEqual([later!.id]);
  });
});
