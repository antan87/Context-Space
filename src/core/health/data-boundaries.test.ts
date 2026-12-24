import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { deleteWorkspace } from '../../workspaces/create.js';
import { collectDiagnostics } from './diagnostics.js';
import { getDataGuide } from './data-guide.js';
import { DATA_INVENTORY } from './data-inventory.js';
import { DOCUMENT_DRAFT_LIMIT, listDocumentDrafts, saveDocumentDraft } from '../documents/document-drafts.js';
import { BACKUPS_KEPT, backupsDir, dbFilePath } from '../workspace-db/index.js';
import { CHANGES_KEPT } from '../plan/plan-file-store.js';
import { BOARD_CHANGES_KEPT } from '../board/board.js';
import { BOARD_EVENTS_MAX_BYTES, SCREEN_EVENTS_MAX_BYTES } from '../board/screen-events.js';
import { dataGuideCommand } from '../../commands/diagnostics.js';
import { clearChatThread, closeDatabase, getPendingApprovals, initDatabase, loadChatThread, recordApproval, saveChatThread } from '../../storage/db.js';
import { getClaudeProjectFolderName } from '../sessions/readers/claude.js';
import { findSessions } from '../sessions/session-finder.js';

let root: string | undefined;
afterEach(async () => {
  closeDatabase();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

it('keeps diagnostic collection, chat clearing and workspace deletion within their documented stores', async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-data-boundaries-'));
  const workspace = path.join(root, 'workspace');
  const repository = path.join(root, 'source-repository');
  const profile = path.join(root, 'profile');
  const external = path.join(root, 'assistant-history');
  for (const dir of [workspace, repository, profile, external]) await fs.mkdir(dir);
  vi.stubEnv('CONTEXTSPACE_HOME', profile);
  vi.stubEnv('NEXUSFLOW_HOME', profile);
  vi.stubEnv('CLAUDE_CONFIG_DIR', external);
  const canary = 'SYNTHETIC_PRIVATE_CONTENT';
  await fs.writeFile(path.join(repository, 'source.txt'), canary);
  await fs.writeFile(path.join(workspace, 'contextspace.json'), JSON.stringify({
    id: 'fixture', branchName: 'fixture', workspacePath: workspace, mode: 'in-place', repos: [repository], createdAt: '2026-01-01T00:00:00Z',
  }));
  await fs.mkdir(path.join(workspace, '.contextspace', 'backups'), { recursive: true });
  const ledger = path.join(workspace, '.contextspace', 'chat.jsonl');
  await fs.writeFile(ledger, canary);
  await fs.writeFile(path.join(workspace, 'notes.md'), 'saved note');
  await saveDocumentDraft(workspace, { name: 'notes.md', draft: canary, baseContent: 'saved note' });
  await fs.writeFile(dbFilePath(workspace), canary);
  await fs.writeFile(path.join(backupsDir(workspace), 'workspace-2026-12-01.db'), canary);
  await fs.writeFile(path.join(workspace, 'contextspace-data.json'), canary);
  const sessionId = '0199a213-81c0-7800-8aa1-bbab2a035a53';
  const historyDir = path.join(external, 'projects', getClaudeProjectFolderName(workspace));
  await fs.mkdir(historyDir, { recursive: true });
  const historyFile = path.join(historyDir, `${sessionId}.jsonl`);
  const history = JSON.stringify({ type: 'user', sessionId, cwd: workspace, timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: canary } }) + '\n';
  await fs.writeFile(historyFile, history);
  const db = initDatabase(path.join(profile, 'nexusflow.db'));
  const thread = { workspaceId: 'fixture', messages: [{ role: 'user' as const, content: canary }] };
  saveChatThread(thread, db);
  recordApproval({ id: 'approval', workspaceId: 'fixture', tool: 'synthetic', input: { canary } }, db);

  expect((await findSessions(workspace, [repository], 'claude')).map(session => session.id)).toContain(sessionId);
  expect((await collectDiagnostics(workspace)).content).not.toContain(canary);
  expect((await listDocumentDrafts(workspace)).drafts).toEqual([expect.objectContaining({ name: 'notes.md', draft: canary })]);
  expect(loadChatThread('fixture', db)?.messages[0]?.content).toBe(canary);
  expect(await fs.readFile(ledger, 'utf8')).toBe(canary);
  expect(await fs.readFile(historyFile, 'utf8')).toBe(history);
  expect(await fs.readFile(path.join(repository, 'source.txt'), 'utf8')).toBe(canary);

  clearChatThread('fixture', db);
  expect(loadChatThread('fixture', db)).toBeNull();
  expect(getPendingApprovals('fixture', db)).toHaveLength(1);
  expect(await fs.readFile(ledger, 'utf8')).toBe(canary);
  expect(await fs.readFile(historyFile, 'utf8')).toBe(history);

  saveChatThread(thread, db);
  await deleteWorkspace(workspace);
  await expect(fs.access(workspace)).rejects.toThrow();
  expect(loadChatThread('fixture', db)?.messages[0]?.content).toBe(canary);
  expect(getPendingApprovals('fixture', db)).toHaveLength(1);
  expect(await fs.readFile(historyFile, 'utf8')).toBe(history);
  expect(await fs.readFile(path.join(repository, 'source.txt'), 'utf8')).toBe(canary);
  expect((await fs.readdir(path.join(profile, 'document-drafts'))).length).toBe(1);
});

it('serves matching guide locations, CLI JSON, and documented retention limits', async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-data-guide-'));
  const profile = path.join(root, 'profile');
  const workspace = path.join(root, 'workspace');
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(workspace, { recursive: true });
  vi.stubEnv('CONTEXTSPACE_HOME', profile);
  vi.stubEnv('NEXUSFLOW_HOME', profile);

  const globalGuide = getDataGuide();
  expect(globalGuide.locations.profile).toBe(profile);
  expect(globalGuide.locations.documentDrafts).toBe(path.join(profile, 'document-drafts'));
  expect('database' in globalGuide.locations).toBe(false);

  const wsGuide = getDataGuide(workspace);
  expect(wsGuide.locations).toMatchObject({
    profile,
    documentDrafts: path.join(profile, 'document-drafts'),
    workspace,
    database: dbFilePath(workspace),
    backups: backupsDir(workspace),
  });

  const logged: string[] = [];
  const logSpy = vi.spyOn(console, 'log').mockImplementation((msg: unknown) => { logged.push(String(msg)); });
  await dataGuideCommand({ json: true });
  logSpy.mockRestore();
  expect(JSON.parse(logged.join('\n'))).toEqual(globalGuide);

  const authored = DATA_INVENTORY.find(c => c.id === 'authored-context')!;
  const drafts = DATA_INVENTORY.find(c => c.id === 'unsaved-drafts')!;
  expect(authored.storage).toContain('.contextspace/workspace.db');
  expect(authored.storage).toContain(`${BACKUPS_KEPT} verified daily SQLite backups`);
  expect(authored.storage).toContain(`last ${CHANGES_KEPT} changes in .contextspace/plan-changes.jsonl`);
  expect(authored.storage).toContain(`last ${BOARD_CHANGES_KEPT} changes in .contextspace/board-changes.jsonl`);
  expect(authored.storage).toContain(`${BOARD_EVENTS_MAX_BYTES / 1024} KiB`);
  expect(authored.storage).toContain(`${SCREEN_EVENTS_MAX_BYTES / (1024 * 1024)} MiB`);
  expect(drafts.storage).toContain(`${DOCUMENT_DRAFT_LIMIT / (1024 * 1024)} MiB`);
  expect(drafts.storage).toContain('<brand-home>/document-drafts/');
});
