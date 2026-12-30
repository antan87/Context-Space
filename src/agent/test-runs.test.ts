import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestTimes, testCommand, testCounts } from './test-runs.js';

describe('testCommand', () => {
  it.each([
    ['npm test', 'npm test'],
    ['npm --prefix gui run test:screens', 'npm --prefix gui run test:screens'],
    ['CI=1 timeout 60 npx vitest run src/a.test.ts --maxWorkers=2 2>&1 | tail -5', 'CI=1 vitest run src/a.test.ts'],
    ['export SHARD=2; npm test', 'SHARD=2 && npm test'],
    ['npx vitest run src/a.test.ts --reporter dot > /tmp/log', 'vitest run src/a.test.ts'],
    ['cd /work/app/gui && npx playwright test -g "a | b; c" --workers 1', 'cd /work/app/gui && playwright test -g "a | b; c"'],
    ['env -u HOME python3 -m pytest tests', '-u HOME pytest tests'],
    ['npm run build && npm test; git status', 'npm run build && npm test'],
    ['cd gui && npm test && cd .. && git status', 'cd gui && npm test'],
    ["python3 - <<'E'\nnpm test\nE\nnpx jest", 'jest'],
  ])('%s', (command, same) => expect(testCommand(command)).toBe(same));

  it.each([
    'npm run build', 'grep "playwright test" ci.yml', 'npx playwright test --list', 'npx vitest --version', 'echo npm test', 'pytest --collect-only', 'python -m pytest --co -q',
    'cargo test --no-run', 'go test -c ./...', 'npx jest --listTests',
    'git commit -m "npm test && vitest"', "cat > run.sh <<'E'\nnpm test\nE", 'npm install vitest', 'Read the tests', '', '"', "npx vitest run 'open".slice(0, 3),
  ])('no tests: %s', (command) => expect(testCommand(command)).toBeUndefined());

  it('tells runs of other tests apart', () => {
    const commands = ['npx vitest run a', 'npx vitest run b', 'npx vitest run a --shard=1/2', 'npx vitest run a -t draft', 'cd gui && npx vitest run a',
      'cd one/gui && npx vitest run a', 'cd two/gui && npx vitest run a', 'SHARD=1 npx vitest run a', 'SHARD=2 npx vitest run a', 'F=1; npx vitest run a',
      `npx vitest run ${'long '.repeat(200)}a`, `npx vitest run ${'long '.repeat(200)}b`];
    expect(new Set(commands.map(testCommand)).size).toBe(commands.length);
  });

  it('is quick for a command that never ends its quotes', () => {
    const start = performance.now();
    testCommand(`npm test ${'"a\\'.repeat(20_000)}`);
    testCommand(`npm test ${'<<E\n'.repeat(5_000)}`);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe('testCounts', () => {
  it.each([
    ['vitest', ' Test Files  1 failed | 2 passed (3)\n      Tests  1 failed | 11 passed | 2 skipped (14)', { passed: 11, failed: 1 }],
    ['jest', 'Test Suites: 1 passed, 1 total\nTests:       2 failed, 5 passed, 7 total', { passed: 5, failed: 2 }],
    ['playwright', '  2 failed\n    [chromium] › a.spec.ts:1:1 › a\n  1 flaky\n  55 passed (4.0m)', { passed: 55, failed: 2 }],
    ['pytest', '=========== 1 failed, 5 passed, 1 error in 1.20s ===========', { passed: 5, failed: 2 }],
    ['pytest -q', '5 passed in 0.12s', { passed: 5, failed: 0 }],
    ['node', 'ℹ tests 4\nℹ pass 3\nℹ fail 1', { passed: 3, failed: 1 }],
    ['cargo', 'test result: ok. 3 passed; 0 failed; 0 ignored\ntest result: ok. 3 passed; 0 failed; 0 ignored', { passed: 6, failed: 0 }],
    ['node, two runs', '# pass 3\n# fail 0\n# duration_ms 10.5\n# pass 4\n# fail 0\n# duration_ms 12', { passed: 7, failed: 0 }],
    ['node, only what grep kept', '# pass 3\n# fail 0\n# pass 4\n# fail 0', { passed: 7, failed: 0 }],
    ['playwright, two runs with as many failures', '  1 failed\n    a.spec.ts\n  55 passed (4.0m)\n  1 failed\n    b.spec.ts\n  20 passed (1.0m)', { passed: 75, failed: 2 }],
    ['two halves', '  57 passed (4.0m)\n  57 passed (2.9m)', { passed: 114, failed: 0 }],
  ])('%s', (_, output, counts) => expect(testCounts(output)).toEqual(counts));

  it.each([
    ['no summary', '✓ test 1\n✓ test 2'],
    ['the same summary twice', 'Tests  5 passed (5)\nTests  5 passed (5)'],
    ['only failures twice', 'Tests  2 failed (2)\nTests  2 failed (2)'],
    ['only failures twice, playwright', '  2 failed\n    a.spec.ts\n  2 failed\n    a.spec.ts'],
    ['node told twice', 'ℹ tests 3\nℹ pass 3\nℹ fail 0\nℹ duration_ms 9.1\n\nℹ tests 3\nℹ pass 3\nℹ fail 0\nℹ duration_ms 9.1'],
    ['words about tests', 'All 80 tests passed\nit has 3 passed checks'],
    ['nothing ran', 'Tests  2 skipped (2)'],
  ])('says nothing: %s', (_, output) => expect(testCounts(output)).toBeUndefined());
});

it('testCounts is quick for a line of only digits', () => {
  const start = performance.now();
  testCounts('1'.repeat(64_000));
  expect(performance.now() - start).toBeLessThan(1_000);
});

describe('TestTimes', () => {
  let folder: string;
  beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'ctxspace-times-')); });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('knows the last time after a restart, per workspace, and forgets it with the chats', () => {
    const times = new TestTimes((cwd) => join(folder, cwd));
    times.took('a', 'npm test', 10, 1);
    times.took('a', 'npm test', 12, 3);
    // What an earlier run wrote came late.
    times.took('a', 'npm test', 99, 2);
    expect(times.last('b', 'npm test')).toBeUndefined();
    expect(new TestTimes((cwd) => join(folder, cwd)).last('a', 'npm test')).toBe(12);
    rmSync(join(folder, 'a'), { recursive: true });
    times.forget('a');
    expect(times.last('a', 'npm test')).toBeUndefined();
  });

  it('keeps the newest, and starts again from a damaged file', () => {
    const times = new TestTimes(() => folder);
    for (let i = 0; i < 205; i += 1) {
      times.took('a', `vitest run ${i}`, 1, i);
      // As long as before, but just now.
      times.took('a', 'npm test', 5, i);
    }
    expect(JSON.parse(readFileSync(join(folder, 'test-times.json'), 'utf8'))).toHaveLength(200);
    expect(times.last('a', 'vitest run 0')).toBeUndefined();
    expect(new TestTimes(() => folder).last('a', 'npm test')).toBe(5);
    writeFileSync(join(folder, 'test-times.json'), '{"a":');
    expect(new TestTimes(() => folder).last('a', 'vitest run 204')).toBeUndefined();
  });

  it('keeps no command, as one can have a password in it', () => {
    new TestTimes(() => folder).took('a', 'TOKEN=hunter2 npm test', 5, 1);
    expect(readFileSync(join(folder, 'test-times.json'), 'utf8')).not.toContain('hunter2');
  });

  it('works without a folder, and when nothing can be written', () => {
    writeFileSync(join(folder, 'file'), '');
    for (const times of [new TestTimes(() => undefined), new TestTimes(() => join(folder, 'file', 'sub'))]) {
      times.took('a', 'npm test', 3, 1);
      expect(times.last('a', 'npm test')).toBe(3);
    }
  });
});
