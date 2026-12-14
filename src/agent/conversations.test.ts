import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import { AcpCliAdapter } from './AcpCliAdapter.js';
import { ConversationError, Conversations } from './conversations.js';

let cwd: string;
let conversations: Conversations;
let adapter: AcpCliAdapter;
let finishTurn: () => void;
let id: string;

const prompt = {
  requestId: 'first',
  request: {
    toolCall: { toolCallId: 'first', kind: 'execute', title: 'Bash', rawInput: { command: 'npm test' } },
    options: [{ kind: 'allow_once', optionId: 'once', name: 'Yes' }],
  } satisfies Pick<RequestPermissionRequest, 'toolCall' | 'options'>,
};

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'conversation-permissions-'));
  adapter = new AcpCliAdapter({ executable: '', args: [], label: 'Fake', contextSpaceMcp: false });
  vi.spyOn(adapter, 'start').mockResolvedValue(undefined);
  vi.spyOn(adapter, 'send').mockImplementation(() => new Promise<void>((resolve) => { finishTurn = resolve; }));
  vi.spyOn(adapter, 'cancelTurn').mockImplementation(async () => { finishTurn(); });
  vi.spyOn(adapter, 'stop').mockImplementation(async () => { finishTurn(); });
  conversations = new Conversations(() => adapter);
  id = conversations.start(cwd, 'claude', null);
  await vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'));
  conversations.send(cwd, id, 'Check the tests');
});

afterEach(async () => {
  await conversations.dispose();
  await rm(cwd, { force: true, recursive: true });
});

describe('conversation permissions', () => {
  it.each([
    { decision: 'allow', result: { status: 'allowed' } },
    { decision: 'deny', result: { status: 'denied' } },
    { decision: 'allow', result: { status: 'not-run', text: 'Not run: permission was ambiguous.' } },
  ] as const)('records $result.status once and keeps unrelated notices', ({ decision, result }) => {
    const respond = vi.spyOn(adapter, 'respondToApproval').mockImplementation((requestId) => {
      adapter.emit('system', 'Adapter answer', { approvalRequestId: requestId });
      return result;
    });
    adapter.emit('approval_request', prompt);
    expect(conversations.get(cwd)).toMatchObject({ status: 'working', entries: [
      { kind: 'user' },
      { kind: 'permission', requestId: 'first', operation: 'command', detail: 'npm test', status: 'waiting', allowOnce: true },
    ] });
    expect(respond).not.toHaveBeenCalled();
    conversations.answerPermission(cwd, id, 'first', decision);
    expect(() => conversations.answerPermission(cwd, id, 'first', decision)).toThrow(ConversationError);
    expect(respond).toHaveBeenCalledExactlyOnceWith('first', decision);
    adapter.emit('system', 'Unrelated notice');
    expect(conversations.get(cwd)?.entries).toMatchObject([
      { kind: 'user' },
      { kind: 'permission', ...result },
      { kind: 'notice', text: 'Unrelated notice' },
    ]);
  });

  it('refuses a direct Allow for an unknown action while still accepting Deny', () => {
    const respond = vi.spyOn(adapter, 'respondToApproval').mockReturnValue({ status: 'denied' });
    adapter.emit('approval_request', {
      requestId: 'first',
      request: {
        toolCall: { toolCallId: 'unknown', kind: 'execute', title: 'Run command' },
        options: [{ kind: 'allow_once', optionId: 'once', name: 'Yes' }],
      },
    });
    expect(() => conversations.answerPermission(cwd, id, 'first', 'allow')).toThrow(ConversationError);
    expect(respond).not.toHaveBeenCalled();
    conversations.answerPermission(cwd, id, 'first', 'deny');
    expect(respond).toHaveBeenCalledExactlyOnceWith('first', 'deny');
  });

  it.each(['stop', 'end', 'dispose', 'finish', 'disconnect'] as const)('stops every waiting request on %s', async (action) => {
    const respond = vi.spyOn(adapter, 'respondToApproval');
    adapter.emit('approval_request', prompt);
    adapter.emit('approval_request', {
      requestId: 'second',
      request: {
        toolCall: { toolCallId: 'second', kind: 'edit', rawInput: { file_path: 'src/draft.ts' } },
        options: [{ kind: 'allow_always', optionId: 'always', name: 'Always' }],
      },
    });
    if (action === 'stop') await conversations.stopTurn(cwd, id, conversations.get(cwd)!.turnId!);
    if (action === 'end') await conversations.endWorkspace(cwd);
    if (action === 'dispose') await conversations.dispose();
    if (action === 'finish') finishTurn();
    if (action === 'disconnect') adapter.emit('connection_error', new Error('Disconnected'));
    await vi.waitFor(() => expect(conversations.get(cwd)?.entries).toMatchObject([
      { kind: 'user' },
      { kind: 'permission', requestId: 'first', status: 'stopped' },
      { kind: 'permission', requestId: 'second', operation: 'edit', detail: 'src/draft.ts', allowOnce: false, status: 'stopped' },
    ]));
    expect(() => conversations.answerPermission(cwd, id, 'first', 'allow')).toThrow(ConversationError);
    expect(respond).not.toHaveBeenCalled();
  });
});
