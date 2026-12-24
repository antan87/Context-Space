/**
 * @module http/schedule-routes
 * Work that a workspace repeats on its own, such as syncing.
 */

import type { Hono } from 'hono';
import { z } from 'zod';
import * as path from 'node:path';

import { loadConfig } from '../core/workspace/config.js';
import { loadFeatureConfig } from '../core/workspace/workspace.js';
import {
  addSchedule,
  loadSchedules,
  nextDueAt,
  parseInterval,
  removeSchedule,
  runJob,
  setScheduleEnabled,
} from '../workspaces/scheduler.js';

const createScheduleInput = z.object({
  task: z.enum(['sync', 'refresh'], {
    message: 'task must be "sync" or "refresh"',
  }),
  intervalMinutes: z.number().optional(),
  every: z.string().optional(),
  workspacePath: z.string().optional(),
  workspaceId: z.string().optional(),
});

const scheduleEnabledInput = z.object({
  enabled: z.boolean().optional(),
});

/** Mounted behind the server's guards. */
export function registerScheduleRoutes(app: Hono): void {
  // List all scheduled jobs (with computed next-due time)
  app.get('/api/schedules', async (c) => {
    const store = await loadSchedules();
    const jobs = store.jobs.map((job) => ({
      ...job,
      nextDueAt: nextDueAt(job)?.toISOString() ?? null,
    }));
    return c.json({ jobs });
  });

  // Create a scheduled job
  app.post('/api/schedules', async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const parsed = createScheduleInput.safeParse(raw);
    if (!parsed.success) {
      const taskError = parsed.error.issues.find((issue) => issue.path.includes('task'));
      if (taskError) {
        return c.json({ error: 'task must be "sync" or "refresh"' }, 400);
      }
      return c.json({ error: parsed.error.issues[0]?.message || 'Invalid schedule payload' }, 400);
    }
    const body = parsed.data;

    const intervalMinutes =
      typeof body.intervalMinutes === 'number' && body.intervalMinutes > 0
        ? Math.floor(body.intervalMinutes)
        : parseInterval(String(body.every ?? ''));
    if (!intervalMinutes) {
      return c.json({ error: 'Provide intervalMinutes (> 0) or every (e.g. "30m", "2h", "1d")' }, 400);
    }

    const config = await loadConfig();
    const workspacePath = body.workspacePath
      ? body.workspacePath
      : body.workspaceId
        ? path.join(config.workspacesDir, body.workspaceId)
        : null;
    if (!workspacePath) {
      return c.json({ error: 'Provide workspacePath or workspaceId' }, 400);
    }

    const feature = await loadFeatureConfig(workspacePath);
    if (!feature) {
      return c.json({ error: `No NexusFlow workspace found at ${workspacePath}` }, 404);
    }

    const job = await addSchedule({ workspacePath, task: body.task, intervalMinutes });
    return c.json({ job }, 201);
  });

  // Enable/disable a scheduled job
  app.post('/api/schedules/:id/enabled', async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const parsed = scheduleEnabledInput.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'Invalid payload: enabled must be a boolean' }, 400);
    }
    const job = await setScheduleEnabled(c.req.param('id'), Boolean(parsed.data.enabled));
    if (!job) return c.json({ error: 'Schedule not found' }, 404);
    return c.json({ job });
  });

  // Run a scheduled job immediately
  app.post('/api/schedules/:id/run', async (c) => {
    const store = await loadSchedules();
    const job = store.jobs.find((j) => j.id === c.req.param('id'));
    if (!job) return c.json({ error: 'Schedule not found' }, 404);
    const result = await runJob(job);
    return c.json({ result });
  });

  // Delete a scheduled job
  app.delete('/api/schedules/:id', async (c) => {
    const removed = await removeSchedule(c.req.param('id'));
    if (!removed) return c.json({ error: 'Schedule not found' }, 404);
    return c.json({ ok: true });
  });
}
