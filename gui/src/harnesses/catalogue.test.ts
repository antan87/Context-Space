import { describe, expect, it } from 'vitest';
import { HARNESSES } from '../../../src/harnesses/registry.js';
import { HARNESS_IDS } from '../../../src/harnesses/ids.js';
import { CHAT_HARNESSES } from '../../../src/agent/acp/catalogue.js';
import { HARNESS_LOOK, HARNESSES_IN_ORDER, harnessIn, harnessOf } from './catalogue.js';

describe('the GUI harness catalogue', () => {
  it('follows the registry: same harnesses, same order', () => {
    expect(Object.keys(HARNESSES)).toEqual([...HARNESS_IDS]);
    expect(HARNESSES_IN_ORDER.map((harness) => harness.id)).toEqual([...HARNESS_IDS]);
  });

  it('marks exactly the harnesses the backend runs in the chat or lists sessions for', () => {
    expect(new Set(HARNESS_IDS.filter((id) => HARNESS_LOOK[id].chat))).toEqual(new Set(Object.keys(CHAT_HARNESSES)));
    for (const id of HARNESS_IDS) expect(HARNESS_LOOK[id].history, id).toBe(HARNESSES[id].history);
  });

  it('resumes a session with the registry\'s own command', () => {
    for (const id of HARNESS_IDS) {
      const { binary, resumeArgs } = HARNESSES[id];
      expect(HARNESS_LOOK[id].cli, id).toBe(binary);
      expect(HARNESS_LOOK[id].resumeCommand('abc'), id).toBe([binary, ...resumeArgs('abc')].join(' '));
    }
  });

  it('names a harness by id, product name or alias, and only then', () => {
    expect(['claude', 'Claude Code', 'Antigravity (agy)', 'agy', 'OpenAI', 'GitHub Copilot'].map(harnessOf))
      .toEqual(['claude', 'claude', 'antigravity', 'antigravity', 'codex', 'copilot']);
    expect(harnessOf('shell')).toBeUndefined();
    expect(harnessOf('')).toBeUndefined();
    expect(harnessIn('claude-reviewer')).toBe('claude');
    expect(harnessIn('Codex (review)')).toBe('codex');
    expect(harnessIn('developer')).toBeUndefined();
  });
});
