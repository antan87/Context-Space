/**
 * @module http/service-routes
 * The services of a workspace: which there are, starting and stopping them, and their logs.
 */

import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import * as fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import * as path from 'node:path';

import { loadConfig } from '../core/workspace/config.js';
import { serverEventBus } from '../core/app/event-bus.js';
import { PRIMARY_LOGS_DIR, LEGACY_LOGS_DIR } from '../utils/constants.js';
import {
  detectAllServices,
  suggestProcfiles,
  detectOrchestrationTools,
  startServices,
  stopServices,
  startService,
  stopService,
  restartService,
  startOrchestrator,
  stopOrchestrator,
  stopRecordedOrchestrator,
  tailLogFile,
  loadRunningState,
} from '../orchestration/index.js';
import { assertWithin, errorResponse, resolveWorkspacePath } from './request.js';

function getWorkspaceLogDir(workspacePath: string): string {
  const primary = path.join(workspacePath, PRIMARY_LOGS_DIR);
  const legacy = path.join(workspacePath, LEGACY_LOGS_DIR);
  if (existsSync(primary)) return primary;
  if (existsSync(legacy)) return legacy;
  return primary;
}

/** Resolve + contain a service log path; names may contain '/' (repo/sub). */
function resolveServiceLogFile(workspacePath: string, serviceName: string): string {
  const logDir = getWorkspaceLogDir(workspacePath);
  return assertWithin(logDir, path.join(logDir, `${serviceName}.log`));
}

