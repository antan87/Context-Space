import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { registerWorkGuidanceRoutes } from './work-guidance-routes.js';
import * as fsSafety from '../utils/fs-safety.js';

vi.mock('../workspaces/refresh.js', () => ({
  refreshWorkspace: vi.fn().mockResolvedValue({ workspacePath: '/tmp/test', analyzedRepos: [], reusedRepos: [], refreshedHandoff: false }),
}));
vi.mock('../core/plan/lifecycle.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/plan/lifecycle.js')>();
  return { ...actual, loadWorkspaceLifecycle: vi.fn(actual.loadWorkspaceLifecycle) };
});
import { loadWorkspaceLifecycle } from '../core/plan/lifecycle.js';
let root: string;
let app: Hono;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'guidance-api-'));
  await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({ id: 'test', branchName: 'test', description: 'Test', repos: [], assistants: [] }));
  app = new Hono();
  registerWorkGuidanceRoutes(app, async (id) => id === 'test' ? root : null);
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
it('serves source labels, original text, and an updated scoped assignment', async () => {
  expect((await app.request('/api/workspace/test/work')).status).toBe(200);
  const saved = await app.request('/api/workspace/test/work/documents', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: 0, title: 'Requirements', role: 'requirements', status: 'approved', content: 'Original requirements' }) });
  expect(saved.status).toBe(200);
  const result = await saved.json();
  expect(result.assignment).toContain('requirements, approved');
  expect(result.contextRefreshed).toBe(true);
  const read = await app.request(`/api/workspace/test/work/documents/${result.guidance.documents[0].id}`);
  expect((await read.json()).content).toBe('Original requirements');
});

