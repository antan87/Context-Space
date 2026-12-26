import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CliWork } from './cli-work.js';

let dir: string;
let file: string;
const workspace = (name: string) => { mkdirSync(join(dir, name), { recursive: true }); return join(dir, name); };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cli-work-')); file = join(dir, 'home', 'cli-work.json'); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

it('remembers the newest work of each workspace, also for the next start of the app', () => {
  const [a, b] = [workspace('a'), workspace('b')];
  const work = new CliWork(() => file);
  expect(work.all().size).toBe(0);
  work.note(a, 200);
  work.note(b, 50);
  work.note(a, 100);
  expect([...new CliWork(() => file).all()]).toEqual([[a, 200], [b, 50]]);
});

it('says nothing of a workspace that was deleted, also when its terminal ends later', () => {
  const [a, b] = [workspace('a'), workspace('b')];
  const work = new CliWork(() => file);
  work.note(a, 1);
  work.forget(a);
  expect(work.all().size).toBe(0);
  rmSync(a, { recursive: true });
  work.note(a, 2);
  work.note(b, 3);
  expect([...work.all()]).toEqual([[b, 3]]);
});

it('carries on when its file is damaged or cannot be written', () => {
  const a = workspace('a');
  for (const text of ['{', 'null', '{"x":"y"}']) {
    writeFileSync(join(dir, 'damaged.json'), text);
    const work = new CliWork(() => join(dir, 'damaged.json'));
    expect(work.all().size).toBe(0);
    work.note(a, 5);
    expect(work.all().get(a)).toBe(5);
  }
  expect(() => new CliWork(() => join(dir, 'damaged.json', 'below-a-file.json')).note(a, 5)).not.toThrow();
});
