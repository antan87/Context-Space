import type { AddressInfo } from 'node:net';
import { serve, upgradeWebSocket } from '@hono/node-server';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

import { registerTerminalRoutes } from './routes.js';

/** Over a real connection: who may open the terminal's socket is decided before it opens. */
describe('opening the terminal socket', () => {
  const app = new Hono();
  registerTerminalRoutes(app, upgradeWebSocket, async () => '/nowhere');
  let server: ReturnType<typeof serve>;
  let host = '';

  beforeAll(async () => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1', websocket: { server: new WebSocketServer({ noServer: true }) } });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));

  /** The status that refused the socket, or 'open'. */
  const open = (headers: Record<string, string>) => new Promise<number | 'open'>((resolve, reject) => {
    const socket = new WebSocket(`ws://${host}/ws/terminal`, { headers });
    socket.once('open', () => { socket.terminate(); resolve('open'); });
    socket.once('unexpected-response', (_request, response) => { response.resume(); resolve(response.statusCode ?? 0); });
    socket.once('error', reject);
  });
  const cookie = 'contextspace_terminal_owner=someone';

  it('opens for the app itself', async () => {
    expect(await open({ origin: `http://${host}`, cookie })).toBe('open');
  });

  it('refuses another website, a missing origin, and a browser without the terminal cookie', async () => {
    expect(await open({ origin: 'https://evil.example', cookie })).toBe(403);
    expect(await open({ cookie })).toBe(403);
    expect(await open({ origin: `http://${host}` })).toBe(403);
  });
});