/** Mounted behind the server's guards. */
export function registerServiceRoutes(app: Hono): void {
  // Get status of running services in all/specific workspace
  app.get('/api/workspace/:id/services', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      // Detect all services
      const services = await detectAllServices(workspacePath);
      // Detect existing tools
      const tools = await detectOrchestrationTools(workspacePath);
      // Get currently running services from running state
      const runningState = await loadRunningState(workspacePath);

      return c.json({
        services,
        orchestrationTools: tools,
        runningState: runningState?.services || [],
        runningOrchestrators: runningState?.orchestrators || [],
        failures: runningState?.failures || [],
        // One suggestion per repository that declares nothing, even when others do.
        suggestions: suggestProcfiles(services.filter((service) => !service.declared)),
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Start services in workspace. Configs are re-detected server-side —
  // the client only says "start", never what to execute. Only services the
  // repositories declare start together; guessed ones start one at a time.
  app.post('/api/workspace/:id/services/start', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const logDir = getWorkspaceLogDir(workspacePath);

      const declared = (await detectAllServices(workspacePath)).filter((service) => service.declared);
      if (declared.length === 0) {
        return c.json({ error: 'No declared services. Add a Procfile.dev with one `name: command` line per process, or start a guessed service on its own.' }, 409);
      }
      const results = await startServices(declared, workspacePath, logDir);
      serverEventBus.emitAppEventCoalesced('services', id, 100);
      return c.json({ success: results.every((result) => result.status === 'running'), results });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Stop services in workspace
  app.post('/api/workspace/:id/services/stop', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      await stopServices(workspacePath);
      serverEventBus.emitAppEventCoalesced('services', id, 100);
      return c.json({ success: true });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Per-service start / stop / restart. The service config is re-detected
  // by name server-side; the client never supplies a command.
  app.post('/api/workspace/:id/services/:serviceName/:action{start|stop|restart}', async (c) => {
    try {
      const id = c.req.param('id');
      const serviceName = c.req.param('serviceName');
      const action = c.req.param('action') as 'start' | 'stop' | 'restart';
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const logDir = getWorkspaceLogDir(workspacePath);

      if (action === 'stop') {
        const stopped = await stopService(workspacePath, serviceName);
        serverEventBus.emitAppEventCoalesced('services', id, 100);
        return c.json({ success: true, stopped });
      }

      const services = await detectAllServices(workspacePath);
      const service = services.find((s) => s.name === serviceName);
      if (!service) {
        return c.json({ error: `Unknown service "${serviceName}" in this workspace.` }, 404);
      }
      const result = action === 'restart'
        ? await restartService(service, workspacePath, logDir)
        : await startService(service, workspacePath, logDir);
      serverEventBus.emitAppEventCoalesced('services', id, 100);
      return c.json({ success: result.status === 'running', service: result, reason: result.reason });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Get service logs (backfill). Returns the trailing 50KB and the byte
  // offset the read ended at, so the SSE stream can resume exactly there.
  app.get('/api/workspace/:id/services/logs/:serviceName', async (c) => {
    try {
      const id = c.req.param('id');
      const serviceName = c.req.param('serviceName');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const logFile = resolveServiceLogFile(workspacePath, serviceName);

      let content = '';
      let size = 0;
      try {
        const fd = await fs.open(logFile, 'r');
        try {
          const stats = await fd.stat();
          size = stats.size;
          const start = Math.max(0, size - 50000);
          const buffer = Buffer.alloc(size - start);
          await fd.read(buffer, 0, buffer.length, start);
          content = buffer.toString('utf-8');
        } finally {
          await fd.close();
        }
      } catch {
        content = 'No logs available yet.';
      }

      return c.json({ logs: content, size });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Live log stream (SSE): tails the log file from ?offset onward,
  // emitting 'log' events with JSON-encoded chunks (raw SSE frames would mangle
  // embedded newlines). A 15s ping keeps idle streams alive.
  app.get('/api/workspace/:id/services/logs/:serviceName/stream', async (c) => {
    // Resolve + validate the log path BEFORE opening the stream so a bad name
    // (e.g. a traversal attempt) returns a clean error, mirroring the backfill
    // route, rather than a raw 500 from an uncaught throw.
    let logFile: string;
    let startOffset: number | undefined;
    try {
      const id = c.req.param('id');
      const serviceName = c.req.param('serviceName');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      logFile = resolveServiceLogFile(workspacePath, serviceName);
      const offsetParam = Number.parseInt(c.req.query('offset') ?? '', 10);
      startOffset = Number.isFinite(offsetParam) && offsetParam >= 0 ? offsetParam : undefined;
    } catch (error) {
      return errorResponse(c, error);
    }

    c.header('Content-Type', 'text/event-stream');
    c.header('Cache-Control', 'no-cache');
    c.header('Connection', 'keep-alive');

    return streamSSE(c, async (stream) => {
      await stream.writeSSE({ event: 'init', data: JSON.stringify({ offset: startOffset ?? null }) });

      await new Promise<void>((resolve) => {
        let done = false;
        const cleanup = () => {
          if (done) return;
          done = true;
          tail.stop();
          clearInterval(heartbeat);
          resolve();
        };

        const tail = tailLogFile(
          logFile,
          (chunk) => {
            stream.writeSSE({ event: 'log', data: JSON.stringify({ chunk }) }).catch(cleanup);
          },
          { startOffset },
        );

        const heartbeat = setInterval(() => {
          stream.writeSSE({ event: 'ping', data: '{}' }).catch(cleanup);
        }, 15_000);

        stream.onAbort(cleanup);
      });
    });
  });

  // Orchestration tools: start/stop by detection id only — the tool is
  // re-detected server-side and the client can never supply a command.
  app.post('/api/workspace/:id/orchestrators/:action{start|stop}', async (c) => {
    try {
      const id = c.req.param('id');
      const action = c.req.param('action') as 'start' | 'stop';
      const body = await c.req.json() as { id?: string };
      if (!body.id || typeof body.id !== 'string') {
        return c.json({ error: 'Missing orchestrator "id" in request body' }, 400);
      }
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);
      const logDir = getWorkspaceLogDir(workspacePath);

      const tools = await detectOrchestrationTools(workspacePath);
      const detection = tools.find((t) => t.id === body.id);
      if (!detection) {
        // A recorded tool that is no longer detected can still be stopped.
        if (action === 'stop' && await stopRecordedOrchestrator(body.id, workspacePath)) {
          serverEventBus.emitAppEventCoalesced('services', id, 100);
          return c.json({ success: true });
        }
        return c.json({ error: `Unknown orchestration tool "${body.id}" in this workspace.` }, 404);
      }

      if (action === 'start') {
        const running = await startOrchestrator(detection, workspacePath, logDir);
        serverEventBus.emitAppEventCoalesced('services', id, 100);
        return c.json({ success: true, orchestrator: running });
      }
      await stopOrchestrator(detection, workspacePath);
      serverEventBus.emitAppEventCoalesced('services', id, 100);
      return c.json({ success: true });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
