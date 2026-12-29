import { useSyncExternalStore } from 'react';

export const VIDEO_NOTES_STORAGE_KEY = 'ctxspace_video_notes_v1';

export interface VideoTimestampNote {
  id: string;
  time: number;
  text: string;
  createdAt: string;
}

const EMPTY_NOTES: readonly VideoTimestampNote[] = [];

type NotesMap = Record<string, VideoTimestampNote[]>;

let cache: NotesMap | null = null;
const listeners = new Set<() => void>();
let storageBound = false;

export function videoNoteKey(workspaceId: string, path: string, repo?: string): string {
  return `${workspaceId}:${repo ?? ''}:${path}`;
}

function readStorage(): NotesMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(VIDEO_NOTES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: NotesMap = {};
    for (const [key, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) continue;
      out[key] = list.filter((entry): entry is VideoTimestampNote => (
        Boolean(
          entry
          && typeof entry === 'object'
          && typeof entry.id === 'string'
          && typeof entry.time === 'number'
          && Number.isFinite(entry.time)
          && typeof entry.text === 'string'
          && typeof entry.createdAt === 'string',
        )
      ));
    }
    return out;
  } catch {
    return {};
  }
}

function ensureCache(): NotesMap {
  if (cache === null) cache = readStorage();
  if (!storageBound && typeof window !== 'undefined') {
    storageBound = true;
    window.addEventListener('storage', (event) => {
      if (event.key === VIDEO_NOTES_STORAGE_KEY || event.key === null) {
        cache = readStorage();
        emit();
      }
    });
  }
  return cache;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function persist(next: NotesMap): void {
  cache = next;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(VIDEO_NOTES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Optional local persistence.
    }
  }
  emit();
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `vn-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function getVideoNotes(key: string): readonly VideoTimestampNote[] {
  return ensureCache()[key] ?? EMPTY_NOTES;
}

export function addVideoNote(key: string, time: number, text: string): VideoTimestampNote | null {
  const cleanText = text.trim();
  if (!key || !cleanText || !Number.isFinite(time) || time < 0) return null;
  const current = ensureCache();
  const prev = current[key] ?? [];
  const note: VideoTimestampNote = {
    id: makeId(),
    time: Math.round(time * 100) / 100,
    text: cleanText,
    createdAt: new Date().toISOString(),
  };
  const nextList = [...prev, note].sort((a, b) => a.time - b.time || a.createdAt.localeCompare(b.createdAt));
  persist({ ...current, [key]: nextList });
  return note;
}

export function removeVideoNote(key: string, id: string): void {
  const current = ensureCache();
  const prev = current[key];
  if (!prev) return;
  const nextList = prev.filter((note) => note.id !== id);
  if (nextList.length === prev.length) return;
  persist({ ...current, [key]: nextList });
}

export function resetVideoNotesCacheForTest(): void {
  cache = null;
}

export function subscribeVideoNotes(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useVideoNotes(key: string): readonly VideoTimestampNote[] {
  return useSyncExternalStore(
    subscribeVideoNotes,
    () => getVideoNotes(key),
    () => EMPTY_NOTES,
  );
}
