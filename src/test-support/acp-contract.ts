/**
 * What every chat agent must do over ACP, tested against a pretend agent in a process of its own. Each agent has its own
 * test file (`src/agent/acp/contract.<agent>.test.ts`), so that they run side by side.
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AcpCliAdapter, prepareConversationAdapter } from '../agent/AcpCliAdapter.js';
import { Conversations } from '../agent/conversations.js';
import type { ConversationAgent } from '../agent/acp/catalogue.js';
import type { ConversationEntry } from '../agent/conversation-types.js';
import { MCP_ADAPTER_SERVER_NAME, MCP_ROLE_CEILING_ENV } from '../utils/constants.js';

const fake = fileURLToPath(new URL('../agent/fixtures/fake-acp-agent.mjs', import.meta.url));
interface ContractProfile {
  modes: { id: string; name: string }[];
  editModeId: string;
  modelOptions: { value: string; name: string }[];
  effort: { id: string; initialValue: string; options: { value: string; name: string }[]; noEffortModel: string };
  loginProbe?: { exitCode: number; stdout: string };
  capabilityProbe?: { exitCode: number; stdout: string };
  quotaReply?: string;
  reportsLimits?: boolean;
  reportsQuota?: boolean;
  reportsCliQuota?: boolean;
  sandboxAllowScope: 'once' | 'turn';
  sessionMetadata?: Record<string, unknown>;
  disabledRegistrations: string[];
}
const sessionId = '123e4567-e89b-12d3-a456-426614174000';
const codexConfig = { model: 'fixture', mcp_servers: { external: { command: 'external' } } };

export const testAcpContract = (agent: ConversationAgent) => describe(`${agent} ACP contract`, () => {
  const profilePath = fileURLToPath(new URL(`../agent/fixtures/acp-profiles/${agent}.json`, import.meta.url));
  const profile: ContractProfile = JSON.parse(readFileSync(profilePath, 'utf8'));
  let cwd: string;
  let conversations: Conversations;
  let id: string;
  let adapter: AcpCliAdapter | undefined;

  async function open(...args: string[]) {
    const resolveInstalled = vi.fn(() => ({
      executable: fake, launch: { command: process.execPath, args: [fake], shell: false },
      path: '', status: { usable: true },
    }));
    const resolveDirect = vi.fn(() => ({
      launch: { command: process.execPath, args: [fake, '--profile', profilePath, ...args], shell: false },
      path: '',
    }));
    const probe = vi.fn(async () => (profile.capabilityProbe ?? profile.loginProbe)!);
    const result = await prepareConversationAdapter(agent, {
      env: { CODEX_CONFIG: JSON.stringify(codexConfig) },
      resolveInstalled,
      resolveDirect,
      probe,
      bridgeArgs: [fake, '--profile', profilePath, ...args],
    }, 250);
    if (profile.capabilityProbe) {
      expect(resolveDirect).toHaveBeenCalledExactlyOnceWith('agy', expect.anything());
      expect(probe).toHaveBeenCalledWith(expect.anything(), ['acp', '--help']);
      expect(resolveInstalled).not.toHaveBeenCalled();
    } else {
      expect(resolveInstalled).toHaveBeenCalledExactlyOnceWith(agent, expect.anything());
    }
    expect(probe).toHaveBeenCalledOnce();
    return result;
  }

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'acp-contract-'));
    conversations = new Conversations(() => open());
  });

  afterEach(async () => {
    await conversations.dispose();
    await adapter?.stop();
    adapter = undefined;
    await rm(cwd, { force: true, recursive: true });
  });

  const view = () => conversations.get(cwd)!;
  const ready = () => vi.waitFor(() => expect(view()?.status).toBe('ready'), { timeout: 3_000, interval: 10 });
  async function start() {
    id = conversations.start(cwd, agent, null);
    await ready();
  }

  async function say(prompt: string) {
    conversations.send(cwd, id, prompt);
    await ready();
  }

  async function request<K extends 'permission' | 'question' | 'sign-in'>(kind: K): Promise<Extract<ConversationEntry, { kind: K }>> {
    return vi.waitFor(() => {
      const entry = view().entries.findLast((entry) => entry.kind === kind && entry.status === 'waiting');
      expect(entry).toBeDefined();
      return entry as Extract<ConversationEntry, { kind: K }>;
    });
  }

  it('starts in workspace-edit mode and reports an answer and activity', async () => {
    await start();
    expect(view()).toMatchObject({ agent, modeName: profile.modes[1].name, memoryTokens: null });
    await say('Please change the file');
    expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: `Workspace edit accepted in ${profile.editModeId} mode.` });
    await say('Where is the draft saved?');
    expect(view().entries).toContainEqual(expect.objectContaining({ kind: 'activity', status: 'completed' }));
    expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: expect.stringContaining('The draft stays') });
    expect(view().memoryTokens).toBe(1432);
  });

  it('displays the latest reported mode and leaves an unknown mode unnamed', async () => {
    await start();
    await say('Report Auto mode');
    expect(view().modeName).toBe(profile.modes[2].name);
    await say('Report an unlisted mode');
    expect(view().modeName).toBeNull();
  });

  it('keeps an alternate mode reported before the initial session response', async () => {
    conversations = new Conversations(() => open('--report-alternate-mode-on-start'));
    await start();
    expect(view().modeName).toBe(profile.modes[2].name);
    conversations.send(cwd, id, 'Please change the file');
    const edit = await request('permission');
    expect(edit.operation).toBe('edit');
    conversations.answerPermission(cwd, id, edit.requestId, 'deny');
    await ready();
    expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'It did not run.' });
  });

  it('keeps a reviewer in asking mode even when workspace edits are enabled', async () => {
    adapter = await open();
    const errors = vi.fn();
    const mode = vi.fn();
    adapter.on('error', errors);
    adapter.on('mode', mode);
    await adapter.start(cwd, undefined, 'review');
    expect(errors).not.toHaveBeenCalled();
    expect(mode).toHaveBeenLastCalledWith(profile.modes[0].name);
  });

  it('uses only reported models and corrects a timeout notice when the acknowledgement arrives', async () => {
    await start();
    const [initial, fast] = profile.modelOptions;
    expect(view().model).toEqual({ current: initial.value, options: profile.modelOptions.map(({ value, name }) => ({ value, label: name })) });
    await expect(conversations.changeModel(cwd, id, 'unreported')).rejects.toMatchObject({ status: 400 });
    await conversations.changeModel(cwd, id, fast.value);
    expect(view().model?.current).toBe(fast.value);
    await say('Delay next model acknowledgement');
    await expect(conversations.changeModel(cwd, id, initial.value)).rejects.toMatchObject({ status: 502 });
    expect(view().model?.current).toBe(fast.value);
    await say('Release model acknowledgement');
    expect(view().model?.current).toBe(initial.value);
    expect(view().entries).toContainEqual({ kind: 'notice', text: `Switched to ${initial.name} after all.` });
  });

  it('sets effort before sending without touching the model or the permission mode, and keeps it when a change fails', async () => {
    await start();
    const { effort } = profile;
    const offered = effort.options.map(({ value, name }) => ({ value, label: name }));
    expect(view().effort).toEqual({ current: effort.initialValue, options: offered });
    const before = { model: view().model?.current, mode: view().modeName };
    await expect(conversations.changeEffort(cwd, id, 'unreported')).rejects.toMatchObject({ status: 400 });
    await conversations.changeEffort(cwd, id, 'low');
    expect(view().effort?.current).toBe('low');
    expect({ model: view().model?.current, mode: view().modeName }).toEqual(before);
    await say('Reject next model change');
    await expect(conversations.changeEffort(cwd, id, 'xhigh')).rejects.toMatchObject({ status: 502 });
    expect(view().effort?.current).toBe('low');
    expect(view().entries.at(-1)).toEqual({ kind: 'notice', text: 'Couldn\'t set effort to Extra high; still Low.' });
    expect(view().status).toBe('ready');
    const slow = vi.spyOn(AcpCliAdapter.prototype, 'setConfigOption').mockRejectedValueOnce(new Error('Agent model selection timed out after 10000ms.'));
    try {
      await expect(conversations.changeEffort(cwd, id, 'xhigh')).rejects.toMatchObject({ status: 502 });
      expect(view().entries.at(-1)).toEqual({ kind: 'notice', text: `Couldn't confirm effort Extra high yet; the menu shows the effort ${view().agentName} reports.` });
    } finally {
      slow.mockRestore();
    }
  });

  it('drops effort for a model that offers none, and brings it back with the model', async () => {
    await start();
    const [initial] = profile.modelOptions;
    await conversations.changeEffort(cwd, id, 'xhigh');
    await conversations.changeModel(cwd, id, profile.effort.noEffortModel);
    expect(view().effort).toBeNull();
    await expect(conversations.changeEffort(cwd, id, 'low')).rejects.toMatchObject({ status: 400 });
    await conversations.changeModel(cwd, id, initial.value);
    expect(view().effort?.current).toBe('xhigh');
  });

  it('offers every mode the agent reports and switches only the mode, keeping it when a switch fails', async () => {
    await start();
    expect(view().mode?.options).toEqual(profile.modes.map(({ id, name }) => ({ value: id, label: name })));
    const before = { model: view().model?.current, effort: view().effort?.current };
    const target = profile.modes.at(-1)!;
    await expect(conversations.changeMode(cwd, id, 'unreported')).rejects.toMatchObject({ status: 400 });
    await conversations.changeMode(cwd, id, target.id);
    expect(view()).toMatchObject({ modeName: target.name, mode: { current: target.id } });
    expect({ model: view().model?.current, effort: view().effort?.current }).toEqual(before);
    await say('Reject next model change');
    const back = profile.modes[0]!;
    await expect(conversations.changeMode(cwd, id, back.id)).rejects.toMatchObject({ status: 502 });
    expect(view().mode?.current).toBe(target.id);
    expect(view().entries.at(-1)).toEqual({ kind: 'notice', text: `Couldn't switch to ${back.name}; still ${target.name}.` });
    const slow = vi.spyOn(AcpCliAdapter.prototype, 'setMode').mockRejectedValueOnce(new Error('Agent session mode change timed out after 10000ms.'));
    try {
      await expect(conversations.changeMode(cwd, id, back.id)).rejects.toMatchObject({ status: 502 });
      expect(view().entries.at(-1)).toEqual({ kind: 'notice', text: `Couldn't confirm the switch to ${back.name} yet; the menu shows the mode ${view().agentName} reports.` });
    } finally {
      slow.mockRestore();
    }
  });

  describe('queued messages', () => {
    const userTexts = () => view().entries.flatMap((entry) => entry.kind === 'user' ? [entry.text] : []);
    const working = () => vi.waitFor(() => expect(view().status).toBe('working'), { timeout: 3_000 });
    // The fake agent finishes Wait here only after session/cancel, so stop once it has begun.
    const begun = () => vi.waitFor(() => expect(view().entries.at(-1)).toMatchObject({ kind: 'activity', status: 'in_progress' }), { timeout: 3_000 });

    it('sends what waits in order after each turn, once even when a request repeats', async () => {
      await start();
      conversations.send(cwd, id, 'Reply after a moment');
      conversations.enqueue(cwd, id, 'q1', 'First follow-up');
      conversations.enqueue(cwd, id, 'q2', 'Second follow-up');
      conversations.enqueue(cwd, id, 'q1', 'First follow-up');
      expect(view().queue!.map((entry) => entry.id)).toEqual(['q1', 'q2']);
      await vi.waitFor(() => expect(userTexts()).toEqual(['Reply after a moment', 'First follow-up', 'Second follow-up']), { timeout: 6_000 });
      await ready();
      expect(view().queue).toEqual([]);
      conversations.enqueue(cwd, id, 'q1', 'First follow-up');
      expect(view().queue).toEqual([]);
      expect(userTexts()).toHaveLength(3);
    });

    it('pauses after Stop and after a failed turn, and goes on when resumed', async () => {
      await start();
      conversations.send(cwd, id, 'Wait here');
      conversations.enqueue(cwd, id, 'q1', 'Reply after a moment');
      await begun();
      await conversations.stopTurn(cwd, id, view().turnId!);
      expect(view()).toMatchObject({ status: 'ready', queuePaused: true, queue: [{ id: 'q1' }] });
      conversations.resumeQueue(cwd, id);
      await working();
      conversations.enqueue(cwd, id, 'q2', 'Next after it');
      await ready();
      expect(userTexts()).toEqual(['Wait here', 'Reply after a moment', 'Next after it']);
      conversations.send(cwd, id, 'Fail this turn');
      conversations.enqueue(cwd, id, 'q3', 'After the failure');
      await ready();
      expect(view()).toMatchObject({ queuePaused: true, queue: [{ id: 'q3', text: 'After the failure' }] });
    });

    it('holds the queue while a message is edited, and Send now stops the turn and sends it first', async () => {
      await start();
      conversations.send(cwd, id, 'Wait here');
      conversations.enqueue(cwd, id, 'q1', 'Kept second');
      conversations.enqueue(cwd, id, 'q2', 'Draft to change');
      conversations.holdQueue(cwd, id, 'q2');
      conversations.editQueued(cwd, id, 'q2', 'Changed and sent first');
      expect(view().queueHold).toBeNull();
      await begun();
      await conversations.sendQueuedNow(cwd, id, 'q2');
      await vi.waitFor(() => expect(userTexts()).toEqual(['Wait here', 'Changed and sent first', 'Kept second']), { timeout: 6_000 });
      await ready();
      expect(view()).toMatchObject({ queuePaused: false, queue: [] });
      conversations.send(cwd, id, 'Wait here');
      conversations.enqueue(cwd, id, 'q3', 'Held while editing');
      conversations.holdQueue(cwd, id, 'q3');
      await begun();
      await conversations.stopTurn(cwd, id, view().turnId!);
      conversations.resumeQueue(cwd, id);
      expect(view()).toMatchObject({ status: 'ready', queueHold: 'q3', queue: [{ id: 'q3' }] });
      conversations.removeQueued(cwd, id, 'q3');
      expect(view()).toMatchObject({ status: 'ready', queueHold: null, queuePaused: false, queue: [] });
    });

    it('never adds back a removed message when its request repeats', async () => {
      await start();
      conversations.send(cwd, id, 'Wait here');
      conversations.enqueue(cwd, id, 'q1', 'Removed before it went');
      conversations.removeQueued(cwd, id, 'q1');
      conversations.enqueue(cwd, id, 'q1', 'Removed before it went');
      expect(view().queue).toEqual([]);
      await begun();
      await conversations.stopTurn(cwd, id, view().turnId!);
      expect(userTexts()).toEqual(['Wait here']);
    });

    it('goes on after a settings change and after a close that failed', async () => {
      await start();
      let refuse!: (error: Error) => void;
      const change = vi.spyOn(AcpCliAdapter.prototype, 'setMode').mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
      try {
        const switching = conversations.changeMode(cwd, id, view().mode!.options.at(-1)!.value);
        await vi.waitFor(() => expect(view().status).toBe('changing-model'));
        conversations.enqueue(cwd, id, 'q1', 'After the change');
        refuse(new Error('No.'));
        await expect(switching).rejects.toMatchObject({ status: 502 });
      } finally {
        change.mockRestore();
      }
      await vi.waitFor(() => expect(userTexts()).toEqual(['After the change']), { timeout: 3_000 });
      await ready();

      conversations.send(cwd, id, 'Reply after a moment');
      conversations.enqueue(cwd, id, 'q2', 'After the close failed');
      await expect(conversations.whileClosingWorkspace(cwd, async () => {
        await ready();
        expect(view().queue).toEqual([{ id: 'q2', text: 'After the close failed' }]);
        throw new Error('The close failed.');
      })).rejects.toThrow('The close failed.');
      await vi.waitFor(() => expect(userTexts()).toEqual(['After the change', 'Reply after a moment', 'After the close failed']), { timeout: 3_000 });
    });

    it('keeps what waits when the agent disconnects, until it is kept or removed', async () => {
      await start();
      conversations.send(cwd, id, 'Wait here');
      conversations.enqueue(cwd, id, 'q1', 'Not sent yet');
      const live = [...(conversations as unknown as { rooms: Map<string, { participants: Map<string, { adapter?: AcpCliAdapter }> }> }).rooms.get(cwd)!.participants.values()][0]!.adapter!;
      live.emit('connection_error', new Error('Gone.'));
      await vi.waitFor(() => expect(view().status).toBe('ended'));
      expect(view().queue).toEqual([{ id: 'q1', text: 'Not sent yet' }]);
      // A new conversation leaves it where it is, with what waits in it.
      expect(conversations.start(cwd, agent, id)).not.toBe(id);
      conversations.show(cwd, id);
      expect(view()).toMatchObject({ id, queue: [{ id: 'q1', text: 'Not sent yet' }] });
      conversations.removeQueued(cwd, id, 'q1');
      expect(view().queue).toEqual([]);
    });

    it.runIf(agent === 'antigravity')('pauses what waits when the agent reports its quota is reached', async () => {
      await start();
      conversations.send(cwd, id, 'Report quota');
      conversations.enqueue(cwd, id, 'q1', 'Would hit the quota again');
      await ready();
      expect(view()).toMatchObject({ queuePaused: true, queue: [{ id: 'q1' }] });
      expect(userTexts()).toEqual(['Report quota']);
    });

    it.runIf(agent === 'antigravity')('shows the reached limit from a quota reply until a good reply, then not', async () => {
      conversations = new Conversations(() => open('--no-usage'));
      await start();
      await say('Report quota');
      expect(view().limits).toMatchObject({ status: 'reached', resetsAt: null });
      // A cancelled turn proves nothing about the quota
      await say('End cancelled');
      expect(view().limits).toMatchObject({ status: 'reached' });
      await say('Hello');
      expect(view().limits).toBeNull();
    });
  });

  it('reports the account limits only when the agent does, apart from memory', async () => {
    await start();
    if (profile.reportsQuota) {
      // Asked for on connecting, before any message.
      await expect.poll(() => view().limits).toMatchObject({ status: 'ok', windows: [
        { label: 'Five-hour limit', usedPercent: 12, status: 'ok' }, { label: 'Weekly limit', usedPercent: 21, status: 'ok' },
      ] });
      expect(view().limitsReported).toBe(true);
      await say('Report limit reached');
      await expect.poll(() => view().limits).toMatchObject({ status: 'reached', windows: [{ usedPercent: 100, status: 'reached' }, { status: 'ok' }] });
      return;
    }
    if (profile.reportsCliQuota) {
      await expect.poll(() => view().limits).toMatchObject({ status: 'ok', windows: [
        { label: 'Five-hour Gemini limit', usedPercent: 12, status: 'ok' },
        { label: 'Weekly Gemini limit', usedPercent: 21, status: 'ok' },
      ] });
      expect(view().limitsReported).toBe(true);
      await conversations.dispose();
      conversations = new Conversations(() => open('--usage-reached'));
      conversations.start(cwd, agent, null);
      await expect.poll(() => view().limits).toMatchObject({ status: 'reached', windows: [
        { label: 'Five-hour Gemini limit', usedPercent: 100, status: 'reached' },
        { label: 'Weekly Gemini limit', usedPercent: 21, status: 'ok' },
      ] });
      return;
    }
    expect(view()).toMatchObject({ limits: null, limitsReported: Boolean(profile.reportsLimits) });
    await say('Report limit warning');
    if (!profile.reportsLimits) {
      expect(view().limits).toBeNull();
      return;
    }
    expect(view().limits).toMatchObject({ status: 'warning', windows: [
      { label: 'Five-hour limit', usedPercent: 84, status: 'warning' },
      { label: 'Weekly limit', usedPercent: 21, status: 'ok' },
    ] });
    expect(view().limits!.resetsAt).toBeGreaterThan(Date.now());
    expect(view().memoryTokens).toBe(1432);
    await say('Report limit reached');
    expect(view().limits?.status).toBe('reached');
  });

  it('keeps the context size with the used tokens', async () => {
    await start();
    expect(view()).toMatchObject({ memoryTokens: null, memorySize: null });
    await say('Report zero usage');
    expect(view()).toMatchObject({ memoryTokens: 0, memorySize: 10000 });
  });

  it('allows one request, does not reuse an Allow, and declines permanent options', async () => {
    await start();
    const answer = (requestId: string, choice: 'allow' | 'deny') => conversations.answerPermission(cwd, id, requestId, choice);
    conversations.send(cwd, id, 'Please run the tests');
    const first = await request('permission');
    expect(first).toMatchObject({ allowOnce: true, scope: 'once' });
    answer(first.requestId, 'allow');
    expect(() => answer(first.requestId, 'allow')).toThrow();
    await ready();
    expect(first.status).toBe('allowed');
    expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'It ran.' });

    conversations.send(cwd, id, 'Please ask for more access');
    const second = await request('permission');
    expect(second).toMatchObject({ allowOnce: true, scope: profile.sandboxAllowScope });
    expect(second.requestId).not.toBe(first.requestId);
    expect(() => answer(first.requestId, 'allow')).toThrow();
    answer(second.requestId, 'deny');
    await ready();
    expect(second.status).toBe('denied');
    expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'It did not run.' });

    conversations.send(cwd, id, 'Please ask for permanent only');
    const permanent = await request('permission');
    expect(permanent.allowOnce).toBe(false);
    answer(permanent.requestId, 'allow');
    await ready();
    expect(permanent.status).toBe('not-run');
    expect(view().entries.at(-1)).toBe(permanent);
  });

  it('does not offer Allow when its id conflicts with a permanent option', async () => {
    await start();
    conversations.send(cwd, id, 'Ask with conflicting ids');
    const card = await request('permission');
    expect(card).toMatchObject({ operation: 'command', unknown: false, allowOnce: false });
    conversations.answerPermission(cwd, id, card.requestId, 'allow');
    await ready();
    expect(card).toMatchObject({ status: 'not-run', text: expect.stringContaining('same id') });
    expect(view().entries.at(-1)).toBe(card);
  });

  it('only offers No for an unknown action', async () => {
    await start();
    conversations.send(cwd, id, 'Ask for an unknown action');
    const card = await request('permission');
    expect(card).toMatchObject({ unknown: true, allowOnce: false });
    expect(() => conversations.answerPermission(cwd, id, card.requestId, 'allow')).toThrow();
    expect(card.status).toBe('waiting');
    conversations.answerPermission(cwd, id, card.requestId, 'deny');
    await ready();
    expect(card.status).toBe('denied');
    expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'It did not run.' });
  });

  it.each(['Please ask for more access', 'Please ask for more access in strict review'])(
    'sends the scoped approval for "%s"', async (prompt) => {
      await start();
      conversations.send(cwd, id, prompt);
      const card = await request('permission');
      expect(card).toMatchObject({ operation: 'access', allowOnce: true, scope: profile.sandboxAllowScope });
      conversations.answerPermission(cwd, id, card.requestId, 'allow');
      await ready();
      expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'It ran.' });
    },
  );

  it('settles parallel permissions out of order and ignores a stale answer', async () => {
    await start();
    conversations.send(cwd, id, 'Ask for two permissions');
    const [first, second] = await vi.waitFor(() => {
      const cards = view().entries.filter((entry) => entry.kind === 'permission' && entry.status === 'waiting');
      expect(cards).toHaveLength(2);
      return cards;
    });
    expect(first.detail).toBe('echo first');
    expect(second.detail).toBe('echo second');
    conversations.answerPermission(cwd, id, second.requestId, 'allow');
    expect(() => conversations.answerPermission(cwd, id, second.requestId, 'deny')).toThrow();
    expect(first.status).toBe('waiting');
    conversations.answerPermission(cwd, id, first.requestId, 'deny');
    await ready();
    expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'first-deny, second-allow' });
  });

  it('settles withdrawn requests while the turn is still active', async () => {
    await start();
    conversations.send(cwd, id, 'Withdraw permission');
    const permission = await request('permission');
    await vi.waitFor(() => expect(permission.status).toBe('stopped'));
    expect(view().status).toBe('working');
    expect(() => conversations.answerPermission(cwd, id, permission.requestId, 'allow')).toThrow();
    await ready();

    conversations.send(cwd, id, 'Please ask withdraw');
    const question = await request('question');
    await vi.waitFor(() => expect(question.status).toBe('withdrawn'));
    expect(view().status).toBe('working');
    expect(() => conversations.answerQuestion(cwd, id, question.requestId, 'decline')).toThrow();
    await ready();
  }, 8_000);

  it('keeps the MCP servers the agent reports as not working, ContextSpace\'s marked', async () => {
    await start();
    expect(view().mcpProblems).toBeUndefined();
    await say('Report MCP trouble');
    if (agent !== 'claude') {
      // Only Claude's bridge reports this; for the others nothing is claimed either way.
      expect(view().mcpProblems).toBeUndefined();
      return;
    }
    expect(view().mcpProblems).toEqual([
      { server: expect.stringMatching(/-session$/), contextSpace: true, status: 'failed', detail: 'MCP server failed to start: connection closed' },
      { server: 'tracker', contextSpace: false, status: 'needs-auth', detail: 'Two need a sign-in.' },
      { server: 'docs', contextSpace: false, status: 'needs-auth', detail: 'Two need a sign-in.' },
    ]);
  });

  describe('MCP sign-in', () => {
    it('shows the page to open, waits for the sign-in, and says when it is over', async () => {
      await start();
      conversations.send(cwd, id, 'Sign in during the reply');
      const card = await request('sign-in');
      expect(card).toMatchObject({
        message: 'Authenticate with MCP server tracker', host: 'auth.example.test',
        url: 'https://auth.example.test/authorize?state=fake',
      });
      conversations.answerSignIn(cwd, id, card.requestId, 'accept');
      expect(() => conversations.answerSignIn(cwd, id, card.requestId, 'accept')).toThrow();
      expect(card.status).toBe('opened');
      await ready();
      expect(card.status).toBe('finished');
      expect(card.url).toBeUndefined();
      expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'Sign-in: accept.' });
    });

    it('takes a sign-in asked for after the reply, while nothing is running', async () => {
      await start();
      await say('Sign in after the reply');
      const card = await request('sign-in');
      expect(view().status).toBe('ready');
      conversations.answerSignIn(cwd, id, card.requestId, 'accept');
      await vi.waitFor(() => expect(card.status).toBe('finished'));
    });

    it('cancels, follows a withdrawn request, and refuses a page that is not on the web', async () => {
      await start();
      conversations.send(cwd, id, 'Sign in during the reply');
      const cancelled = await request('sign-in');
      conversations.answerSignIn(cwd, id, cancelled.requestId, 'decline');
      await ready();
      expect(cancelled).toMatchObject({ status: 'cancelled' });
      expect(cancelled.url).toBeUndefined();
      expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'Sign-in: decline.' });

      conversations.send(cwd, id, 'Sign in then give up');
      const withdrawn = await request('sign-in');
      await vi.waitFor(() => expect(withdrawn.status).toBe('withdrawn'));
      expect(() => conversations.answerSignIn(cwd, id, withdrawn.requestId, 'accept')).toThrow();
      await ready();

      await say('Sign in to a file');
      expect(view().entries.some((entry) => entry.kind === 'sign-in' && entry.host === '')).toBe(false);
      expect(view().entries.filter((entry) => entry.kind === 'sign-in')).toHaveLength(2);
      expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'Sign-in: decline.' });
    });

    it('stops a waiting sign-in when the conversation ends', async () => {
      await start();
      await say('Sign in after the reply');
      const card = await request('sign-in');
      await conversations.endWorkspace(cwd);
      expect(card.status).toBe('stopped');
      expect(card.url).toBeUndefined();
    });
  });

  describe('open plan questions', () => {
    it('tells the agent once per conversation, never with a slash command, and only new ones after', async () => {
      let questions = [{ id: 's1', title: 'Keep drafts\n  for how long?' }];
      await conversations.dispose();
      conversations = new Conversations(() => open(), undefined, undefined, async () => questions);
      await start();
      await say('/notes');
      expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'No notes.' });
      await say('Show the notes');
      const first = view().entries.at(-1);
      expect(first).toMatchObject({ kind: 'agent', text: expect.stringContaining('- [s1] Keep drafts for how long?') });
      expect(first?.kind === 'agent' && first.text).toContain('op "answer"');
      expect(view().entries.at(-2)).toEqual({ kind: 'user', text: 'Show the notes' });
      await say('Show the notes again');
      expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'No notes.' });
      questions = [...questions, { id: 's2', title: 'Ship on Friday?' }];
      await say('Show the notes once more');
      const second = view().entries.at(-1);
      expect(second?.kind === 'agent' && second.text).toContain('- [s2] Ship on Friday?');
      expect(second?.kind === 'agent' && second.text).not.toContain('[s1]');
    });

    it('keeps the questions for the next message when Stop comes while they are read', async () => {
      let release: (questions: Array<{ id: string; title: string }>) => void = () => {};
      let calls = 0;
      await conversations.dispose();
      conversations = new Conversations(() => open(), undefined, undefined, () => {
        calls += 1;
        return calls === 1 ? new Promise((resolve) => { release = resolve; }) : Promise.resolve([{ id: 's1', title: 'Keep drafts?' }]);
      });
      await start();
      conversations.send(cwd, id, 'Show the notes');
      await vi.waitFor(() => expect(calls).toBe(1));
      const stopped = conversations.stopTurn(cwd, id, view().turnId!);
      release([{ id: 's1', title: 'Keep drafts?' }]);
      await stopped;
      await ready();
      await say('Show the notes now');
      expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: expect.stringContaining('- [s1] Keep drafts?') });
    });

    it('sends the message without a note when the questions cannot be read', async () => {
      await conversations.dispose();
      conversations = new Conversations(() => open(), undefined, undefined, () => Promise.reject(new Error('no plan')));
      await start();
      await say('Show the notes');
      expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'No notes.' });
    });
  });

  it('validates form answers and accepts each answer only once', async () => {
    await start();
    conversations.send(cwd, id, 'Please ask a form');
    const question = await request('question');
    expect(question).toMatchObject({ answerable: true, fields: [
      expect.objectContaining({ key: 'branch', kind: 'text', required: true }),
      expect.objectContaining({ key: 'targets', kind: 'multi-choice' }),
    ] });
    expect(() => conversations.answerQuestion(cwd, id, question.requestId, 'accept', { targets: ['linux'] })).toThrow();
    const content = { branch: 'feat/example', targets: ['linux', 'macos'] };
    conversations.answerQuestion(cwd, id, question.requestId, 'accept', content);
    expect(() => conversations.answerQuestion(cwd, id, question.requestId, 'accept', content)).toThrow();
    await ready();
    expect(question.status).toBe('answered');
    expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: 'You chose branch: feat/example; targets: linux, macos.' });
  });

  it('distinguishes unknown memory from reported zero', async () => {
    await start();
    expect(view().memoryTokens).toBeNull();
    await say('Report zero usage');
    expect(view().memoryTokens).toBe(0);
  });

  it.runIf(Boolean(profile.quotaReply))('replaces an exact streamed quota reply when the turn ends', async () => {
    await start();
    conversations.send(cwd, id, 'Report quota');
    await vi.waitFor(() => expect(view().entries.at(-1)).toMatchObject({
      kind: 'agent', text: profile.quotaReply!.slice(0, 11),
    }), { interval: 10 });
    await ready();
    expect(view().entries).toEqual([
      { kind: 'user', text: 'Report quota' },
      { kind: 'notice', text: 'Antigravity reached its individual quota. Try again when the limit resets.' },
    ]);
    expect(view().limits?.status).toBe('reached');
    if (profile.reportsCliQuota) {
      // Wait for the CLI quota probe to run and verify it does not clear the quota-reply reached state.
      await expect.poll(() => view().limits?.windows.length ?? 0).toBeGreaterThan(0);
      expect(view().limits?.status).toBe('reached');
    }
    await say('Discuss quota');
    expect(view().entries.at(-1)).toMatchObject({
      kind: 'agent', text: `${profile.quotaReply} is a message the CLI can return.`,
    });
    expect(view().limits?.status).not.toBe('reached');
  });

  it.runIf(agent === 'antigravity')('turns ACP authentication and missing-session errors into chat guidance', async () => {
    conversations = new Conversations(() => open('--signed-out'));
    conversations.start(cwd, agent, null);
    await vi.waitFor(() => expect(view()).toMatchObject({
      status: 'ended', entries: [{ kind: 'notice', text: 'Antigravity is not signed in. Sign in with `agy`, then try again.' }],
    }));
    adapter = await open('--session-missing');
    const errors = vi.fn();
    adapter.on('error', errors);
    await adapter.start(cwd, { id: sessionId, resume: true }, 'workspace-write');
    expect(errors).toHaveBeenCalledExactlyOnceWith(new Error('This Antigravity session could not be found.'));
  });

  it('stops a turn with a pending form and can answer again in the same session', async () => {
    await start();
    conversations.send(cwd, id, 'Please ask me');
    const question = await request('question');
    await conversations.stopTurn(cwd, id, view().turnId!);
    expect(question.status).toBe('stopped');
    expect(view().status).toBe('ready');
    await say('Where is the draft saved?');
    expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: expect.stringContaining('The draft stays') });
    await conversations.endWorkspace(cwd);
    expect(view().status).toBe('ended');
  });

  it('stops a waiting turn through ACP cancellation and keeps the session ready', async () => {
    conversations = new Conversations(() => open(), 1_000);
    await start();
    conversations.send(cwd, id, 'Wait here');
    await vi.waitFor(() => expect(view().entries).toContainEqual(expect.objectContaining({
      kind: 'activity', title: 'Read the draft store', status: 'in_progress',
    })));

    // The fake agent completes this prompt only after receiving session/cancel.
    await conversations.stopTurn(cwd, id, view().turnId!);
    expect(view().status).toBe('ready');
    expect(view().entries).toContainEqual(expect.objectContaining({
      kind: 'activity', title: 'Read the draft store', status: 'stopped',
    }));
    await say('Where is the draft saved?');
    expect(view().entries.at(-1)).toMatchObject({ kind: 'agent', text: expect.stringContaining('The draft stays') });
  });

  it.each([
    { operation: 'new', role: 'developer', executionProfile: 'workspace-write' },
    { operation: 'load', role: 'review', executionProfile: 'review' },
  ] as const)('delivers capped MCP on session/$operation for $role', async ({ operation, role, executionProfile }) => {
    adapter = await open();
    const errors = vi.fn();
    const onMessage = vi.fn();
    adapter.on('error', errors);
    adapter.on('message', onMessage);
    await adapter.start(cwd, operation === 'load' ? { id: sessionId, resume: true } : undefined, executionProfile);
    await adapter.send('Report session delivery');
    expect(errors).not.toHaveBeenCalled();
    const delivery = JSON.parse(onMessage.mock.calls[0][0]);
    expect(delivery).toMatchObject({
      operation, role, harness: agent,
      mcpServers: [{
        name: `${MCP_ADAPTER_SERVER_NAME}-session`,
        command: process.execPath,
        args: [expect.stringMatching(/dist[/\\]index\.js$/), 'mcp', 'run', cwd, '--role', role],
        env: expect.arrayContaining([{ name: MCP_ROLE_CEILING_ENV, value: role }]),
      }],
    });
    expect(delivery._meta).toEqual(profile.sessionMetadata);
    expect(JSON.parse(delivery.codexConfig)).toEqual({
      ...codexConfig,
      mcp_servers: {
        ...codexConfig.mcp_servers,
        ...Object.fromEntries(profile.disabledRegistrations.map((name) => [
          name, { command: process.execPath, args: ['--version'], enabled: false },
        ])),
      },
    });
    await adapter.stop();
    expect(() => process.kill(delivery.pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });
});
