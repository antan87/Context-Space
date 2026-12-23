import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Hono } from 'hono';
import { registerPlanFileRoutes } from './plan-file-routes.js';
import { LocalStorageAdapter } from '../core/adapters/local-storage.js';
import { setActiveStorageProvider } from '../core/adapters/registry.js';
import { parsePlanFile } from '../core/plan/plan-file.js';

const check = vi.hoisted(() => ({ result: { overallStatus: 'pass', canProgress: true, repos: [{ headSha: 'abc1234def' }] } as unknown }));
vi.mock('../core/workspace/verify.js', () => ({ verifyWorkspace: vi.fn(async () => check.result) }));

const PLAN = `# Reports

Customers export their reports.

## Checkpoints

- [ ] Reports export to CSV
  Check: \`npm test\`
  - [ ] Write the CSV writer
  - [ ] Decide: Export archived reports?
    Suggested: Yes · No

## Notes

Keep it small.
`;

describe('plan routes', () => {
  let root: string;
  let app: Hono;
  const get = async () => (await app.request('/api/workspace/reports/plan')).json();
  const post = async (change: unknown) => {
    const response = await app.request('/api/workspace/reports/plan', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ change }),
    });
    return { status: response.status, body: await response.json() };
  };
  const file = async () => parsePlanFile(await fs.readFile(path.join(root, 'PLAN.md'), 'utf8'));

  beforeEach(async () => {
    setActiveStorageProvider(new LocalStorageAdapter());
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'plan-file-routes-')));
    await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({ id: 'reports', name: 'Reports', branchName: 'reports', repos: [], assistants: [], workspacePath: root }));
    await fs.writeFile(path.join(root, 'PLAN.md'), PLAN);
    app = new Hono();
    registerPlanFileRoutes(app, async (id) => (id === 'reports' ? root : null));
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it('reads the plan as the tab shows it: free text as written, checkpoints, decisions and what waits', async () => {
    const plan = await get();
    expect(plan).toMatchObject({
      file: 'PLAN.md', source: 'file', title: 'Reports', intro: 'Customers export their reports.',
      sections: [{ heading: 'Notes', body: 'Keep it small.' }],
      waiting: ['export-archived-reports'],
    });
    expect(plan.checkpoints[0]).toMatchObject({
      key: 'reports-export-to-csv', check: 'npm test', steps: [{ key: 'write-the-csv-writer', text: 'Write the CSV writer', done: false }],
      decisions: [{ key: 'export-archived-reports', question: 'Export archived reports?', suggested: ['Yes', 'No'], checkpoint: 'reports-export-to-csv' }],
    });
    expect((await app.request('/api/workspace/other/plan')).status).toBe(404);
  });

  it('sends the lines under a step as its detail, and a write elsewhere leaves PLAN.md byte for byte as it was apart from that write', async () => {
    const withDetail = PLAN.replace('  - [ ] Write the CSV writer\n', '  - [ ] Write the CSV writer\n    From you: "keep **every** column"\n');
    await fs.writeFile(path.join(root, 'PLAN.md'), withDetail);
    const plan = await get();
    expect(plan.checkpoints[0].steps[0]).toEqual({ key: 'write-the-csv-writer', text: 'Write the CSV writer', done: false, detail: 'From you: "keep **every** column"' });
    const answered = await post({ type: 'answer', key: 'export-archived-reports', answer: 'No', expected: 'Export archived reports?' });
    expect(answered.status).toBe(200);
    const after = await fs.readFile(path.join(root, 'PLAN.md'), 'utf8');
    const before = withDetail.split('\n');
    const changed = after.split('\n').filter((line) => !before.includes(line));
    expect(changed).toEqual(['  - [x] Decide: Export archived reports?', '    Answer: No']);
    expect(after.split('\n').filter((line) => !changed.includes(line))).toEqual(before.filter((line) => line !== '  - [ ] Decide: Export archived reports?'));
  });

  it('sends a fenced code block under a step whole in its detail, and a write elsewhere still leaves PLAN.md as it was', async () => {
    const detail = 'Keep this example:\n```ts\n  const csv = parse(input);\n\n\n  stream(csv);\n```\nThen close the stream.';
    const lines = detail.split('\n').map((line) => `    ${line}\n`).join('');
    const withCode = PLAN.replace('  - [ ] Write the CSV writer\n', `  - [ ] Write the CSV writer\n${lines}`);
    await fs.writeFile(path.join(root, 'PLAN.md'), withCode);
    const plan = await get();
    expect(plan.checkpoints[0].steps[0].detail).toBe(detail);
    expect((await post({ type: 'answer', key: 'export-archived-reports', answer: 'No', expected: 'Export archived reports?' })).status).toBe(200);
    const after = await fs.readFile(path.join(root, 'PLAN.md'), 'utf8');
    expect(after).toBe(withCode.replace('  - [ ] Decide: Export archived reports?', '  - [x] Decide: Export archived reports?').replace('    Suggested: Yes · No\n', '    Suggested: Yes · No\n    Answer: No\n'));
  });

  it('ticks a step and answers a decision as the user, and says what changed', async () => {
    const ticked = await post({ type: 'tick', key: 'write-the-csv-writer', done: true, expected: 'Write the CSV writer' });
    expect(ticked).toMatchObject({ status: 200, body: { message: 'Ticked "Write the CSV writer".' } });
    expect(ticked.body.plan.checkpoints[0].steps[0].done).toBe(true);
    await post({ type: 'answer', key: 'export-archived-reports', answer: 'Yes', expected: 'Export archived reports?' });
    const plan = await get();
    expect(plan.waiting).toEqual([]);
    expect(plan.changes.map((change: { by: string; action: string; text: string }) => `${change.by} ${change.action} ${change.text}`)).toEqual([
      'user answered Export archived reports?', 'user ticked Write the CSV writer',
    ]);
  });

  it('ticks a checkpoint with a check only once the check passes, and keeps its proof', async () => {
    check.result = { overallStatus: 'fail', canProgress: false, repos: [{ headSha: 'abc1234def' }] };
    const failed = await post({ type: 'tick', key: 'reports-export-to-csv', done: true, expected: 'Reports export to CSV' });
    expect(failed).toMatchObject({ status: 400, body: { error: expect.stringContaining('stays open: its check failed') } });
    expect((await file()).checkpoints[0]!.done).toBe(false);
    expect((await get()).checkpoints[0].proof).toMatchObject({ canProgress: false, lastVerificationSha: 'abc1234def' });
    check.result = { overallStatus: 'pass', canProgress: true, repos: [{ headSha: 'abc1234def' }] };
    expect((await post({ type: 'tick', key: 'reports-export-to-csv', done: true, expected: 'Reports export to CSV' })).status).toBe(200);
    expect((await file()).checkpoints[0]!.done).toBe(true);
  });

  it('reopens a checkpoint with what is wrong as a step under it', async () => {
    await fs.writeFile(path.join(root, 'PLAN.md'), PLAN.replace('- [ ] Reports export to CSV', '- [x] Reports export to CSV'));
    const reopened = await post({ type: 'reopen', key: 'reports-export-to-csv', reason: 'The file has no header row', expected: 'Reports export to CSV' });
    expect(reopened).toMatchObject({ status: 200, body: { message: 'Reopened "Reports export to CSV".' } });
    const checkpoint = (await file()).checkpoints[0]!;
    expect(checkpoint.done).toBe(false);
    expect(checkpoint.steps.map((step) => step.text)).toEqual(['Write the CSV writer', 'Reopened: The file has no header row']);
  });

  it('refuses a change to a line that changed since the tab read it', async () => {
    await fs.writeFile(path.join(root, 'PLAN.md'), PLAN.replace('Write the CSV writer', 'Write the CSV writer and reader'));
    const stale = await post({ type: 'tick', key: 'write-the-csv-writer', done: true, expected: 'Write the CSV writer' });
    expect(stale.status).toBe(404);
    expect(stale.body.error).toMatch(/Read the plan again/);
  });

  it('adds a step and a decision under a checkpoint', async () => {
    await post({ type: 'add', step: 'Add the button', checkpoint: 'reports-export-to-csv' });
    await post({ type: 'decide', decision: { question: 'Which delimiter?', suggested: ['Comma'] }, checkpoint: 'reports-export-to-csv' });
    const checkpoint = (await file()).checkpoints[0]!;
    expect(checkpoint.steps.map((step) => step.text)).toEqual(['Write the CSV writer', 'Add the button']);
    expect(checkpoint.decisions.map((decision) => decision.question)).toEqual(['Export archived reports?', 'Which delimiter?']);
    expect((await post({ type: 'add', step: '' })).status).toBe(400);
  });

  it('answers a decision directly via POST /api/workspace/:id/plan/decisions/:key/answer and updates PLAN.md on disk', async () => {
    const res = await app.request('/api/workspace/reports/plan/decisions/export-archived-reports/answer', {
      method: 'POST',
      body: JSON.stringify({ answer: 'Yes, include archived' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toBe('Answered "Export archived reports?".');
    expect(body.plan.waiting).toEqual([]);
    const updatedPlan = await file();
    const dec = updatedPlan.checkpoints[0]?.decisions[0];
    expect(dec?.done).toBe(true);
    expect(dec?.answer).toBe('Yes, include archived');

    // 404 when decision key is not found
    const missing = await app.request('/api/workspace/reports/plan/decisions/non-existent-key/answer', {
      method: 'POST',
      body: JSON.stringify({ answer: 'Some answer' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(missing.status).toBe(404);

    // 409 when expected does not match current plan question
    const conflict = await app.request('/api/workspace/reports/plan/decisions/export-archived-reports/answer', {
      method: 'POST',
      body: JSON.stringify({ answer: 'No', expected: 'Stale question from yesterday?' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(conflict.status).toBe(409);

    // 400 when answer is blank
    const blank = await app.request('/api/workspace/reports/plan/decisions/export-archived-reports/answer', {
      method: 'POST',
      body: JSON.stringify({ answer: '   ' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(blank.status).toBe(400);
  });

  it('ticks and unticks a step directly via POST /api/workspace/:id/plan/steps/:key/tick', async () => {
    // Tick with auto-resolved expected
    const res = await app.request('/api/workspace/reports/plan/steps/write-the-csv-writer/tick', {
      method: 'POST',
      body: JSON.stringify({ done: true }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toBe('Ticked "Write the CSV writer".');
    expect(body.plan.checkpoints[0]?.steps[0]?.done).toBe(true);

    const onDisk = await file();
    expect(onDisk.checkpoints[0]?.steps[0]?.done).toBe(true);

    // Untick with explicit expected
    const untick = await app.request('/api/workspace/reports/plan/steps/write-the-csv-writer/tick', {
      method: 'POST',
      body: JSON.stringify({ done: false, expected: 'Write the CSV writer' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(untick.status).toBe(200);
    const untickBody = await untick.json();
    expect(untickBody.message).toBe('Unticked "Write the CSV writer".');
    expect(untickBody.plan.checkpoints[0]?.steps[0]?.done).toBe(false);

    // 404 when step key does not exist
    const missing = await app.request('/api/workspace/reports/plan/steps/non-existent-step/tick', {
      method: 'POST',
      body: JSON.stringify({ done: true }),
      headers: { 'content-type': 'application/json' },
    });
    expect(missing.status).toBe(404);

    // 409 when expected does not match
    const conflict = await app.request('/api/workspace/reports/plan/steps/write-the-csv-writer/tick', {
      method: 'POST',
      body: JSON.stringify({ done: true, expected: 'Outdated step wording' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(conflict.status).toBe(409);
  });

  it('runs a checkpoint check via POST /api/workspace/:id/plan/checkpoints/:key/check', async () => {
    check.result = { overallStatus: 'pass', canProgress: true, repos: [{ headSha: 'abc1234def' }] };
    const res = await app.request('/api/workspace/reports/plan/checkpoints/reports-export-to-csv/check', {
      method: 'POST',
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toBe('The check passed.');
    expect(body.plan.checkpoints[0]?.proof).toMatchObject({ canProgress: true });

    // 404 when checkpoint key does not exist
    const missing = await app.request('/api/workspace/reports/plan/checkpoints/non-existent-checkpoint/check', {
      method: 'POST',
    });
    expect(missing.status).toBe(404);
  });

  it('says which step is worked on now, sends it with the plan, and clears it when the step is ticked', async () => {
    const postNow = (body: unknown) => app.request('/api/workspace/reports/plan/now', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await get()).now).toBeNull();
    const set = await postNow({ key: 'write-the-csv-writer' });
    expect(set.status).toBe(200);
    const body = await set.json();
    expect(body.message).toBe('Working on "Write the CSV writer" now.');
    expect(body.plan.now).toMatchObject({ key: 'write-the-csv-writer', by: 'user' });
    expect(await fs.readFile(path.join(root, 'PLAN.md'), 'utf8')).toBe(PLAN);

    expect((await postNow({ key: 'export-archived-reports' })).status).toBe(400);
    expect((await postNow({ key: 'reports-export-to-csv' })).status).toBe(400);
    expect((await postNow({ key: 'nothing-like-it' })).status).toBe(404);
    expect((await postNow({ nonsense: true })).status).toBe(400);

    await post({ type: 'tick', key: 'write-the-csv-writer', done: true, expected: 'Write the CSV writer' });
    expect((await get()).now).toBeNull();

    await postNow({ key: 'write-the-csv-writer' });
    const cleared = await (await postNow({ clear: true })).json();
    expect(cleared.plan.now).toBeNull();
  });

  describe('an item longer than 300 characters', () => {
    const long = (label: string) => `${label} ${'and the long tail of what it must cover, '.repeat(30)}end`.slice(0, 1200);
    const LONG_STEP = long('Write the long step');
    const LONG_DECISION = long('Decide the long question');
    const LONG_CP = long('Long checkpoint');
    const LONG_PLAN = `# Reports

## Checkpoints

- [ ] ${LONG_CP}
  - [ ] ${LONG_STEP}
  - [ ] Decide: ${LONG_DECISION}
    Suggested: Yes · No
`;
    const keys = async () => {
      const plan = await get();
      return { step: plan.checkpoints[0].steps[0].key as string, decision: plan.checkpoints[0].decisions[0].key as string, checkpoint: plan.checkpoints[0].key as string };
    };
    const raw = (url: string, body: unknown) => app.request(`/api/workspace/reports/plan${url}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    beforeEach(async () => { await fs.writeFile(path.join(root, 'PLAN.md'), LONG_PLAN); });

    it('ticks, answers and reopens through the change route with the full text echoed', async () => {
      expect(LONG_STEP.length).toBeGreaterThan(1000);
      const k = await keys();
      expect((await post({ type: 'tick', key: k.step, done: true, expected: LONG_STEP })).status).toBe(200);
      expect((await post({ type: 'answer', key: k.decision, answer: 'Yes', expected: LONG_DECISION })).status).toBe(200);
      const done = await file();
      expect(done.checkpoints[0]!.steps[0]!.done).toBe(true);
      expect(done.checkpoints[0]!.decisions[0]!.answer).toBe('Yes');
      await fs.writeFile(path.join(root, 'PLAN.md'), LONG_PLAN.replace('- [ ] ' + LONG_CP, '- [x] ' + LONG_CP));
      const reopened = await post({ type: 'reopen', key: k.checkpoint, reason: 'Needs another look', expected: LONG_CP });
      expect(reopened.status).toBe(200);
      expect((await file()).checkpoints[0]!.done).toBe(false);
    });

    it('answers and ticks through the direct routes with the full text echoed, and without it', async () => {
      const k = await keys();
      expect((await raw(`/decisions/${k.decision}/answer`, { answer: 'Yes', expected: LONG_DECISION })).status).toBe(200);
      expect((await raw(`/steps/${k.step}/tick`, { done: true, expected: LONG_STEP })).status).toBe(200);
      expect((await raw(`/steps/${k.step}/tick`, { done: false })).status).toBe(200);
      const plan = await file();
      expect(plan.checkpoints[0]!.decisions[0]!.answer).toBe('Yes');
      expect(plan.checkpoints[0]!.steps[0]!.done).toBe(false);
    });

    it('still answers 409 when a long line changed since it was read', async () => {
      const k = await keys();
      await fs.writeFile(path.join(root, 'PLAN.md'), LONG_PLAN.replace(`- [ ] ${LONG_STEP}`, `- [ ] ${LONG_STEP} (changed)`));
      expect((await raw(`/steps/${k.step}/tick`, { done: true, expected: LONG_STEP })).status).toBe(409);
      expect((await post({ type: 'tick', key: k.step, done: true, expected: LONG_STEP })).status).toBe(409);
      await fs.writeFile(path.join(root, 'PLAN.md'), LONG_PLAN.replace(`Decide: ${LONG_DECISION}`, `Decide: ${LONG_DECISION} (changed)`));
      expect((await raw(`/decisions/${k.decision}/answer`, { answer: 'Yes', expected: LONG_DECISION })).status).toBe(409);
      expect((await post({ type: 'answer', key: k.decision, answer: 'Yes', expected: LONG_DECISION })).status).toBe(409);
      await fs.writeFile(path.join(root, 'PLAN.md'), LONG_PLAN.replace('- [ ] ' + LONG_CP, '- [x] ' + LONG_CP + ' (changed)'));
      expect((await post({ type: 'reopen', key: k.checkpoint, reason: 'x', expected: LONG_CP })).status).toBe(409);
    });

    it('adds a step, a decision and a reopen reason of about 1,200 characters, whole', async () => {
      const k = await keys();
      const text = (label: string) => `${label} ${'spelled out in full, '.repeat(60)}`.slice(0, 1200).trim();
      const step = text('A typed long step');
      expect((await post({ type: 'add', step, checkpoint: k.checkpoint })).status).toBe(200);
      const decision = { question: text('A typed long question'), ifNoAnswer: text('Then do the long default'), suggested: [text('A long suggested answer')] };
      expect((await post({ type: 'decide', decision, checkpoint: k.checkpoint })).status).toBe(200);
      const cp = (await file()).checkpoints[0]!;
      expect(cp.steps.map((s) => s.text)).toContain(step);
      const added = cp.decisions.find((d) => d.question === decision.question)!;
      expect(added.suggested).toEqual(decision.suggested);
      expect(await fs.readFile(path.join(root, 'PLAN.md'), 'utf8')).toContain(`If no answer: ${decision.ifNoAnswer}`);
      await fs.writeFile(path.join(root, 'PLAN.md'), LONG_PLAN.replace('- [ ] ' + LONG_CP, '- [x] ' + LONG_CP));
      const reason = text('What is wrong');
      expect((await post({ type: 'reopen', key: k.checkpoint, reason, expected: LONG_CP })).status).toBe(200);
      expect((await file()).checkpoints[0]!.steps.map((s) => s.text)).toContain(`Reopened: ${reason}`);
    });

    it('says "Keep it to 2000 characters or fewer." for any typed string over the limit, on every route', async () => {
      const k = await keys();
      const tooLong = 'y'.repeat(2001);
      const message = 'Keep it to 2000 characters or fewer.';
      const cases = [
        await post({ type: 'add', step: tooLong }),
        await post({ type: 'decide', decision: { question: tooLong } }),
        await post({ type: 'decide', decision: { question: 'ok', suggested: [tooLong] } }),
        await post({ type: 'answer', key: k.decision, answer: tooLong, expected: LONG_DECISION }),
        { status: (await raw(`/decisions/${k.decision}/answer`, { answer: tooLong })).status, body: { error: message } },
      ];
      for (const c of cases) { expect(c.status).toBe(400); expect(c.body.error).toBe(message); }
      // a reopen reason is written as "Reopened: <reason>" on one line, so it keeps 10 characters back and says the true number
      const reopen = await post({ type: 'reopen', key: k.checkpoint, reason: tooLong, expected: LONG_CP });
      expect(reopen).toMatchObject({ status: 400, body: { error: 'Keep it to 1990 characters or fewer.' } });
      const direct = await (await raw(`/decisions/${k.decision}/answer`, { answer: tooLong })).json();
      expect(direct.error).toBe(message);
    });

    it('still refuses a body over the 64 kB limit', async () => {
      const k = await keys();
      const huge = 'x'.repeat(70_000);
      expect((await raw(`/steps/${k.step}/tick`, { done: true, expected: huge })).status).toBe(413);
      expect((await raw('', { change: { type: 'tick', key: k.step, done: true, expected: huge } })).status).toBe(413);
      expect((await raw(`/decisions/${k.decision}/answer`, { answer: 'Yes', expected: huge })).status).toBe(413);
    });
  });
});
