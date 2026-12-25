import { describe, expect, it } from 'vitest';
import type { RoadGoal, RoadSurprise, RoadsView } from '../../../../../src/shared/roads.js';
import { shortTitle, askWhy, bendLabel, bendNote, goalStatus, goalWho, headline, subline, surpriseTitle, whoWithin } from './roadWords.js';

const NOW = new Date(2026, 11, 24, 12).getTime();
const goal = (over: Partial<RoadGoal> = {}): RoadGoal => ({ id: 'g', title: 'Goal', done: false, finished: [], finishedBefore: 0, next: [], loose: 0, ...over });
const step = (origin: 'plan' | 'asked' | 'added') => ({ id: origin, title: origin, at: new Date(NOW).toISOString(), by: 'claude', origin });
const surprise = (over: Partial<RoadSurprise> = {}): RoadSurprise => ({ id: '1', kind: 'dropped', size: 'big', goal: 'g', at: new Date(NOW).toISOString(), by: 'claude', items: [{ id: 's', title: 'Export button' }], back: 'restore', ...over });
const roads = (goals: RoadGoal[], surprises: RoadSurprise[] = []): RoadsView => ({ dbId: 'x', revision: 1, from: new Date(NOW - 7 * 86_400_000).toISOString(), to: new Date(NOW).toISOString(), goals, surprises, known: [], quiet: { open: 0, done: 0 }, held: [], askFirst: { on: [], week: { dropped: 0, rewritten: 0, moved: 0, added: 0 } } });

describe('the words of the roads', () => {
  it('leads with what is finished and what left the plan, the big ones first', () => {
    expect(headline(roads([goal()]))).toBe('Nothing finished yet');
    expect(headline(roads([goal({ finishedBefore: 2 })]))).toBe('Nothing new finished');
    expect(headline({ ...roads([]), quiet: { open: 0, done: 7 } })).toBe('All 7 goals are finished');
    expect(headline({ ...roads([]), quiet: { open: 2, done: 7 } })).toBe('Nothing new');
    expect(headline(roads([goal({ finished: [step('plan')] })]))).toBe('1 step finished, no surprises');
    expect(headline(roads([goal({ finished: [step('plan'), step('asked')] })], [surprise(), surprise({ size: 'small' })]))).toBe('2 steps finished, 1 surprise');
    expect(headline(roads([goal({ finished: [step('plan')] })], [surprise({ size: 'small' })]))).toBe('1 step finished, 1 small surprise');
    expect(headline(roads([goal()], [surprise(), surprise()]))).toBe('2 surprises');
  });

  it('says who each finished step came from, and leaves out what is none', () => {
    expect(subline(roads([goal({ finished: [step('plan'), step('asked'), step('added')] })], [surprise()]), NOW)).toMatch(/: 1 was in your plan, you asked for 1 and the agents added 1\.$/);
    expect(subline(roads([goal({ finished: [step('plan')] })]), NOW)).toMatch(/: 1 was in your plan\.$/);
    expect(subline(roads([]), NOW)).toMatch(/nothing has changed\.$/);
    expect(subline(roads([goal()]), NOW)).toMatch(/the plan is as you know it\.$/);
  });

  it('names each kind of surprise, by its agent', () => {
    expect(surpriseTitle(surprise())).toBe('Claude dropped a step from your plan');
    expect(surpriseTitle(surprise({ items: [] }))).toBe('Claude dropped a goal from your plan');
    expect(surpriseTitle(surprise({ kind: 'moved', by: 'codex', items: [{ id: 'a', title: 'a' }, { id: 'b', title: 'b' }] }))).toBe('Codex moved 2 steps to another goal');
    expect(bendLabel([surprise()])).toBe('1 step dropped');
    expect(bendLabel([surprise(), surprise()])).toBe('2 surprises');
    expect(bendLabel([surprise({ kind: 'chose', after: 'Only 2 stay open' })])).toBe('Only 2 stay open');
    expect(bendNote([surprise()])).toBe('No reason given');
    expect(bendNote([surprise({ why: 'x' })])).toBe('With a reason');
  });

  it('says who is on a goal, and whose turn it is', () => {
    expect(goalWho(goal({ next: [{ id: 'a', title: 'a', agents: ['claude', 'codex'] }] }))).toBe('Claude and Codex are on it');
    expect(goalWho(goal({ next: [{ id: 'a', title: 'a', yours: true }] }))).toBe('Waits for you');
    expect(goalWho(goal({ done: true }))).toBe('All steps are finished');
    expect(goalStatus(goal({ gone: true }), 1)).toBe('No longer in the plan');
    expect(goalStatus(goal({ finishedBefore: 2 }), 0)).toBe('');
  });

  it('shortens a long step to what it is about, past the codes and notes before it', () => {
    expect(shortTitle('Priority 1 (owner, 17 Dec: pretty important) · Resume a past session in the new chat, for Claude and Codex: from Sessions')).toBe('Resume a past session in the new chat, for Claude and Codex');
    expect(shortTitle('1e: Review joins the code window')).toBe('Review joins the code window');
    expect(shortTitle('Later (owner, 14 Dec: another time). Keep only what people use around the chat: the chat comes first')).toBe('Keep only what people use around the chat');
    expect(shortTitle('Write the CSV writer')).toBe('Write the CSV writer');
    expect(shortTitle('A · B')).toBe('A · B');
  });

  it('names an agent inside a sentence', () => {
    expect(['ai', 'claude'].map(whoWithin)).toEqual(['the AI', 'Claude']);
  });

  it('prepares a question the person can send as it is or finish', () => {
    expect(askWhy(surprise())).toBe('Why did you drop "Export button" from the plan? ');
  });
});
