import { describe, expect, it } from 'vitest';
import type { RoadHeld } from '../../../../src/shared/roads.js';
import { heldAnswers, heldQuestion, heldTitle } from './heldChange.js';

const held = (...asks: Array<Partial<RoadHeld['asks'][number]>>): RoadHeld => ({ id: 'h1', by: 'claude', at: '2026-12-24T10:00:00Z', goal: 'g', asks: asks.map((ask, i) => ({ kind: 'dropped', id: `s${i}`, title: `Step ${i}`, ...ask })) });
const says = (one: RoadHeld) => [heldTitle(one), heldQuestion(one, (text) => text), heldAnswers(one).yes, heldAnswers(one).no];

describe('a change that waits for a yes, in words', () => {
  it('names the one step, and counts more', () => {
    expect(says(held({}))).toEqual(['Claude wants to drop a step', 'Drop “Step 0”?', 'Yes, drop it', 'No, keep it']);
    expect(says(held({}, {}))).toEqual(['Claude wants to drop 2 steps', 'Drop 2 steps?', 'Yes, drop them', 'No, keep them']);
    expect(says(held({ kind: 'added' }))).toEqual(['Claude wants to add a step', 'Add “Step 0”?', 'Yes, add it', 'No, leave it out']);
    expect(says(held({ kind: 'rewritten', after: 'x' }))).toEqual(['Claude wants to change what a step is about', 'Change “Step 0”?', 'Yes, change it', 'No, leave it']);
    expect(says(held({ kind: 'moved', after: 'Docs' }))).toEqual(['Claude wants to move a step to another goal', 'Move “Step 0”?', 'Yes, move it', 'No, leave it']);
  });
  it('says a goal goes as one thing, with its steps', () => {
    expect(says(held({ id: 'g' }, {}, {}))).toEqual(['Claude wants to drop a goal', 'Drop this goal?', 'Yes, drop it', 'No, keep it']);
  });
  it('puts different changes in one sentence', () => {
    expect(says(held({}, { kind: 'added' }, { kind: 'moved' }))).toEqual(['Claude wants to drop a step, move a step to another goal and add a step', 'Make 3 changes to the plan?', 'Yes, do it', 'No, leave it']);
  });
});
