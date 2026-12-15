import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Real backend and PTY, isolated from the developer's ContextSpace data.
const root = await mkdtemp(path.join(tmpdir(), 'contextspace-terminal-e2e-'));
// Set both brand aliases so the fixture remains isolated even on Windows,
// where a pre-existing runner environment can otherwise make the config
// resolver fall back to the user's real home directory.
const configHome = path.resolve(root, 'config');
// The shell's own start-up files come from HOME. A developer's line editor (ble.sh and the like) can take the test's
// fast typing for a paste and wait for more lines, so the shells here start from an empty home instead.
process.env.HOME = root;
process.env.USERPROFILE = root;
process.env.CONTEXTSPACE_HOME = configHome;
process.env.NEXUSFLOW_HOME = configHome;
const workspace = path.join(root, 'workspaces', 'terminal-test');
await mkdir(workspace, { recursive: true });
await mkdir(configHome, { recursive: true });
await writeFile(path.join(configHome, 'config.json'), JSON.stringify({ version: '1.0.0', devDir: root, workspacesDir: path.dirname(workspace), storageProvider: 'local' }));
await writeFile(path.join(workspace, 'contextspace.json'), JSON.stringify({ id: 'terminal-test', branchName: 'terminal-test', description: 'Isolated native terminal test', workspacePath: workspace, repos: [], assistants: [], createdAt: new Date().toISOString() }));
const other = path.join(root, 'workspaces', 'terminal-other');
await mkdir(other);
await writeFile(path.join(other, 'contextspace.json'), JSON.stringify({ id: 'terminal-other', branchName: 'terminal-other', workspacePath: other, repos: [], assistants: [], createdAt: new Date().toISOString() }));
const { app, startServer } = await import('../../dist/server.js');
if (process.env.GUI_DIST) {
  const { Hono } = await import('hono');
  const { serveStatic } = await import('@hono/node-server/serve-static');
  const assets = new Hono();
  assets.get('*', serveStatic({ root: path.resolve(process.env.GUI_DIST), index: 'index.html' }));
  const backend = app.fetch.bind(app);
  app.fetch = async (request, ...args) => {
    if (request.method === 'GET' && !new URL(request.url).pathname.startsWith('/api/')) {
      const response = await assets.fetch(request);
      if (response.status !== 404) return response;
    }
    return backend(request, ...args);
  };
}
await startServer(Number(process.env.TERMINAL_E2E_PORT ?? '4187'), { strictPort: true });
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
