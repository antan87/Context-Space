import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpCliAdapter } from '../agent/AcpCliAdapter.js';
import { conversationFilePath } from '../agent/conversation-files.js';
import type { ConversationFile } from '../agent/conversation-types.js';
import { Conversations } from '../agent/conversations.js';
import { TerminalAccess } from '../terminal/routes.js';
import { registerConversationRoutes } from './conversation-routes.js';

const route = '/api/workspace/demo/conversation';
const fixture = fileURLToPath(new URL('../agent/fixtures/fake-acp-agent.mjs', import.meta.url));
const picture = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(20, 3)]);
let cwd: string;
let records: string;
let app: Hono;
let conversations: Conversations;
let headers: Record<string, string>;
let agentArgs: string[];

const createConversations = () => new Conversations((agent) => new AcpCliAdapter({
  executable: process.execPath,
  args: [fixture, '--profile', join(dirname(fixture), 'acp-profiles', `${agent}.json`), ...agentArgs],
  label: agent, harness: agent, contextSpaceMcp: false,
}), undefined, () => records);

function serve() {
  const access = new TerminalAccess();
  const { owner, token } = access.bootstrap();
  headers = { cookie: `contextspace_terminal_owner=${owner}`, 'x-contextspace-terminal': token, 'sec-fetch-site': 'same-origin' };
  app = new Hono();
  registerConversationRoutes(app, async (id) => id === 'demo' ? cwd : null, conversations, access);
}

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'conversation-files-'));
  records = await mkdtemp(join(tmpdir(), 'conversation-records-'));
  agentArgs = [];
  conversations = createConversations();
  serve();
});
afterEach(async () => {
  await conversations.dispose();
  await rm(cwd, { force: true, recursive: true });
  await rm(records, { force: true, recursive: true });
});

