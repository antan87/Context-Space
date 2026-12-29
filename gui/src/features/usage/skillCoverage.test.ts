import { expect, it } from 'vitest';
import type { GlobalSkill } from '../../../../src/shared/global-skills.js';
import { coverage, matches, skillGroups, type SkillFilter } from './skillCoverage.js';
import type { ToolRow } from './tokenUsage.js';

const skill = (harness: GlobalSkill['harness'], name: string, fullTokens = 10): GlobalSkill => ({ harness, name, source: 'personal', indexTokens: 1, fullTokens });
const all = coverage([
  skill('claude', 'same'), skill('codex', 'same'), skill('claude', 'changed'), skill('codex', 'changed', 20),
  skill('claude', 'twice'), skill('claude', 'twice', 30), skill('codex', 'own'),
  skill('claude', 'copied'), skill('claude', 'copied'), skill('codex', 'copied'),
]);

it('finds shared skills, and those whose sizes differ between tools, not within one', () => {
  const names = (filter: SkillFilter) => all.filter((each) => matches(each, filter, 2)).map((each) => each.name);
  expect(names('shared')).toEqual(['same', 'changed', 'copied']);
  expect(names('one')).toEqual(['twice', 'own']);
  expect(names('differs')).toEqual(['changed']);
  expect(names('every')).toEqual(['same', 'changed', 'copied']);
  expect(all.filter((each) => matches(each, 'every', 3))).toEqual([]);
});

it('puts every skill in one group, with different sizes first', () => {
  const columns = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }, { id: 'pi', name: 'Pi' }] as ToolRow[];
  expect(skillGroups(all, columns).map((group) => [group.title, group.skills.map((each) => each.name)])).toEqual([
    ['In more than one tool', ['changed', 'copied', 'same']], ['Only in Claude', ['twice']], ['Only in Codex', ['own']],
  ]);
});
