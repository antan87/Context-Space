import { useSyncExternalStore } from 'react';
import { normalizeAddressInput } from '../../lib/places/browserUrl.js';

export const WORKSPACE_PINS_STORAGE_KEY = 'ctxspace_workspace_pins_v1';
export const MAX_PINS_PER_WORKSPACE = 20;

export type WorkspacePin =
  | { id: string; kind: 'session'; url: string; label: string; createdAt: string }
  | { id: string; kind: 'artifact'; path: string; repo?: string; label: string; fileKind?: string; createdAt: string };

const EMPTY_PINS: readonly WorkspacePin[] = [];

type PinMap = Record<string, WorkspacePin[]>;

let cache: PinMap | null = null;
const listeners = new Set<() => void>();
let storageBound = false;

function readStorage(): PinMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(WORKSPACE_PINS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const result: PinMap = {};
    for (const [wsId, entries] of Object.entries(parsed)) {
      if (!Array.isArray(entries)) continue;
      result[wsId] = entries.filter((entry): entry is WorkspacePin => {
        if (!entry || typeof entry !== 'object') return false;
        const rec = entry as Record<string, unknown>;
        if (typeof rec.id !== 'string' || typeof rec.label !== 'string' || typeof rec.createdAt !== 'string') return false;
        if (rec.kind === 'session') return typeof rec.url === 'string';
        if (rec.kind === 'artifact') return typeof rec.path === 'string';
        return false;
      });
    }
    return result;
  } catch {
    return {};
  }
}

function ensureCache(): PinMap {
  if (cache === null) {
    cache = readStorage();
  }
  if (!storageBound && typeof window !== 'undefined') {
    storageBound = true;
    window.addEventListener('storage', (event) => {
      if (event.key === WORKSPACE_PINS_STORAGE_KEY || event.key === null) {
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

function persist(next: PinMap): void {
  cache = next;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(WORKSPACE_PINS_STORAGE_KEY, JSON.stringify(next));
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
  return `pin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeArtifactPath(rawPath: string): string {
  return rawPath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function normalizeSessionUrl(rawUrl: string): string {
  const normalized = normalizeAddressInput(rawUrl);
  if (normalized) return normalized;
  try {
    return new URL(rawUrl.trim()).href;
  } catch {
    return rawUrl.trim();
  }
}

export function shortSessionLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const pathPart = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/$/, '') : '';
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
      return `:${parsed.port || (parsed.protocol === 'https:' ? '443' : '80')}${pathPart}`;
    }
    return `${parsed.host}${pathPart}`;
  } catch {
    return url.trim();
  }
}

export function formatPinCitation(pin: WorkspacePin): string {
  if (pin.kind === 'session') return pin.url;
  return pin.repo ? `${pin.repo}/${pin.path}` : pin.path;
}

export function getWorkspacePins(workspaceId: string): readonly WorkspacePin[] {
  if (!workspaceId) return EMPTY_PINS;
  return ensureCache()[workspaceId] ?? EMPTY_PINS;
}

export function isSessionPinned(workspaceId: string, url: string): boolean {
  const normalized = normalizeSessionUrl(url);
  return getWorkspacePins(workspaceId).some((pin) => pin.kind === 'session' && pin.url === normalized);
}

export function isArtifactPinned(workspaceId: string, path: string, repo?: string): boolean {
  const cleanPath = normalizeArtifactPath(path);
  const cleanRepo = repo?.trim() || undefined;
  return getWorkspacePins(workspaceId).some(
    (pin) => pin.kind === 'artifact' && pin.path === cleanPath && (pin.repo || undefined) === cleanRepo,
  );
}

export function addSessionPin(workspaceId: string, rawUrl: string, label?: string): WorkspacePin | null {
  if (!workspaceId) return null;
  const url = normalizeSessionUrl(rawUrl);
  if (!url) return null;
  const current = ensureCache();
  const list = current[workspaceId] ?? [];
  const existing = list.find((pin) => pin.kind === 'session' && pin.url === url);
  if (existing) return existing;
  const pin: WorkspacePin = {
    id: makeId(),
    kind: 'session',
    url,
    label: label?.trim() || shortSessionLabel(url),
    createdAt: new Date().toISOString(),
  };
  const nextList = [...list, pin].slice(-MAX_PINS_PER_WORKSPACE);
  persist({ ...current, [workspaceId]: nextList });
  return pin;
}

export function addArtifactPin(
  workspaceId: string,
  input: { path: string; repo?: string; label?: string; fileKind?: string },
): WorkspacePin | null {
  if (!workspaceId) return null;
  const cleanPath = normalizeArtifactPath(input.path);
  if (!cleanPath) return null;
  const cleanRepo = input.repo?.trim() || undefined;
  const current = ensureCache();
  const list = current[workspaceId] ?? [];
  const existing = list.find(
    (pin) => pin.kind === 'artifact' && pin.path === cleanPath && (pin.repo || undefined) === cleanRepo,
  );
  if (existing) return existing;
  const fallbackLabel = cleanPath.split('/').pop() || cleanPath;
  const pin: WorkspacePin = {
    id: makeId(),
    kind: 'artifact',
    path: cleanPath,
    ...(cleanRepo ? { repo: cleanRepo } : {}),
    label: input.label?.trim() || fallbackLabel,
    ...(input.fileKind ? { fileKind: input.fileKind } : {}),
    createdAt: new Date().toISOString(),
  };
  const nextList = [...list, pin].slice(-MAX_PINS_PER_WORKSPACE);
  persist({ ...current, [workspaceId]: nextList });
  return pin;
}

export function removePin(workspaceId: string, pinId: string): void {
  if (!workspaceId) return;
  const current = ensureCache();
  const list = current[workspaceId];
  if (!list) return;
  const nextList = list.filter((pin) => pin.id !== pinId);
  if (nextList.length === list.length) return;
  persist({ ...current, [workspaceId]: nextList });
}

export function toggleSessionPin(workspaceId: string, rawUrl: string, label?: string): boolean {
  const url = normalizeSessionUrl(rawUrl);
  const existing = getWorkspacePins(workspaceId).find((pin) => pin.kind === 'session' && pin.url === url);
  if (existing) {
    removePin(workspaceId, existing.id);
    return false;
  }
  return Boolean(addSessionPin(workspaceId, url, label));
}

export function toggleArtifactPin(
  workspaceId: string,
  input: { path: string; repo?: string; label?: string; fileKind?: string },
): boolean {
  const cleanPath = normalizeArtifactPath(input.path);
  const cleanRepo = input.repo?.trim() || undefined;
  const existing = getWorkspacePins(workspaceId).find(
    (pin) => pin.kind === 'artifact' && pin.path === cleanPath && (pin.repo || undefined) === cleanRepo,
  );
  if (existing) {
    removePin(workspaceId, existing.id);
    return false;
  }
  return Boolean(addArtifactPin(workspaceId, input));
}

export function clearWorkspacePins(workspaceId: string): void {
  const current = ensureCache();
  if (!(workspaceId in current)) return;
  const next = { ...current };
  delete next[workspaceId];
  persist(next);
}

/** Resets the in-memory cache so tests with mocked localStorage stay isolated. */
export function resetPinStoreCacheForTest(): void {
  cache = null;
}

export function subscribeWorkspacePins(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWorkspacePins(workspaceId: string): readonly WorkspacePin[] {
  return useSyncExternalStore(
    subscribeWorkspacePins,
    () => getWorkspacePins(workspaceId),
    () => EMPTY_PINS,
  );
}
