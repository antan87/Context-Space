import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentSettings } from './agent-settings.js';
import type { ChatHost } from './chat-host.js';

const root = mkdtempSync(join(tmpdir(), 'chat-settings-'));
const settings = () => new AgentSettings({} as ChatHost, () => root);
const model = { current: 'a', options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }] };
const effort = { current: 'high', options: [{ value: 'high', label: 'High' }] };

afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { force: true, recursive: true });
});

it('keeps preferences independent of reported defaults and catalog expiry', () => {
  vi.useFakeTimers();
  const first = settings();
  first.rememberChoice('codex', { model: 'b' });
  first.rememberChoice('codex', { effort: 'high' });
  first.learn('codex', model, effort);
  const reopened = settings();
  expect(reopened.known('codex')).toEqual({ model, effort });
  reopened.known('codex')!.model!.options.pop();
  expect(reopened.known('codex')?.model).toEqual(model);
  expect(reopened.preferred('claude')).toEqual({});
  vi.advanceTimersByTime(86_400_000);
  expect(reopened.known('codex')).toBeUndefined();
  expect(reopened.preferred('codex')).toEqual({ model: 'b', effort: 'high' });
});

it('recovers after a damaged catalog and remembers each workspace before the global fallback', () => {
  const first = settings();
  first.learn('codex', model, null);
  writeFileSync(join(root, 'agent-settings.json'), '{"catalog":');
  const next = settings();
  expect(next.known('codex')).toBeUndefined();
  next.rememberLastAgent('/first', 'codex');
  next.rememberLastAgent('/other', 'claude');
  const reopened = settings();
  expect(reopened.lastAgent('/first')).toBe('codex');
  expect(reopened.lastAgent('/new')).toBe('claude');
  expect(reopened.lastAgent('/first', new Set(['claude']))).toBe('claude');
  expect(reopened.lastAgent('/first', new Set(['antigravity']))).toBeUndefined();
});