it('reports a saved plan conflict and refresh result without hiding the mutation', async () => {
  const first = await app.request('/api/workspace/test/work', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 0, workType: 'feature', size: 'small', assignment: { stage: 'design', objective: 'Shape the change', expectedOutput: 'A proposal', stopCondition: 'Before implementation' } }),
  });
  expect(first.status).toBe(200);
  expect((await first.json()).contextRefreshed).toBe(true);
  const stale = await app.request('/api/workspace/test/work', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 0, workType: 'feature', size: 'small', assignment: { stage: 'design', objective: 'Stale', expectedOutput: 'A proposal', stopCondition: 'Before implementation' } }),
  });
  expect(stale.status).toBe(409);
  expect((await stale.json()).error).toContain('another session');
});
it('rejects absent workspaces, malformed metadata, oversized input, and stale writes', async () => {
  expect((await app.request('/api/workspace/missing/work')).status).toBe(404);
  const request = (body: unknown) => app.request('/api/workspace/test/work/documents', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  expect((await request({ revision: 0, title: '', content: 'x' })).status).toBe(400);
  expect((await request({ revision: 0, title: 'Large', role: 'reference', content: 'x'.repeat(600_001) })).status).toBe(413);
  expect((await request({ revision: 0, title: 'First', role: 'reference', content: 'hello' })).status).toBe(200);
  expect((await request({ revision: 0, title: 'Stale', role: 'reference', content: 'world' })).status).toBe(409);
});
it('adds a document once when the same one is sent again', async () => {
  const send = (revision: number, id: string) => app.request('/api/workspace/test/work/documents', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, id, title: 'Start', role: 'reference', content: 'hello' }),
  });
  const id = '7b0c1c1e-3f5e-4a55-9b52-0d8f6c6f2a10';
  const first = await (await send(0, id)).json();
  expect(first.guidance.documents.map((doc: { id: string }) => doc.id)).toEqual([id]);
  const again = await send(first.guidance.revision, id.toUpperCase());
  expect(again.status).toBe(200);
  expect((await again.json()).guidance.documents).toEqual(first.guidance.documents);
  expect((await send(first.guidance.revision + 1, '../escape')).status).toBe(400);
});
it('serves authored planning notes and returns a conflict without replacing newer content', async () => {
  const initial = await (await app.request('/api/workspace/test/planning-notes')).json();
  const save = (content: string) => app.request('/api/workspace/test/planning-notes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: initial.revision, content }) });
  expect((await save('# Agreed sequence')).status).toBe(200);
  expect((await save('# Stale overwrite')).status).toBe(409);
  expect((await (await app.request('/api/workspace/test/planning-notes')).json()).content).toBe('# Agreed sequence');
  expect((await app.request('/api/workspace/missing/planning-notes')).status).toBe(404);
});

it('lists and previews root documents without registering sources, and serves safe downloads', async () => {
  await fs.writeFile(path.join(root, 'agent report.md'), '# Agent report');
  await fs.writeFile(path.join(root, 'brief.pdf'), '%PDF-1.7\nfixture');
  const list = await (await app.request('/api/workspace/test/documents')).json();
  expect(list.documents.map((doc: { name: string }) => doc.name)).toEqual(['agent report.md', 'brief.pdf']);
  const preview = await (await app.request('/api/workspace/test/documents/preview?name=agent%20report.md')).json();
  expect(preview).toMatchObject({ name: 'agent report.md', kind: 'markdown', content: '# Agent report' });
  expect(preview).not.toHaveProperty('bytes');
  const file = await app.request('/api/workspace/test/documents/file?name=brief.pdf');
  expect(file.headers.get('content-type')).toBe('application/pdf');
  expect(file.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await file.text()).toBe('%PDF-1.7\nfixture');
  const download = await app.request('/api/workspace/test/documents/file?name=agent%20report.md&download=1');
  expect(download.headers.get('content-disposition')).toContain('attachment;');
  expect((await app.request('/api/workspace/test/documents/preview?name=..%2Fescape.md')).status).toBe(400);
  expect((await app.request('/api/workspace/missing/documents')).status).toBe(404);

  await fs.mkdir(path.join(root, 'sub'));
  await fs.writeFile(path.join(root, 'sub', 'nested.md'), '# Nested');
  const subList = await (await app.request('/api/workspace/test/documents?folder=sub')).json();
  expect(subList.documents.map((doc: { name: string }) => doc.name)).toEqual(['sub/nested.md']);

  const subListTrailing = await (await app.request('/api/workspace/test/documents?folder=sub/')).json();
  expect(subListTrailing.documents.map((doc: { name: string }) => doc.name)).toEqual(['sub/nested.md']);
});

it('keeps HTML locked down unless it is explicitly opened in a browser', async () => {
  await fs.writeFile(path.join(root, 'page.html'), '<h1>Report</h1>');

  // Default delivery: never renders in a browser, never executes.
  const defaultHtml = await app.request('/api/workspace/test/documents/file?name=page.html');
  expect(defaultHtml.headers.get('content-disposition')).toContain('attachment;');
  expect(defaultHtml.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");

  // The open variant renders, and the sandbox directive is what keeps it away from this app.
  const opened = await app.request('/api/workspace/test/documents/file?name=page.html&open=1');
  const openedCsp = opened.headers.get('content-security-policy') ?? '';
  expect(opened.headers.get('content-disposition')).toContain('inline;');
  expect(opened.headers.get('content-type')).toBe('text/html; charset=utf-8');
  expect(opened.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await opened.text()).toBe('<h1>Report</h1>');
  // Scripts and remote subresources work, which is the entire point of opening it.
  expect(openedCsp).toContain('allow-scripts');
  expect(openedCsp).toMatch(/default-src \* /);
  // Opaque origin, so it cannot read this app's cookies or storage.
  expect(openedCsp).toContain('sandbox');
  expect(openedCsp).not.toContain('allow-same-origin');
  // A new tab must not escape the sandbox entirely.
  expect(openedCsp).not.toContain('allow-popups-to-escape-sandbox');

  // Opening one does not loosen delivery of anything else.
  const other = await app.request('/api/workspace/test/documents/file?name=page.html&download=1');
  expect(other.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
  expect(other.headers.get('content-disposition')).toContain('attachment;');
  const afterOpen = await app.request('/api/workspace/test/documents/file?name=page.html');
  expect(afterOpen.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
});

it('lists data files outside the workspace repositories, opens them by name, and still lists when the manifest cannot be read', async () => {
  await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({ id: 'test', branchName: 'test', description: 'Test', repos: ['/somewhere/else/api'], assistants: [], mode: 'worktree' }));
  await fs.mkdir(path.join(root, 'api'));
  await fs.writeFile(path.join(root, 'api', 'package.json'), '{"name":"api"}');
  await fs.writeFile(path.join(root, 'api', 'README.md'), '# api');
  await fs.writeFile(path.join(root, 'spec.json'), '{"openapi":"3.1.0"}');
  const names = async () => ((await (await app.request('/api/workspace/test/documents?recursive=1')).json()).documents as { name: string }[]).map((doc) => doc.name);

  // The repository's checkout is `api` inside the workspace: its package.json is not a document, the workspace's spec.json is,
  // and contextspace.json (ContextSpace's own manifest) is neither.
  expect(await names()).toEqual(['api/README.md', 'spec.json']);
  const preview = await (await app.request('/api/workspace/test/documents/preview?name=spec.json')).json();
  expect(preview).toMatchObject({ name: 'spec.json', kind: 'text', content: '{"openapi":"3.1.0"}' });
  expect((await app.request('/api/workspace/test/documents/preview?name=api%2Fpackage.json')).status).toBe(200);

  // An unreadable manifest must not take the listing down: every data file is listed instead.
  await fs.writeFile(path.join(root, 'contextspace.json'), '{ not json');
  expect(await names()).toEqual(['api/package.json', 'api/README.md', 'spec.json']);
});

it('reads the brief without the branch fleet, which runs git in every repository', async () => {
  expect((await app.request('/api/workspace/test/work')).status).toBe(200);
  expect(vi.mocked(loadWorkspaceLifecycle)).toHaveBeenLastCalledWith(root, { includeFleet: false });
});

it('saves documents, creates document folders, and moves documents via endpoints', async () => {
  // Save new document
  const saveRes = await app.request('/api/workspace/test/documents', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'guide.md', content: '# Guide content' }),
  });
  expect(saveRes.status).toBe(200);
  const savedDoc = await saveRes.json();
  expect(savedDoc).toMatchObject({ name: 'guide.md', kind: 'markdown', content: '# Guide content' });
  expect(await fs.readFile(path.join(root, 'guide.md'), 'utf-8')).toBe('# Guide content');

  // Create folder
  const folderRes = await app.request('/api/workspace/test/documents/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder: 'archive/2026' }),
  });
  expect(folderRes.status).toBe(200);
  expect(await folderRes.json()).toEqual({ folder: 'archive/2026' });
  expect((await fs.stat(path.join(root, 'archive', '2026'))).isDirectory()).toBe(true);

  // Move document
  const moveRes = await app.request('/api/workspace/test/documents/move', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'guide.md', to: 'archive/2026/guide.md' }),
  });
  expect(moveRes.status).toBe(200);
  expect(await moveRes.json()).toEqual({ from: 'guide.md', to: 'archive/2026/guide.md', author: 'user' });
  expect(await fs.readFile(path.join(root, 'archive', '2026', 'guide.md'), 'utf-8')).toBe('# Guide content');
  await expect(fs.access(path.join(root, 'guide.md'))).rejects.toThrow();

  // Rejects invalid input
  const badRes = await app.request('/api/workspace/test/documents', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'bad.exe', content: 'x' }),
  });
  expect(badRes.status).toBe(400);
});

