import { describe, expect, it } from 'vitest';
import { workedElsewhere } from './workedElsewhere.js';

const workspace = (branchName: string, createdAt = '2026-01-01T00:00:00Z', archivedAt?: string) => ({ branchName, createdAt, archivedAt });
const [a, b, c] = [workspace('a'), workspace('b'), workspace('c')];
const at = (day: number) => Date.UTC(2026, 1, day);
const all = [a, b, c];

describe('only looking', () => {
  it('names the workspace the person last wrote in, when another one is open', () => {
    const summaries = { a: { saidAt: at(3) }, b: { saidAt: at(5) }, c: {} };
    expect(workedElsewhere(all, a, summaries)).toBe(b);
    expect(workedElsewhere(all, c, summaries)).toBe(b);
    expect(workedElsewhere(all, b, summaries)).toBeUndefined();
  });

  it('is over as soon as they write in the open one', () => {
    expect(workedElsewhere(all, a, { b: { saidAt: at(5) } }, at(6))).toBeUndefined();
  });

  it('does not count what an AI does by itself', () => {
    expect(workedElsewhere(all, a, { a: { saidAt: at(3) }, b: { saidAt: at(2), lastAt: at(9), cliAt: at(9), workedAt: at(9) } })).toBeUndefined();
  });

  it('takes a workspace that was just made for new work', () => {
    const made = workspace('new', '2026-02-20T00:00:00Z');
    expect(workedElsewhere([...all, made], made, { b: { saidAt: at(5) } })).toBeUndefined();
  });

  it('says nothing before it is known, of an archived record, or with nobody to go back to', () => {
    expect(workedElsewhere(all, a, undefined)).toBeUndefined();
    expect(workedElsewhere(all, a, {})).toBeUndefined();
    expect(workedElsewhere(all, workspace('old', undefined, '2026-01-05'), { b: { saidAt: at(5) } })).toBeUndefined();
    expect(workedElsewhere([a, workspace('gone', undefined, '2026-01-05')], a, { gone: { saidAt: at(5) } })).toBeUndefined();
  });
});
