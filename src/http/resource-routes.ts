/**
 * @module http/resource-routes
 * The skills and agents that a workspace can use, and which ones each workspace has.
 */

import type { Hono } from 'hono';
import { z } from 'zod';
import * as path from 'node:path';

import { loadConfig } from '../core/workspace/config.js';
import { listWorkspaces } from '../core/workspace/workspace.js';
import { isHarnessId } from '../harnesses/registry.js';
import {
  getSkillCategories,
  saveSkillCategory,
  deleteSkillCategory,
  getAllSkills,
  saveSkill,
  deleteSkill,
  getWorkspaceSkillsConfig,
  saveWorkspaceSkillsConfig,
  importHarnessSkill,
  listInstalledSkillIds,
  SkillImportError,
} from '../resources/skills-catalog.js';
import { listQuarantinedHarnessSkills, quarantineHarnessSkill, restoreHarnessSkill } from '../resources/harness-skill-quarantine.js';
import { revealFolder } from '../utils/reveal-folder.js';
import { deleteAgent, getAllAgents, importAgentToml, saveAgent } from '../resources/agents-catalog.js';
import { resolveWorkspaceSkills, workspaceOnlySkillIds } from '../resources/selection.js';
import {
  ResourceSelectionError,
  previewResourceSelections,
  validateResourceSelections,
  withResourceAdministrationLock,
} from '../resources/service.js';
import type { SkillCategory, SkillItem, WorkspaceSkillsConfig } from '../types.js';
import { errorResponse, resolveExactWorkspaceById } from './request.js';

async function findResourceAssignments(
  workspacesDir: string,
  resourceId: string,
  kind: 'skill' | 'agent',
): Promise<string[]> {
  const assignments: string[] = [];
  for (const workspace of await listWorkspaces(workspacesDir)) {
    const workspacePath = await resolveExactWorkspaceById(workspacesDir, workspace.id);
    if (!workspacePath) continue;
    const selection = await getWorkspaceSkillsConfig(workspacePath);
    const enabled = kind === 'skill' ? selection.enabledSkills : selection.enabledAgents ?? [];
    if (enabled.includes(resourceId)) assignments.push(workspace.id);
  }
  return assignments;
}

// Include authored workspace packages; generated global copies still resolve to their catalog source.
const resourcePreviewInput = z.object({
  skills: z.array(z.string().max(200)).max(200).default([]),
  agents: z.array(z.string().max(200)).max(200).default([]),
  assistants: z.array(z.string().max(40)).max(20).default([]),
  categories: z.array(z.string().max(200)).max(200).default([]),
  disabledSkills: z.array(z.string().max(200)).max(200).default([]),
});