it('previews binary and metaOnly documents without reading file bytes, and streams files directly', async () => {
  // Create a 30 MB PDF
  const pdfPath = path.join(root, 'large.pdf');
  const fh = await fs.open(pdfPath, 'w');
  await fh.truncate(30 * 1024 * 1024);
  await fh.close();

  const readSpy = vi.spyOn(fsSafety, 'readFileHandleAtMost');

  // Binary preview returns metadata with zero bytes read
  const previewRes = await app.request('/api/workspace/test/documents/preview?name=large.pdf');
  expect(previewRes.status).toBe(200);
  const preview = await previewRes.json();
  expect(preview).toMatchObject({
    name: 'large.pdf',
    kind: 'pdf',
    mime: 'application/pdf',
    size: 30 * 1024 * 1024,
  });
  expect(preview.content).toBeUndefined();
  expect(readSpy).not.toHaveBeenCalled();

  // Text preview with ?meta=1 returns metadata with zero bytes read
  await fs.writeFile(path.join(root, 'sample.html'), '<h1>Sample</h1>');
  const metaRes = await app.request('/api/workspace/test/documents/preview?name=sample.html&meta=1');
  expect(metaRes.status).toBe(200);
  const metaJson = await metaRes.json();
  expect(metaJson).toMatchObject({
    name: 'sample.html',
    kind: 'html',
    size: 15,
  });
  expect(metaJson.content).toBeUndefined();
  expect(readSpy).not.toHaveBeenCalled();

  // /documents/file streams the PDF with correct headers
  const fileRes = await app.request('/api/workspace/test/documents/file?name=large.pdf');
  expect(fileRes.status).toBe(200);
  expect(fileRes.headers.get('content-type')).toBe('application/pdf');
  expect(fileRes.headers.get('content-length')).toBe(String(30 * 1024 * 1024));
  expect(fileRes.headers.get('cache-control')).toBe('no-store');

  readSpy.mockRestore();
});


