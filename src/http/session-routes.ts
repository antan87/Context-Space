/**
 * @module http/session-routes
 * The earlier AI sessions of a workspace, and what was said in them.
 */

import type { Hono } from 'hono';

import { loadConfig } from '../core/workspace/config.js';
import { loadFeatureConfig, loadWorkspaceManifest } from '../core/workspace/workspace.js';
import { SUPPORTED_ASSISTANTS } from '../harnesses/terminal-launch.js';
import { resolveInstalledAgent } from '../harnesses/cliAvailability.js';
import { SESSION_SOURCES } from '../harnesses/cli-harnesses.js';
import { harnessDefinition, isHarnessId } from '../harnesses/registry.js';
import { findSessions, getSessionTranscript, passesOwnershipCheck } from '../core/sessions/session-finder.js';
import { isResumableSession } from '../core/sessions/session-reader.js';
import { isClaudeCliUsableForDesktopTransfer } from '../agent/claude-desktop-availability.js';
import { isValidSessionUuid } from '../harnesses/session.js';
import { PathAccessError, errorResponse, resolveExactLaunchWorkspace, resolveWorkspacePath } from './request.js';

const DESKTOP_HANDOFF_SCAN_LIMIT = 20;

/** The desktop app that belongs to the tool of a saved session, when it has one. */
function desktopAppOf(assistant: string) {
  return isHarnessId(assistant) ? harnessDefinition(assistant).desktopApp : undefined;
}

/**
 * Claude's documented `/desktop` transfer is narrower than its URI handler:
 * it requires macOS or x64 Windows, a subscription login, and a usable CLI.
 */
export function canOfferClaudeDesktopTransfer(
  platform: NodeJS.Platform = process.platform,
  architecture: NodeJS.Architecture = process.arch,
  env: NodeJS.ProcessEnv = process.env,
  isCliConfigured: () => boolean = () => {
    try {
      if (isClaudeCliUsableForDesktopTransfer()) return true;
    } catch {}
    return resolveInstalledAgent('claude', { platform, env }).launch !== null;
  },
): boolean {
  const supportedPlatform = platform === 'darwin' || (platform === 'win32' && architecture === 'x64');
  const usesUnsupportedAuth = Boolean(
    env.ANTHROPIC_API_KEY
    || env.ANTHROPIC_AUTH_TOKEN
    || env.CLAUDE_CODE_USE_BEDROCK === '1'
    || env.CLAUDE_CODE_USE_VERTEX === '1'
    || env.CLAUDE_CODE_USE_FOUNDRY === '1',
  );
  if (!supportedPlatform || usesUnsupportedAuth) return false;
  try {
    return isCliConfigured();
  } catch {
    return false;
  }
}

/** Mounted behind the server's guards. */
export function registerSessionRoutes(app: Hono): void {
  // The GUI asks the backend which history readers exist, then loads each one independently.
  app.get('/api/session-sources', c => c.json({ sources: SESSION_SOURCES }));

  // List past AI sessions for a workspace
  app.get('/api/workspace/:id/sessions', async (c) => {
    try {
      const id = c.req.param('id');
      const limitParam = c.req.query('limit');
      const desktopHandoffOnly = c.req.query('desktopHandoffOnly') === 'true';
      const sourceParam = c.req.query('source');
      const source = SESSION_SOURCES.find((candidate) => candidate === sourceParam);
      if (sourceParam && !source) {
        return c.json({ error: 'Choose a valid session source.' }, 400);
      }
      if (source && desktopHandoffOnly) {
        return c.json({ error: 'Session source cannot be combined with desktop handoff.' }, 400);
      }
      let limit: number | undefined;
      if (limitParam !== undefined) {
        limit = Number(limitParam);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
          return c.json({ error: 'Session limit must be an integer from 1 to 20.' }, 400);
        }
      }
      // ?newest=N: the N most recently active conversations that can be continued, found without parsing older history.
      const newestParam = c.req.query('newest');
      let newest: number | undefined;
      if (newestParam !== undefined) {
        newest = Number(newestParam);
        if (!Number.isSafeInteger(newest) || newest < 1 || newest > 5 || desktopHandoffOnly) {
          return c.json({ error: 'Newest must be an integer from 1 to 5, without desktop handoff.' }, 400);
        }
      }
      const config = await loadConfig();
      const requestedWorkspacePath = resolveWorkspacePath(config.workspacesDir, id);
      let workspacePath = requestedWorkspacePath;
      let feature;
      if (desktopHandoffOnly) {
        try {
          const exactWorkspacePath = await resolveExactLaunchWorkspace(config.workspacesDir, requestedWorkspacePath);
          if (!exactWorkspacePath) {
            return c.json({ error: 'Workspace configuration not found.' }, 404);
          }
          workspacePath = exactWorkspacePath;
        } catch (error) {
          if (error instanceof PathAccessError) throw error;
          return c.json({ error: 'Workspace configuration not found.' }, 404);
        }
        feature = await loadWorkspaceManifest(workspacePath);
      } else {
        feature = await loadFeatureConfig(workspacePath);
      }
      if (!feature) {
        return c.json({ error: 'Workspace configuration not found.' }, 404);
      }

      const discoveredSessions = newest
        ? await findSessions(workspacePath, feature.repos, source, { newest })
        : await findSessions(workspacePath, feature.repos, source);
      if (newest) {
        const resumable = discoveredSessions.filter(isResumableSession);
        const perTool = [...new Set(resumable.map((session) => session.assistant))].flatMap((assistant) => resumable.filter((session) => session.assistant === assistant).slice(0, newest));
        return c.json({ sessions: perTool });
      }
      if (!desktopHandoffOnly) {
        return c.json({ sessions: limit === undefined ? discoveredSessions : discoveredSessions.slice(0, limit) });
      }

      const requestedCount = limit ?? 3;
      const candidates = discoveredSessions
        .filter((session) => session.threadKind !== 'subagent' && desktopAppOf(session.assistant))
        .slice(0, DESKTOP_HANDOFF_SCAN_LIMIT);
      const sessions = [];
      // Moving a session to the app by hand works only under Claude's own conditions for it.
      const transferAvailable = candidates.some((session) => !desktopAppOf(session.assistant)?.opensSessions)
        && canOfferClaudeDesktopTransfer();
      for (const session of candidates) {
        const app = desktopAppOf(session.assistant);
        const desktopHandoff = app && (app.opensSessions || transferAvailable)
          ? { targetId: app.targetId, method: app.opensSessions ? 'direct' as const : 'guided' as const } : null;
        if (desktopHandoff && await passesOwnershipCheck(session.assistant, workspacePath, feature.repos, session.id)) {
          sessions.push({ ...session, desktopHandoff });
        }
        if (sessions.length === requestedCount) break;
      }
      return c.json({ sessions });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Fetch transcript for a specific AI session
  app.get('/api/session/:assistant/:sessionId/transcript', async (c) => {
    const assistant = c.req.param('assistant');
    const sessionId = c.req.param('sessionId');
    try {
      if (!SUPPORTED_ASSISTANTS.has(assistant.trim().toLowerCase())) {
        return c.json({ error: `Unsupported assistant: "${assistant}".` }, 400);
      }
      if (!isValidSessionUuid(sessionId)) {
        return c.json({ error: 'Invalid session UUID format.' }, 400);
      }

      const messages = await getSessionTranscript(assistant, sessionId);
      return c.json({ messages });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