/** Mounted behind the server's guards. */
export function registerResourceRoutes(app: Hono): void {
  // Get all skill categories (built-in templates + user custom)
  app.get('/api/skills/categories', async (c) => {
    try {
      const categories = await getSkillCategories();
      return c.json({ categories });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Save or update a custom skill category
  app.post('/api/skills/categories', async (c) => {
    try {
      const body = await c.req.json<Partial<SkillCategory> & { name: string }>();
      if (!body.name) {
        return c.json({ error: 'Category name is required.' }, 400);
      }
      const category = await saveSkillCategory(body);
      return c.json({ success: true, category });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Delete a custom skill category
  app.delete('/api/skills/categories/:id', async (c) => {
    try {
      const id = c.req.param('id');
      await deleteSkillCategory(id);
      return c.json({ success: true });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // What a new workspace would receive for the chosen skills, categories and agents.
  app.post('/api/resources/preview', async (c) => {
    const parsed = resourcePreviewInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid resource selection' }, 400);
    try {
      // Names that are not harnesses simply get no files.
      const assistants = parsed.data.assistants.filter(isHarnessId);
      return c.json({ resources: await previewResourceSelections(parsed.data.skills, parsed.data.agents, assistants, parsed.data.categories, parsed.data.disabledSkills) });
    } catch (error) {
      if (error instanceof ResourceSelectionError) return c.json({ error: error.message }, 400);
      return errorResponse(c, error);
    }
  });

  app.get('/api/skills', async (c) => {
    try {
      const config = await loadConfig();
      const wsParam = c.req.query('workspace');
      let wsPath: string | undefined;
      if (wsParam && wsParam !== 'global') {
        wsPath = (await resolveExactWorkspaceById(config.workspacesDir, wsParam)) || undefined;
        if (!wsPath) return c.json({ error: 'Workspace not found.' }, 404);
      }
      const diagnostics: import('../resources/skills-catalog.js').SkillDiagnostic[] = [];
      const skills = await getAllSkills(wsPath, diagnostics);
      return c.json({ skills, diagnostics });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Save or update a custom skill
  app.post('/api/skills', async (c) => {
    try {
      const body = await c.req.json<Partial<SkillItem> & { name: string; content: string; workspaceId?: string; workspace?: string }>();
      if (!body.name || !body.content) {
        return c.json({ error: 'Skill name and content are required.' }, 400);
      }
      const config = await loadConfig();
      const wsParam = body.workspaceId || body.workspace || c.req.query('workspace');
      let wsPath: string | undefined;
      if (wsParam && wsParam !== 'global') {
        wsPath = (await resolveExactWorkspaceById(config.workspacesDir, wsParam)) || undefined;
        if (!wsPath) {
          return c.json({ error: `Workspace "${wsParam}" not found.` }, 404);
        }
      }
      if (body.scope === 'workspace' && !wsPath) {
        return c.json({ error: 'A valid workspace is required when saving a workspace-scoped skill.' }, 400);
      }
      const isWorkspaceScope = body.scope === 'workspace' || (Boolean(wsPath) && body.scope !== 'global');
      const options = isWorkspaceScope && wsPath
        ? { scope: 'workspace' as const, workspacePath: wsPath }
        : { scope: 'global' as const };

      const skill = await saveSkill(body, options);
      return c.json({ success: true, skill });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: message }, 400);
    }
  });

  // Harness-owned skills in quarantine (moved out of their harness folder, restorable)
  app.get('/api/harness-skills/quarantine', async (c) => {
    try {
      return c.json({ entries: await listQuarantinedHarnessSkills() });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Adds a copy of a skill a harness ships to My library, so a workspace can turn it on for every tool.
  app.post('/api/skills/import', async (c) => {
    try {
      const body = await c.req.json<Record<string, unknown>>().catch((): Record<string, unknown> => ({}));
      if (typeof body.harness !== 'string' || !body.harness || typeof body.id !== 'string' || !body.id) {
        return c.json({ error: 'harness and id are required.' }, 400);
      }
      const skill = await importHarnessSkill(body.harness, body.id);
      return c.json({ skill });
    } catch (error) {
      if (error instanceof SkillImportError) {
        return c.json({ error: error.message }, error.code === 'exists' ? 409 : 404);
      }
      return errorResponse(c, error);
    }
  });

  // Opens a skill's folder in the file manager. The folder comes from the catalog, not from the request:
  // the client names the skill and, for a tool's skill, the tool's skills folder it was listed under.
  app.post('/api/skills/reveal', async (c) => {
    try {
      const body = await c.req.json<Record<string, unknown>>().catch((): Record<string, unknown> => ({}));
      const id = typeof body.id === 'string' ? body.id : '';
      const root = typeof body.root === 'string' ? body.root : undefined;
      const skill = (await getAllSkills()).find((s) => s.id === id && (root ? s.source?.root === root : !s.source));
      if (!skill) return c.json({ error: 'Skill not found.' }, 404);
      const folder = skill.source ? path.join(skill.source.root, skill.id) : skill.sourcePath;
      if (!folder) return c.json({ error: 'This skill has no folder on disk.' }, 400);
      await revealFolder(folder);
      return c.json({ success: true, folder });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: message }, 400);
    }
  });

  app.post('/api/harness-skills/:id/quarantine', async (c) => {
    try {
      const id = c.req.param('id');
      return c.json({ success: true, entry: await quarantineHarnessSkill(id) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: message }, 400);
    }
  });

  app.post('/api/harness-skills/:id/restore', async (c) => {
    try {
      const id = c.req.param('id');
      return c.json({ success: true, entry: await restoreHarnessSkill(id) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: message }, 400);
    }
  });

  app.delete('/api/skills/:id', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const wsParam = c.req.query('workspace');
      let wsPath: string | undefined;
      if (wsParam && wsParam !== 'global') {
        wsPath = (await resolveExactWorkspaceById(config.workspacesDir, wsParam)) || undefined;
        if (!wsPath) {
          return c.json({ error: `Workspace "${wsParam}" not found.` }, 404);
        }
      }
      if (wsPath) {
        await deleteSkill(id, { scope: 'workspace', workspacePath: wsPath });
        return c.json({ success: true });
      }
      const assignments = await withResourceAdministrationLock(async () => {
        const currentAssignments = await findResourceAssignments(config.workspacesDir, id, 'skill');
        if (!currentAssignments.length) await deleteSkill(id);
        return currentAssignments;
      });
      if (assignments.length) {
        return c.json({
          error: `Unassign the skill from these workspaces before deleting it: ${assignments.join(', ')}`,
          workspaces: assignments,
        }, 409);
      }
      return c.json({ success: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: message }, 400);
    }
  });

  // Codex-native custom-agent catalog. Other harness agent formats are not
  // translated because their configuration and permission models are different.
  app.get('/api/agents', async (c) => {
    try {
      return c.json({ agents: await getAllAgents() });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post('/api/agents', async (c) => {
    try {
      const agent = await saveAgent(await c.req.json());
      return c.json({ success: true, agent });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: message }, 400);
    }
  });

  app.post('/api/agents/import', async (c) => {
    try {
      const body = await c.req.json<Record<string, unknown>>();
      if (typeof body.toml !== 'string') {
        return c.json({ error: 'A TOML string is required.' }, 400);
      }
      const agent = await importAgentToml(body.toml, typeof body.category === 'string' ? body.category : 'general');
      return c.json({ success: true, agent });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json({ error: message }, 400);
    }
  });

  app.delete('/api/agents/:id', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const assignments = await withResourceAdministrationLock(async () => {
        const currentAssignments = await findResourceAssignments(config.workspacesDir, id, 'agent');
        if (!currentAssignments.length) await deleteAgent(id);
        return currentAssignments;
      });
      if (assignments.length) {
        return c.json({
          error: `Unassign the agent from these workspaces before deleting it: ${assignments.join(', ')}`,
          workspaces: assignments,
        }, 409);
      }
      return c.json({ success: true });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Get workspace skills assignment config
  app.get('/api/skills/workspace/:id', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const wsPath = await resolveExactWorkspaceById(config.workspacesDir, id);
      if (!wsPath) return c.json({ error: 'Workspace not found.' }, 404);
      const skillsConfig = await getWorkspaceSkillsConfig(wsPath);
      const catalog = await getAllSkills(wsPath);
      const resolved = resolveWorkspaceSkills(skillsConfig, catalog, { ids: workspaceOnlySkillIds(skillsConfig, catalog) });
      return c.json({
        config: skillsConfig,
        // What the saved selection turns on, and what the workspace holds right now (a refresh brings them together).
        resolvedSkills: resolved.skills.map((skill) => skill.id),
        installedSkills: await listInstalledSkillIds(wsPath),
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Save workspace skills assignment config
  app.post('/api/skills/workspace/:id/assign', async (c) => {
    try {
      const id = c.req.param('id');
      const body = await c.req.json<Partial<WorkspaceSkillsConfig> & { expectedRevision?: unknown }>();
      if (!Array.isArray(body.enabledSkills) || !Array.isArray(body.enabledAgents)) {
        return c.json({ error: 'enabledSkills and enabledAgents arrays are required.' }, 400);
      }
      const { enabledSkills: pickedSkills, enabledAgents, expectedRevision } = body;
      if (typeof expectedRevision !== 'number' || !Number.isInteger(expectedRevision) || expectedRevision < 0) {
        return c.json({ error: 'A nonnegative integer expectedRevision is required.' }, 400);
      }
      for (const optional of [body.enabledCategories, body.disabledSkills]) {
        if (optional !== undefined && !Array.isArray(optional)) {
          return c.json({ error: 'enabledCategories and disabledSkills must be arrays.' }, 400);
        }
      }
      const config = await loadConfig();
      const wsPath = await resolveExactWorkspaceById(config.workspacesDir, id);
      if (!wsPath) return c.json({ error: 'Workspace not found.' }, 404);
      const saved = await withResourceAdministrationLock(async () => {
        // A harness loads its own skills everywhere, so an old config's pick of one is dropped, not copied.
        const builtIn = new Set((await getAllSkills(wsPath)).filter((skill) => skill.source).map((skill) => skill.id));
        const enabledSkills = pickedSkills.filter((skillId) => !builtIn.has(skillId));
        await validateResourceSelections(enabledSkills, enabledAgents, wsPath);
        return saveWorkspaceSkillsConfig(
          wsPath,
          {
            enabledSkills,
            enabledAgents,
            enabledCategories: body.enabledCategories ?? [],
            disabledSkills: body.disabledSkills ?? [],
          },
          expectedRevision,
        );
      });
      return c.json({ success: true, config: saved });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