const post = (body: object) => app.request(route, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const upload = (name: string, body: BodyInit, extra = headers) => app.request(`${route}/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: extra, body });
const attach = async (name: string, body: BodyInit) => await (await upload(name, body)).json() as ConversationFile;
const ready = () => vi.waitFor(() => expect(conversations.get(cwd)?.status).toBe('ready'), { timeout: 5_000 });
const messages = () => conversations.get(cwd)!.entries.filter((entry) => entry.kind === 'user' || entry.kind === 'agent');

async function start() {
  const { id } = await (await post({ action: 'start', agent: 'claude', id: null })).json() as { id: string };
  await ready();
  return id;
}

describe('files in a conversation', () => {
  it('saves an upload for the app only, and serves a picture inline and anything else as a download', async () => {
    expect((await upload('a.png', picture, { 'sec-fetch-site': 'same-origin' })).status).toBe(403);
    const shot = await attach('Bild ö.png', picture);
    expect(shot).toMatchObject({ name: 'Bild ö.png', size: 28, picture: 'image/png' });

    const served = await app.request(`${route}/files/${shot.id}/${encodeURIComponent(shot.name)}`);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('content-disposition')).toMatch(/^inline/);
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await served.arrayBuffer())).toEqual(picture);

    const page = await attach('page.html', '<script>alert(1)</script>');
    const download = await app.request(`${route}/files/${page.id}/page.html`);
    expect(download.headers.get('content-type')).toBe('application/octet-stream');
    expect(download.headers.get('content-disposition')).toMatch(/^attachment/);
    await download.body?.cancel();
    expect((await app.request(`${route}/files/${page.id}/${encodeURIComponent('../page.html')}`)).status).toBe(404);
    expect((await upload('empty.txt', '')).status).toBe(400);
    expect((await upload('big.bin', new Uint8Array(25 * 1024 * 1024 + 1))).status).toBe(413);
  });

  it('sends the words, the picture and the paths, and shows only the words and files', async () => {
    const id = await start();
    const files = [await attach('shot.png', picture), await attach('notes.txt', 'notes')];
    expect((await post({ action: 'send', id, text: 'Describe the files', files })).status).toBe(202);
    await ready();
    const [mine, reply] = messages();
    expect(mine).toEqual({ kind: 'user', text: 'Describe the files', files });
    expect(reply).toMatchObject({ kind: 'agent' });
    const received = (reply as { text: string }).text;
    expect(received).toContain('[image/png 28 bytes]');
    for (const file of files) expect(received).toContain(join(cwd, ...conversationFilePath(file).split('/')));
  });

  it('sends files without any words, but never an empty message', async () => {
    const id = await start();
    expect((await post({ action: 'send', id, text: '  ' })).status).toBe(400);
    expect((await post({ action: 'send', id, text: '', files: [await attach('shot.png', picture)] })).status).toBe(202);
    await ready();
    expect((messages()[1] as { text: string }).text).toContain('[image/png 28 bytes]');
  });

  it('gives an agent that takes no pictures the path alone', async () => {
    agentArgs = ['--no-pictures'];
    const id = await start();
    await post({ action: 'send', id, text: 'Describe the files', files: [await attach('shot.png', picture)] });
    await ready();
    const received = (messages()[1] as { text: string }).text;
    expect(received).not.toContain('[image/png');
    expect(received).toContain('shot.png');
  });

  it('refuses files that were never saved, and more than ten', async () => {
    const id = await start();
    const missing = { id: '0'.repeat(32), name: 'gone.png' };
    const refused = await post({ action: 'send', id, text: 'Look', files: [missing] });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toContain('gone.png is no longer saved');
    expect((await post({ action: 'send', id, text: 'Look', files: Array(11).fill(missing) })).status).toBe(400);
    expect((await post({ action: 'send', id, text: 'Look', files: 'shot.png' })).status).toBe(400);
    expect(messages()).toEqual([]);
  });

  it('keeps files on a queued message through an edit, and sends them after the turn', async () => {
    const id = await start();
    const file = await attach('shot.png', picture);
    await post({ action: 'send', id, text: 'Wait here' });
    await post({ action: 'queue', id, queuedId: 'q1', text: 'First words', files: [file] });
    await post({ action: 'queue', id, queuedId: 'q2', text: 'No files' });
    expect((await post({ action: 'queue-edit', id, queuedId: 'q2', text: ' ' })).status).toBe(400);
    await post({ action: 'queue-remove', id, queuedId: 'q2' });
    expect(conversations.get(cwd)?.queue).toMatchObject([{ id: 'q1', files: [file] }]);
    await post({ action: 'queue-hold', id, queuedId: 'q1' });
    expect((await post({ action: 'queue-edit', id, queuedId: 'q1', text: 'Describe the files' })).status).toBe(200);
    expect((await post({ action: 'queue-now', id, queuedId: 'q1' })).status).toBe(202);
    await vi.waitFor(() => expect(messages().at(-1)).toMatchObject({ kind: 'agent', text: expect.stringContaining('[image/png 28 bytes]') }), { timeout: 5_000 });
    expect(messages()).toContainEqual({ kind: 'user', text: 'Describe the files', files: [file] });
  });

  it('shows pictures from the agent in their place, and again after a restart', async () => {
    const id = await start();
    await post({ action: 'send', id, text: 'Send a picture' });
    await ready();
    const entries = conversations.get(cwd)!.entries;
    const drawn = expect.objectContaining({ name: expect.stringMatching(/^picture-.*\.png$/), picture: 'image/png' });
    expect(entries.slice(1)).toEqual([
      { kind: 'agent', text: 'Here it is:', files: [drawn] },
      { kind: 'agent', text: 'That was the picture.' },
      expect.objectContaining({ kind: 'activity', id: 'draw', status: 'completed', files: [drawn] }),
    ]);
    const before = structuredClone(entries);
    await conversations.dispose();
    conversations = createConversations();
    expect(conversations.get(cwd)?.entries).toEqual(before);
  });
});
