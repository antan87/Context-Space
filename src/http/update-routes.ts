/**
 * @module http/update-routes
 * Newer versions of the app and of the assistants on this computer.
 */

import type { Hono } from 'hono';
import { execa } from 'execa';

import { ENGINE_ID, LEGACY_ENGINE_ID } from '../utils/constants.js';
import { checkForUpdates, getToolsStatus } from '../core/app/update-check.js';
import { getCurrentVersion } from '../utils/version.js';
import { installDesktop } from '../core/app/desktop-install.js';
import { errorResponse } from './request.js';

/** Mounted behind the server's guards. */
export function registerUpdateRoutes(app: Hono): void {
  // Check for NexusFlow updates
  app.get('/api/update-status', async (c) => {
    try {
      const status = await checkForUpdates(false);
      if (!status) {
        const currentVersion = getCurrentVersion();
        return c.json({ currentVersion, latestVersion: currentVersion, updateAvailable: false });
      }
      return c.json(status);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Check tools updates status
  app.get('/api/updates/tools', async (c) => {
    try {
      const force = c.req.query('force') === 'true';
      const status = await getToolsStatus(force);
      return c.json(status);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Install updates for a specific tool
  app.post('/api/updates/install', async (c) => {
    try {
      const { toolId } = await c.req.json() as { toolId: string };
      // ContextSpace itself is installed from its release; its npm package stopped at 2.39 and is deprecated.
      if (toolId === ENGINE_ID || toolId === LEGACY_ENGINE_ID) {
        const installed = await installDesktop();
        return c.json({ success: true, output: `Installed ${installed.assetName}${installed.installedPath ? ` at ${installed.installedPath}` : ''}` });
      }
      const tools = [
        { id: 'antigravity', cmd: 'agy', args: ['update'] },
        { id: 'claude', cmd: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code'] },
      ];

      const target = tools.find(t => t.id === toolId);
      if (!target) {
        return c.json({ error: 'Tool not found' }, 404);
      }

      const result = await execa(target.cmd, target.args, {
        reject: false,
        shell: process.platform === 'win32',
      });
      if (result.exitCode === 0) {
        return c.json({ success: true, output: result.stdout });
      } else {
        return c.json({ error: `Update failed: ${result.stderr || result.stdout}` }, 500);
      }
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
