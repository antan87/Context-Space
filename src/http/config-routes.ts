/**
 * @module http/config-routes
 * The app's settings, and which assistants and editors this computer has.
 */

import type { Hono } from 'hono';
import * as fs from 'node:fs/promises';
import { z } from 'zod';
import * as path from 'node:path';

import { loadConfig, saveConfig, getConfigDir, getDefaultConfig } from '../core/workspace/config.js';
import { checkConfigPaths, expandHome } from '../core/workspace/config-paths.js';
import { configPatchSchema } from '../core/workspace/config-schema.js';
import { listStorageProviders } from '../core/adapters/registry.js';
import { scanForRepos } from '../core/workspace/scanner.js';
import { detectAIAssistants } from '../harnesses/detect-ai.js';
import { harnessSummaries } from '../harnesses/registry.js';
import { detectEditors } from '../utils/detect-editors.js';
import { errorResponse } from './request.js';

const configPathsInput = z.object({ devDir: z.string().max(4096).optional(), workspacesDir: z.string().max(4096).optional() });

const countRepos = async (devDir: string) => (await scanForRepos(devDir, (await loadConfig({ quiet: true })).scanDepth)).length;

/** Mounted behind the server's guards. */
export function registerConfigRoutes(app: Hono): void {
  // Get current configuration
  app.get('/api/config', async (c) => {
    try {
      const configPath = path.join(getConfigDir(), 'config.json');
      let exists = false;
      try {
        await fs.access(configPath);
        exists = true;
      } catch {}

      const config = await loadConfig();
      const defaults = getDefaultConfig();
      // Setup shows examples and suggestions for the machine the server runs on,
      // not the browser's platform.
      return c.json({
        config,
        exists,
        platform: process.platform,
        suggested: { devDir: defaults.devDir, workspacesDir: defaults.workspacesDir },
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Check setup folders before saving so the GUI can explain a bad path inline.
  app.post('/api/config/validate', async (c) => {
    const parsed = configPathsInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid folder payload' }, 400);
    return c.json(await checkConfigPaths(parsed.data, { countRepos }));
  });

  // Get all registered storage adapters
  app.get('/api/adapters', async (c) => {
    try {
      const adapters = listStorageProviders();
      return c.json({ adapters });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Save configuration
  app.post('/api/config', async (c) => {
    try {
      const body = await c.req.json().catch(() => null);
      // `createWorkspacesDir` is a one-off instruction, never a stored setting.
      const { createWorkspacesDir, ...patch } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
      for (const key of ['devDir', 'workspacesDir'] as const) {
        if (typeof patch[key] === 'string') patch[key] = expandHome(patch[key]);
      }
      const parsed = configPatchSchema.safeParse(body === null ? null : patch);
      if (!parsed.success) {
        return c.json({ error: 'Invalid config payload', issues: parsed.error.flatten() }, 400);
      }
      const current = await loadConfig();
      const next = { ...current, ...parsed.data };
      // Check a folder only when it changes: saving another setting must not fail
      // because a previously saved folder has since gone away.
      const changed = {
        ...(parsed.data.devDir !== undefined && parsed.data.devDir !== current.devDir ? { devDir: next.devDir } : {}),
        ...(parsed.data.workspacesDir !== undefined && parsed.data.workspacesDir !== current.workspacesDir ? { workspacesDir: next.workspacesDir } : {}),
      };
      if (Object.keys(changed).length) {
        const pair = { devDir: next.devDir, workspacesDir: 'workspacesDir' in changed ? next.workspacesDir : undefined };
        let report = await checkConfigPaths(pair);
        if (createWorkspacesDir === true && report.workspacesDir?.status === 'missing' && report.workspacesDir.canCreate) {
          await fs.mkdir(report.workspacesDir.path, { recursive: true });
          report = await checkConfigPaths(pair);
        }
        const failed = (['devDir', 'workspacesDir'] as const).filter((key) => key in changed && report[key] && report[key]!.status !== 'ok');
        if (failed.length) {
          return c.json({ error: 'Check the highlighted folders.', fields: report }, 422);
        }
        if (report.devDir) next.devDir = report.devDir.path;
        if (report.workspacesDir) next.workspacesDir = report.workspacesDir.path;
      }
      await saveConfig(next);
      return c.json({ success: true, config: next });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Detect available AI assistants
  app.get('/api/ai-detect', async (c) => {
    try {
      const assistants = await detectAIAssistants();
      return c.json(assistants.map(({ name, displayName, detected, command }) => ({ name, displayName, detected, command })));
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // What the app knows about each harness, for the screens that name them or their folders.
  app.get('/api/harnesses', (c) => c.json({ harnesses: harnessSummaries() }));

  // Detect available editors
  app.get('/api/editor-detect', async (c) => {
    try {
      const editors = await detectEditors();
      return c.json(editors);
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