it('selects the configured repository worktree instead of workspace sentinel content', async () => {
  await fs.mkdir(path.join(root, 'api'));
  await fs.writeFile(path.join(root, 'guide.md'), 'workspace sentinel');
  await fs.writeFile(path.join(root, 'api', 'guide.md'), 'isolated api sentinel');
  await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({ repos: ['/unused/source/api'], mode: 'worktree' }));
  const response = await app.request('/api/workspace/test/documents/preview?name=guide.md&repo=api');
  expect(response.status).toBe(200);
  expect((await response.json()).content).toBe('isolated api sentinel');
});

it('serves the same relative text and image from workspace, isolated worktree and external reference', async () => {
  const workspace = path.join(root, 'workspace');
  const api = path.join(root, 'isolated-api');
  const source = path.join(root, 'source/api');
  const web = path.join(root, 'reference/web');
  for (const [dir, content] of [[workspace, 'workspace'], [api, 'isolated'], [source, 'source'], [web, 'reference']]) {
    await fs.mkdir(path.join(dir, 'docs'), { recursive: true });
    await fs.writeFile(path.join(dir, 'docs/guide.md'), content);
    await fs.writeFile(path.join(dir, 'docs/image.png'), Buffer.from(content));
  }
  await fs.writeFile(path.join(workspace, 'contextspace.json'), JSON.stringify({ mode: 'in-place', repos: [source, web], isolatedRepos: { api: { worktreePath: api } } }));
  const scoped = new Hono();
  registerWorkGuidanceRoutes(scoped, async () => workspace);
  for (const [query, content] of [['', 'workspace'], ['&repo=api', 'isolated'], ['&repo=web', 'reference']]) {
    const preview = await scoped.request(`/api/workspace/test/documents/preview?name=docs/guide.md${query}`);
    expect(preview.status).toBe(200);
    expect((await preview.json()).content).toBe(content);
    const text = await scoped.request(`/api/workspace/test/documents/file?name=docs/guide.md${query}&download=1`);
    expect(text.headers.get('content-disposition')).toContain('attachment;');
    expect(await text.text()).toBe(content);
    const image = await scoped.request(`/api/workspace/test/documents/file?name=docs/image.png${query}`);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(image.headers.get('content-disposition')).toContain('inline;');
    expect(Buffer.from(await image.arrayBuffer())).toEqual(Buffer.from(content));
  }
  for (const repo of ['', 'missing', '../api', 'C:api']) {
    for (const route of ['preview', 'file']) {
      expect((await scoped.request(`/api/workspace/test/documents/${route}?name=docs/guide.md&repo=${encodeURIComponent(repo)}`)).status).toBe(400);
    }
  }
  await fs.writeFile(path.join(workspace, 'contextspace.json'), JSON.stringify({ repos: [source, path.join(root, 'other/api')] }));
  expect((await scoped.request('/api/workspace/test/documents/preview?name=docs/guide.md&repo=api')).status).toBe(400);
  await fs.rm(path.join(workspace, 'contextspace.json'));
  expect((await (await scoped.request('/api/workspace/test/documents/preview?name=docs/guide.md')).json()).content).toBe('workspace');
  expect((await scoped.request('/api/workspace/test/documents/file?name=docs/guide.md&repo=api')).status).toBe(400);
});

