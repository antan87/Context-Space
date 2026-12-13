import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isContextSpaceRegistration, parseLenientJson } from './antigravity-mcp.js';

describe('Antigravity MCP registration check', () => {
  it('reads an MCP file with comments and trailing commas, as Antigravity does', () => {
    const raw = `{
      // my servers
      "mcpServers": {
        /* files */ "fs": { "command": "npx", "args": ["-y", "server-fs", "https://x.test/a//b"], /* end */ },
      }, // end
    }`;
    expect(parseLenientJson(raw)).toEqual({ mcpServers: { fs: { command: 'npx', args: ['-y', 'server-fs', 'https://x.test/a//b'] } } });
  });

  it('keeps commas, slashes and escaped quotes inside strings', () => {
    expect(parseLenientJson('{"a": "x, }", "b": "/* no */", "c": "say \\"hi\\", // ok"}'))
      .toEqual({ a: 'x, }', b: '/* no */', c: 'say "hi", // ok' });
  });

  it('recognises ContextSpace by its launcher, not by a word in a path', async () => {
    const engine = mkdtempSync(path.join(tmpdir(), 'agm-engine-'));
    writeFileSync(path.join(engine, 'package.json'), JSON.stringify({ name: '@mrpatronz/nexusflow', version: '9.9.9' }));
    mkdirSync(path.join(engine, 'dist'));
    const other = mkdtempSync(path.join(tmpdir(), 'agm-other-'));
    writeFileSync(path.join(other, 'package.json'), JSON.stringify({ name: 'mycontextspace-tools' }));

    expect(await isContextSpaceRegistration('contextspace-mcp', { command: 'anything' })).toBe(true);
    expect(await isContextSpaceRegistration('cs', { command: '/home/me/.contextspace/bin/ctxspace', args: ['mcp', 'run'] })).toBe(true);
    expect(await isContextSpaceRegistration('cs', { command: 'C:\\tools\\ctxspace.cmd', args: ['mcp', 'run'] })).toBe(true);
    expect(await isContextSpaceRegistration('cs', { command: 'npx', args: ['-y', '@mrpatronz/nexusflow@latest', 'mcp', 'run'] })).toBe(true);
    expect(await isContextSpaceRegistration('cs', { command: 'cmd', args: ['/c', 'npx', '-y', '@mrpatronz/nexusflow@latest', 'mcp', 'run'] })).toBe(true);
    expect(await isContextSpaceRegistration('cs', { command: 'node', args: [path.join(engine, 'dist', 'index.js'), 'mcp', 'run', '/ws'] })).toBe(true);

    // A relative entry resolves from the server's cwd, relative to the review's folder.
    expect(await isContextSpaceRegistration('rel', { command: 'node', args: ['dist/index.js', 'mcp', 'run'] }, engine)).toBe(true);
    expect(await isContextSpaceRegistration('rel', { command: 'node', cwd: path.basename(engine), args: ['dist/index.js', 'mcp', 'run'] }, path.dirname(engine))).toBe(true);

    expect(await isContextSpaceRegistration('files', { command: 'npx', args: ['-y', 'server-fs', '/home/me/Dev/projects/NexusFlow'] })).toBe(false);
    expect(await isContextSpaceRegistration('git', { command: 'uvx', args: ['mcp-server-git', '--repository', '/home/me/.contextspace/ws'] })).toBe(false);
    expect(await isContextSpaceRegistration('mine', { command: 'node', args: [path.join(other, 'index.js'), 'mcp', 'run', '/home/me/NexusFlow'] })).toBe(false);
  });
});
