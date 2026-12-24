/**
 * @module http/launch-routes
 * Opening a workspace somewhere else: in a desktop app, an editor or a terminal of this computer.
 */

import type { Hono } from 'hono';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { RepositoryFileAccessError, resolveRepositoryFileForLaunch } from '../services/repository-file.js';
import { loadConfig } from '../core/workspace/config.js';
import { getSessionCwd } from '../utils/feature.js';
import { loadFeatureConfig, loadWorkspaceManifest } from '../core/workspace/workspace.js';
import {
  buildWorkspaceLaunchPrompt,
  detectWorkspaceLaunchTargets,
  launchTargetIdForEditorCommand,
  launchWorkspaceTarget,
} from '../harnesses/workspace-launch.js';
import {
  buildHarnessCliCommand,
  buildHarnessContinueCommand,
  launchWorkspaceTerminal,
  SUPPORTED_ASSISTANTS,
} from '../harnesses/terminal-launch.js';
import { DEFAULT_HARNESS, HARNESSES, HARNESS_IDS, harnessDefinition } from '../harnesses/registry.js';
import { openInEditor } from '../harnesses/open-editor.js';
import { findSessions, passesOwnershipCheck } from '../core/sessions/session-finder.js';
import { isValidSessionId, isValidSessionUuid } from '../harnesses/session.js';
import { upgradeWorkspaceToRunningVersion } from '../workspaces/refresh.js';
import { checkGenerationLock } from '../core/workspace/generation-lock.js';
import { PathAccessError, assertWithin, errorResponse, hasTrustedLocalOrigin, resolveExactLaunchWorkspace, resolveSourceRepository, resolveWorkspacePath } from './request.js';

// Allowed editor binaries/scripts to prevent command injection
const ALLOWED_EDITORS = new Set(['code', 'code-insiders', 'cursor', 'antigravity', 'agy', 'idea', 'charm', 'webstorm', 'subl', 'nano', 'vim', 'nvim', 'emacs', 'windsurf', 'zed']);