it('retains document path and symlink protections on a selected repository and keeps writes workspace scoped', async () => {
  const api = path.join(root, 'api');
  await fs.mkdir(path.join(api, '.git'), { recursive: true });
  await fs.writeFile(path.join(api, '.git/secret.md'), 'closed');
  await fs.writeFile(path.join(root, 'outside.md'), 'outside');
  await fs.symlink(path.join(root, 'outside.md'), path.join(api, 'linked.md'));
  await fs.symlink(root, path.join(api, 'linked-dir'));
  await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({ mode: 'worktree', repos: ['/source/api'] }));
  for (const name of ['../outside.md', 'C:/outside.md', '.git/secret.md', 'linked.md', 'linked-dir/outside.md']) {
    for (const route of ['preview', 'file']) {
      const res = await app.request(`/api/workspace/test/documents/${route}?repo=api&name=${encodeURIComponent(name)}`);
      expect(res.status).toBe(400);
    }
  }
  const write = await app.request('/api/workspace/test/documents?repo=api', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'written.md', content: 'workspace only' }) });
  expect(write.status).toBe(200);
  expect(await fs.readFile(path.join(root, 'written.md'), 'utf8')).toBe('workspace only');
  await expect(fs.access(path.join(api, 'written.md'))).rejects.toThrow();
});

it('enforces createOnly and expectedRevision 409 conflict payloads and returns preview revision/editability', async () => {
  const createRes = await app.request('/api/workspace/test/documents', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'draft.md', content: '# Draft V1', createOnly: true }),
  });
  expect(createRes.status).toBe(200);
  const created = await createRes.json();
  expect(created.revision).toMatch(/^[a-f0-9]{64}$/);

  const dupRes = await app.request('/api/workspace/test/documents', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'draft.md', content: '# Overwrite', createOnly: true }),
  });
  expect(dupRes.status).toBe(409);
  expect(await dupRes.json()).toMatchObject({
    code: 'ALREADY_EXISTS',
    currentRevision: created.revision,
    currentContent: '# Draft V1',
  });

  const previewRes = await app.request('/api/workspace/test/documents/preview?name=draft.md');
  expect(previewRes.status).toBe(200);
  expect(await previewRes.json()).toMatchObject({
    name: 'draft.md',
    revision: created.revision,
    editable: true,
  });

  await fs.writeFile(path.join(root, 'AGENTS.md'), '# Agents');
  const agentsPreview = await (await app.request('/api/workspace/test/documents/preview?name=AGENTS.md')).json();
  expect(agentsPreview).toMatchObject({
    name: 'AGENTS.md',
    editable: false,
    readOnlyReason: 'Generated by ContextSpace — refreshed automatically.',
  });

  const v2Res = await app.request('/api/workspace/test/documents', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'draft.md', content: '# Draft V2', expectedRevision: created.revision }),
  });
  expect(v2Res.status).toBe(200);
  const v2 = await v2Res.json();

  const staleRes = await app.request('/api/workspace/test/documents', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'draft.md', content: '# My Draft', expectedRevision: created.revision }),
  });
  expect(staleRes.status).toBe(409);
  expect(await staleRes.json()).toMatchObject({
    code: 'CONFLICT',
    currentRevision: v2.revision,
    currentContent: '# Draft V2',
  });
  expect(await fs.readFile(path.join(root, 'draft.md'), 'utf-8')).toBe('# Draft V2');
});

it('handles multipart POST /documents/upload with conflict, validation, and 404 checks', async () => {
  const form1 = new FormData();
  form1.append('folder', 'design');
  form1.append('file', new File(['# Hello Upload\n'], 'C:\\fakepath\\upload.md', { type: 'text/markdown' }));
  const up1 = await app.request('/api/workspace/test/documents/upload', { method: 'POST', body: form1 });
  expect(up1.status).toBe(200);
  const up1Json = await up1.json();
  expect(up1Json).toMatchObject({ name: 'design/upload.md', kind: 'markdown' });
  expect(up1Json.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(await fs.readFile(path.join(root, 'design', 'upload.md'), 'utf-8')).toBe('# Hello Upload\n');

  // Duplicate returns 409 ALREADY_EXISTS
  const formDup = new FormData();
  formDup.append('folder', 'design');
  formDup.append('file', new File(['# New Version'], 'upload.md', { type: 'text/markdown' }));
  const dup = await app.request('/api/workspace/test/documents/upload', { method: 'POST', body: formDup });
  expect(dup.status).toBe(409);
  expect(await dup.json()).toMatchObject({ code: 'ALREADY_EXISTS' });

  // Name override creates clean copy
  const formCopy = new FormData();
  formCopy.append('folder', 'design');
  formCopy.append('name', 'upload-2.md');
  formCopy.append('file', new File(['# Second Version'], 'upload.md', { type: 'text/markdown' }));
  const copyRes = await app.request('/api/workspace/test/documents/upload', { method: 'POST', body: formCopy });
  expect(copyRes.status).toBe(200);
  expect((await copyRes.json()).name).toBe('design/upload-2.md');

  // Bad extension, traversal, invalid UTF-8, missing workspace
  const badExt = new FormData();
  badExt.append('file', new File(['MZ'], 'evil.exe', { type: 'application/octet-stream' }));
  expect((await app.request('/api/workspace/test/documents/upload', { method: 'POST', body: badExt })).status).toBe(400);

  const badUtf8 = new FormData();
  badUtf8.append('file', new File([new Uint8Array([0xff, 0xfe])], 'bad.md', { type: 'text/markdown' }));
  expect((await app.request('/api/workspace/test/documents/upload', { method: 'POST', body: badUtf8 })).status).toBe(400);

  const badTraversal = new FormData();
  badTraversal.append('folder', '../outside');
  badTraversal.append('file', new File(['x'], 'note.md', { type: 'text/markdown' }));
  expect((await app.request('/api/workspace/test/documents/upload', { method: 'POST', body: badTraversal })).status).toBe(400);

  const missingWs = new FormData();
  missingWs.append('file', new File(['x'], 'note.md', { type: 'text/markdown' }));
  expect((await app.request('/api/workspace/missing/documents/upload', { method: 'POST', body: missingWs })).status).toBe(404);
});

it('lists, saves, and retires drafts for a slashed workspace ID', async () => {
  const localHome = await fs.mkdtemp(path.join(os.tmpdir(), 'guidance-drafts-'));
  vi.stubEnv('CONTEXTSPACE_HOME', localHome);
  const nested = new Hono();
  registerWorkGuidanceRoutes(nested, async (id) => id === 'feat/child' ? root : null);
  const url = '/api/workspace/feat%2Fchild/documents/drafts';
  const input = { name: 'notes.md', draft: 'My unsaved text', baseContent: 'Previous' };
  try {
    expect((await nested.request(url)).status).toBe(200);
    const saved = await nested.request(url, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
    expect(saved.status).toBe(200);
    const { draftRevision } = await saved.json();
    expect((await (await nested.request(url)).json()).drafts).toEqual([expect.objectContaining({ ...input, draftRevision })]);
    expect((await nested.request(`${url}?name=notes.md&expectedDraftRevision=${draftRevision}`, { method: 'DELETE' })).status).toBe(200);
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(localHome, { recursive: true, force: true });
  }
});

it.each(['..', '.', 'feat/..', 'feat/./child', 'feat//child', 'feat\\child', '/feat', 'feat/', 'feat:child', 'feat\x00child', 'feat\x7fchild'])(
  'rejects invalid workspace ID %j on draft routes',
  async (id) => {
    const url = `http://localhost/api/workspace/${encodeURIComponent(id)}/documents/drafts`;
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const request = new Request(url, { method });
      // Fetch normalizes standalone dot segments before Hono can validate them.
      if (id === '.' || id === '..') Object.defineProperty(request, 'url', { value: url });
      expect((await app.fetch(request)).status).toBe(400);
    }
  },
);

it('validates draft requests, keeps drafts out of the catalog, and fences stale windows', async () => {
  const localHome = await fs.mkdtemp(path.join(os.tmpdir(), 'guidance-drafts-'));
  vi.stubEnv('CONTEXTSPACE_HOME', localHome);
  const url = '/api/workspace/test/documents/drafts';
  const put = (body: unknown, target = url) => app.request(target, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const remove = (revision: string, name = 'notes.md') =>
    app.request(`${url}?name=${encodeURIComponent(name)}&expectedDraftRevision=${revision}`, { method: 'DELETE' });
  const input = { name: 'notes.md', draft: 'My unsaved text', baseContent: 'Previous', baseRevision: 'a'.repeat(64) };
  try {
    expect((await app.request('/api/workspace/missing/documents/drafts')).status).toBe(404);
    expect((await put({ ...input, name: '../notes.md' })).status).toBe(400);
    expect((await remove('no')).status).toBe(400);
    expect((await remove('0', 'AGENTS.md')).status).toBe(400);
    expect((await put({ ...input, draft: 'a'.repeat(2 * 1024 * 1024) })).status).toBe(413);
    expect((await app.request('/api/workspace/test/documents/preview?name=notes.md')).status).toBe(404);

    const first = await (await put(input)).json();
    const newer = await put({ ...input, draft: 'More recent', expectedDraftRevision: first.draftRevision });
    expect(newer.status).toBe(200);
    const { draftRevision } = await newer.json();
    const stale = await put({ ...input, expectedDraftRevision: first.draftRevision });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ currentDraftRevision: draftRevision, retired: false });
    expect((await remove(String(first.draftRevision))).status).toBe(409);
    const listed = await app.request(url);
    expect(listed.headers.get('cache-control')).toBe('no-store');
    expect((await listed.json()).drafts).toEqual([expect.objectContaining({ ...input, draft: 'More recent', draftRevision })]);
    expect((await (await app.request('/api/workspace/test/documents/catalog')).json()).items).toEqual([]);
    expect(await fs.readdir(root)).toEqual(['contextspace.json']);

    const manifest = path.join(root, 'contextspace.json');
    const original = JSON.parse(await fs.readFile(manifest, 'utf8'));
    await fs.writeFile(manifest, JSON.stringify({ ...original, archivedAt: '2026-10-01' }));
    expect(await (await put({ ...input, expectedDraftRevision: draftRevision })).json()).toMatchObject({ code: 'WORKSPACE_ARCHIVED' });
    expect(await (await remove(String(draftRevision))).json()).toMatchObject({ code: 'WORKSPACE_ARCHIVED' });
    expect((await (await app.request(url)).json()).drafts).toHaveLength(1);
    await fs.writeFile(manifest, JSON.stringify(original));
    expect((await remove(String(draftRevision))).status).toBe(200);
    expect((await (await app.request(url)).json()).drafts).toEqual([]);
    const retired = await put({ ...input, expectedDraftRevision: draftRevision });
    expect(retired.status).toBe(409);
    expect(await retired.json()).toMatchObject({ currentDraftRevision: draftRevision + 1, retired: true });

    await fs.rm(path.join(localHome, 'document-drafts'), { recursive: true });
    await fs.writeFile(path.join(localHome, 'document-drafts'), 'unavailable');
    expect((await put(input)).status).toBe(503);
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(localHome, { recursive: true, force: true });
  }
});