/** Mounted behind the server's guards. */
export function registerLaunchRoutes(app: Hono): void {
  // List the closed, server-owned launch catalog.
  app.get('/api/workspace-launch-targets', async (c) => {
    try {
      return c.json(await detectWorkspaceLaunchTargets());
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Open a real NexusFlow workspace in a selected desktop app or editor.
  app.post('/api/workspace/:id/launch', async (c) => {
    const origin = c.req.header('origin');
    if (origin && !hasTrustedLocalOrigin(origin)) {
      return c.json({ error: 'Forbidden cross-origin request.' }, 403);
    }

    try {
      const id = c.req.param('id');
      const { targetId, action = 'new', sessionId } = await c.req.json().catch(() => ({})) as {
        targetId?: unknown;
        action?: unknown;
        sessionId?: unknown;
      };
      if (typeof targetId !== 'string' || !targetId) {
        return c.json({ error: 'A workspace launch target is required.' }, 400);
      }
      if (action !== 'new' && action !== 'resume') {
        return c.json({ error: 'Unknown workspace launch action.' }, 400);
      }
      if (action === 'new' && sessionId !== undefined) {
        return c.json({ error: 'A new workspace launch cannot include a session id.' }, 400);
      }

      const config = await loadConfig();
      const requestedWorkspacePath = resolveWorkspacePath(config.workspacesDir, id);
      let workspacePath: string | null;
      try {
        workspacePath = await resolveExactLaunchWorkspace(config.workspacesDir, requestedWorkspacePath);
      } catch (error) {
        if (error instanceof PathAccessError) throw error;
        return c.json({ error: 'Workspace configuration not found.' }, 404);
      }
      if (!workspacePath) {
        return c.json({ error: 'Workspace configuration not found.' }, 404);
      }
      const feature = await loadWorkspaceManifest(workspacePath);
      if (!feature) {
        return c.json({ error: 'Workspace configuration not found.' }, 404);
      }

      const targets = await detectWorkspaceLaunchTargets();
      const target = targets.find((candidate) => candidate.id === targetId);
      if (!target) return c.json({ error: 'Unknown workspace launch target.' }, 400);
      if (!target.available) {
        return c.json({ error: target.unavailableReason ?? `${target.name} is unavailable.` }, 409);
      }

      if (action === 'resume') {
        const owner = HARNESS_IDS.find((id) => harnessDefinition(id).desktopApp?.targetId === targetId);
        if (!owner || !harnessDefinition(owner).desktopApp?.opensSessions) {
          return c.json({ error: 'This app cannot open an existing coding session.' }, 400);
        }
        if (typeof sessionId !== 'string' || !isValidSessionUuid(sessionId)) {
          return c.json({ error: `A valid ${HARNESSES[owner].name} session id is required.` }, 400);
        }
        const ownsSession = await passesOwnershipCheck(owner, workspacePath, feature.repos, sessionId);
        if (!ownsSession) {
          return c.json({ error: `${HARNESSES[owner].name} session not found in this workspace.` }, 404);
        }
        await launchWorkspaceTarget(targetId, workspacePath, { kind: 'resume-session', sessionId });
        return c.json({ success: true, targetId, action, sessionId });
      }

      await launchWorkspaceTarget(targetId, workspacePath, {
        kind: 'new-workspace',
        prompt: buildWorkspaceLaunchPrompt(feature),
      });
      return c.json({ success: true, targetId, action });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Launch an external interactive terminal for a workspace or AI session.
  app.post('/api/workspace/:id/terminal', async (c) => {
    const origin = c.req.header('origin');
    if (origin && !hasTrustedLocalOrigin(origin)) {
      return c.json({ error: 'Forbidden cross-origin request.' }, 403);
    }

    try {
      const id = c.req.param('id');
      const { command, assistant, sessionId, title, cwd } = await c.req.json().catch(() => ({})) as {
        command?: unknown;
        assistant?: unknown;
        sessionId?: unknown;
        title?: unknown;
        cwd?: unknown;
      };

      if (assistant !== undefined) {
        if (typeof assistant !== 'string' || !SUPPORTED_ASSISTANTS.has(assistant.trim().toLowerCase())) {
          return c.json({ error: 'Invalid or unsupported assistant parameter.' }, 400);
        }
      }

      if (sessionId !== undefined) {
        if (typeof sessionId !== 'string' || !isValidSessionId(sessionId)) {
          return c.json({ error: 'Invalid session ID format.' }, 400);
        }
      }

      if (command !== undefined && (typeof command !== 'string' || !command.trim())) {
        return c.json({ error: 'Command must be a non-empty string.' }, 400);
      }

      if (title !== undefined && typeof title !== 'string') {
        return c.json({ error: 'Title must be a string.' }, 400);
      }

      if (cwd !== undefined && typeof cwd !== 'string') {
        return c.json({ error: 'Cwd must be a string.' }, 400);
      }

      const config = await loadConfig();
      const requestedWorkspacePath = resolveWorkspacePath(config.workspacesDir, id);
      let workspacePath: string | null;
      try {
        workspacePath = await resolveExactLaunchWorkspace(config.workspacesDir, requestedWorkspacePath);
      } catch (error) {
        if (error instanceof PathAccessError) throw error;
        return c.json({ error: 'Workspace configuration not found.' }, 404);
      }
      if (!workspacePath) {
        return c.json({ error: 'Workspace configuration not found.' }, 404);
      }

      await upgradeWorkspaceToRunningVersion(workspacePath);
      await checkGenerationLock(workspacePath, { markDocuments: true });

      let launchPath = workspacePath;
      if (typeof cwd === 'string' && cwd.trim()) {
        try {
          const canonicalWorkspace = await fs.realpath(workspacePath);
          const canonicalCwd = await fs.realpath(path.resolve(workspacePath, cwd.trim()));
          launchPath = assertWithin(canonicalWorkspace, canonicalCwd);
        } catch (error) {
          if (error instanceof PathAccessError) {
            return c.json({ error: 'Launch directory must be within workspace.' }, 400);
          }
          return c.json({ error: 'Launch directory not found or invalid.' }, 400);
        }
      }

      const res = await launchWorkspaceTerminal(launchPath, {
        command: typeof command === 'string' ? command : undefined,
        assistant: typeof assistant === 'string' ? assistant : undefined,
        sessionId: typeof sessionId === 'string' ? sessionId : undefined,
        title: typeof title === 'string' ? title : undefined,
      });

      return c.json({ success: true, command: res.command });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Legacy editor route retained for older GUI clients using recognized
  // graphical editors. Interactive terminal editors are intentionally rejected:
  // a detached HTTP request cannot safely provide their required TTY.
  app.post('/api/open-editor', async (c) => {
    const origin = c.req.header('origin');
    if (origin && !hasTrustedLocalOrigin(origin)) {
      return c.json({ error: 'Forbidden cross-origin request.' }, 403);
    }

    try {
      const body = await c.req.json().catch(() => ({})) as {
        workspacePath?: unknown;
        command?: unknown;
        filePath?: unknown;
      };
      const { workspacePath, command, filePath } = body;
      if (typeof workspacePath !== 'string' || !workspacePath.trim()) {
        return c.json({ error: 'Workspace path does not exist' }, 400);
      }
      if (typeof command !== 'string' || !command.trim()) {
        return c.json({ error: 'Forbidden editor command' }, 400);
      }

      const targetId = launchTargetIdForEditorCommand(command);
      if (!ALLOWED_EDITORS.has(command) || !targetId) {
        return c.json({ error: 'Forbidden editor command' }, 400);
      }

      const config = await loadConfig();
      let safeWorkspacePath: string;
      let isDevDir = false;
      try {
        safeWorkspacePath = assertWithin(config.workspacesDir, workspacePath);
      } catch {
        safeWorkspacePath = assertWithin(config.devDir, workspacePath);
        isDevDir = true;
      }

      // Validate this is an existing NexusFlow workspace or source repository, not an arbitrary path.
      try {
        const stats = await fs.stat(safeWorkspacePath);
        if (!stats.isDirectory()) {
          return c.json({ error: 'Workspace path is not a directory' }, 400);
        }
      } catch {
        return c.json({ error: 'Workspace path does not exist' }, 400);
      }

      let exactWorkspacePath: string | null = null;
      if (!isDevDir) {
        exactWorkspacePath = await resolveExactLaunchWorkspace(
          config.workspacesDir,
          safeWorkspacePath,
        );
        if (!exactWorkspacePath) {
          let current = path.dirname(safeWorkspacePath);
          while (current.length >= config.workspacesDir.length) {
            exactWorkspacePath = await resolveExactLaunchWorkspace(config.workspacesDir, current);
            if (exactWorkspacePath) break;
            const parent = path.dirname(current);
            if (parent === current) break;
            current = parent;
          }
        }
      } else {
        // Under devDir the target must be a source repository reached without
        // following a link out of devDir; continue with its resolved path.
        exactWorkspacePath = await resolveSourceRepository(config.devDir, safeWorkspacePath);
        if (exactWorkspacePath) safeWorkspacePath = exactWorkspacePath;
      }
      if (!exactWorkspacePath) {
        return c.json({ error: isDevDir ? 'Source repository not found.' : 'Workspace configuration not found.' }, 404);
      }

      let resolvedFilePath: string | undefined;
      if (typeof filePath === 'string' && filePath.trim()) {
        try {
          resolvedFilePath = await resolveRepositoryFileForLaunch(safeWorkspacePath, filePath.trim());
        } catch (error) {
          if (error instanceof RepositoryFileAccessError) {
            return c.json({ error: 'File does not exist or is not a regular file inside the workspace.' }, 400);
          }
          throw error;
        }
      }

      await launchWorkspaceTarget(
        targetId,
        resolvedFilePath ? safeWorkspacePath : exactWorkspacePath,
        { kind: 'new-workspace' },
        process.platform,
        resolvedFilePath,
      );

      return c.json({ success: true });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Resume session in workspace (copies CLI resume command and opens editor)
  app.post('/api/workspace/:id/resume', async (c) => {
    const origin = c.req.header('origin');
    if (origin && !hasTrustedLocalOrigin(origin)) {
      return c.json({ error: 'Forbidden cross-origin request.' }, 403);
    }

    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      // Load feature config to get repo paths
      const feature = await loadFeatureConfig(workspacePath);
      if (!feature) {
        return c.json({ error: 'Workspace configuration not found.' }, 404);
      }

      const body = await c.req.json().catch(() => ({})) as {
        sessionId?: unknown;
        assistant?: unknown;
        command?: unknown;
      };
      const targetSessionId = typeof body.sessionId === 'string' && isValidSessionUuid(body.sessionId) ? body.sessionId : undefined;
      if (body.sessionId !== undefined && targetSessionId === undefined) {
        return c.json({ error: 'Invalid session UUID format.' }, 400);
      }
      if (body.command !== undefined && (typeof body.command !== 'string' || !ALLOWED_EDITORS.has(body.command))) {
        return c.json({ error: 'Forbidden editor command' }, 400);
      }
      const targetAssistant = typeof body.assistant === 'string' ? body.assistant : undefined;

      // Find the session to resume
      let resumeCommand = '';
      let selectedAssistant = targetAssistant || feature.assistants[0] || DEFAULT_HARNESS;
      let selectedSessionId = targetSessionId;

      if (!selectedSessionId) {
        // Find the most recent session matching this workspace
        const sessions = await findSessions(workspacePath, feature.repos);
        if (sessions.length > 0) {
          selectedSessionId = sessions[0].id;
          selectedAssistant = sessions[0].assistant;
        }
      }

      if (selectedSessionId) {
        if (SUPPORTED_ASSISTANTS.has(selectedAssistant)) resumeCommand = buildHarnessCliCommand(selectedAssistant, selectedSessionId);
      } else {
        resumeCommand = buildHarnessContinueCommand(SUPPORTED_ASSISTANTS.has(selectedAssistant) ? selectedAssistant : DEFAULT_HARNESS);
      }

      // Open in editor if command is provided
      if (body.command) {
        if (!ALLOWED_EDITORS.has(body.command)) {
          return c.json({ error: 'Forbidden editor command' }, 400);
        }
        try {
          await openInEditor(body.command, workspacePath);
        } catch (err) {
          console.error(`Failed to launch editor ${body.command} for path ${workspacePath}:`, err);
        }
      }

      // Where the resume command should be run: the workspace dir, or the repo
      // root for single-repo in-place features.
      return c.json({ success: true, resumeCommand, workspacePath, sessionCwd: getSessionCwd(feature) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
