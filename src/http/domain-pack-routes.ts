/**
 * @module http/domain-pack-routes
 * The conventions of an organization, the rules of a domain, and which of them a workspace follows.
 */

import type { Hono } from 'hono';

import { loadConfig } from '../core/workspace/config.js';
import { loadFeatureConfig, saveFeatureConfig } from '../core/workspace/workspace.js';
import {
  getAvailableOrganizations,
  getAvailableDomainPacks,
  getOrganization,
  getDomainPack,
  matchDomainPacks,
  resolveActiveDomainRules,
  saveDomainPack,
  deleteDomainPack,
  saveOrganization,
  deleteOrganization,
} from '../core/workspace/domain-packs.js';
import { refreshWorkspace } from '../workspaces/refresh.js';
import type { DomainPack, OrganizationConventions, WorkspaceCategoryRules } from '../types.js';
import { errorResponse, resolveExactWorkspaceById } from './request.js';

/** Mounted behind the server's guards. */
export function registerDomainPackRoutes(app: Hono): void {
  // List available enterprise organizations
  app.get('/api/enterprise/organizations', (c) => {
    return c.json({ organizations: getAvailableOrganizations() });
  });

  // Register custom organization conventions
  app.post('/api/enterprise/organizations', async (c) => {
    try {
      const body = await c.req.json() as OrganizationConventions;
      if (!body.id || !body.name || !Array.isArray(body.rules)) {
        return c.json({ error: 'id, name, and rules array are required for an organization.' }, 400);
      }
      await saveOrganization(body);
      return c.json({ success: true, organization: getOrganization(body.id) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Unregister custom organization
  app.delete('/api/enterprise/organizations/:id', async (c) => {
    const id = c.req.param('id');
    const deleted = await deleteOrganization(id);
    return c.json({ success: deleted });
  });

  // List available domain packs
  app.get('/api/enterprise/domain-packs', (c) => {
    return c.json({ domainPacks: getAvailableDomainPacks() });
  });

  // Get a single domain pack by ID
  app.get('/api/enterprise/domain-packs/:id', (c) => {
    const id = c.req.param('id').toLowerCase().trim();
    const pack = getDomainPack(id);
    if (!pack) {
      return c.json({ error: `Domain pack "${id}" not found.` }, 404);
    }
    return c.json({ domainPack: pack });
  });

  // Register custom domain pack
  app.post('/api/enterprise/domain-packs', async (c) => {
    try {
      const body = await c.req.json() as DomainPack;
      if (!body.id || !body.name) {
        return c.json({ error: 'id and name are required for a domain pack.' }, 400);
      }
      const normalizedId = body.id.toLowerCase().trim();
      const tags = Array.isArray(body.tags) && body.tags.length > 0
        ? body.tags
        : [normalizedId, ...body.name.toLowerCase().split(/\s+/).filter(Boolean)];
      const packToRegister: DomainPack = {
        ...body,
        id: normalizedId,
        tags,
        isTemplate: false,
      };
      await saveDomainPack(packToRegister);
      return c.json({ success: true, domainPack: getDomainPack(normalizedId) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Update or customize a domain pack
  app.put('/api/enterprise/domain-packs/:id', async (c) => {
    try {
      const id = c.req.param('id').toLowerCase().trim();
      const existing = getDomainPack(id);
      if (!existing) {
        return c.json({ error: `Domain pack "${id}" not found.` }, 404);
      }
      const body = await c.req.json() as Partial<DomainPack>;

      const tags = Array.isArray(body.tags)
        ? body.tags
        : (existing.tags ?? [id, ...(body.name || existing.name || id).toLowerCase().split(/\s+/).filter(Boolean)]);

      const updatedPack: DomainPack = {
        id,
        name: body.name ?? existing.name ?? id,
        description: body.description ?? existing.description ?? '',
        categoryType: body.categoryType ?? existing.categoryType ?? 'vertical',
        parent: body.parent !== undefined ? (body.parent ? body.parent.trim() : undefined) : existing.parent,
        organization: body.organization ?? existing.organization,
        tags,
        skills: Array.isArray(body.skills) ? body.skills : existing.skills,
        contextFiles: Array.isArray(body.contextFiles) ? body.contextFiles : existing.contextFiles,
        verifyCommand: body.verifyCommand !== undefined ? (body.verifyCommand ? body.verifyCommand.trim() : undefined) : existing.verifyCommand,
        rules: Array.isArray(body.rules) ? body.rules : existing.rules,
        defaultRepos: Array.isArray(body.defaultRepos) ? body.defaultRepos : existing.defaultRepos,
        microservices: Array.isArray(body.microservices) ? body.microservices : existing.microservices,
        isTemplate: false,
      };

      await saveDomainPack(updatedPack);
      return c.json({ success: true, domainPack: getDomainPack(id) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Unregister custom domain pack
  app.delete('/api/enterprise/domain-packs/:id', async (c) => {
    const id = c.req.param('id').toLowerCase().trim();
    const deleted = await deleteDomainPack(id);
    return c.json({ success: deleted });
  });

  // Auto-match domain packs from specification or description
  app.post('/api/enterprise/match-domains', async (c) => {
    try {
      const body = await c.req.json() as { description?: string; repos?: string[] };
      const text = body.description || '';
      const repos = Array.isArray(body.repos) ? body.repos : [];
      const matched = matchDomainPacks(text, repos);
      return c.json({ matched });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Get domain packs & organization conventions for a workspace
  app.get('/api/workspace/:id/domain-packs', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const wsPath = await resolveExactWorkspaceById(config.workspacesDir, id);
      if (!wsPath) return c.json({ error: 'Workspace not found.' }, 404);
      const feature = await loadFeatureConfig(wsPath);
      if (!feature) return c.json({ error: 'Failed to load workspace feature.' }, 404);

      const resolved = resolveActiveDomainRules(feature.organizationId, feature.domainPacks ?? []);
      return c.json({
        organizationId: feature.organizationId,
        assignedDomainPackIds: feature.domainPacks ?? [],
        ...resolved,
      } satisfies WorkspaceCategoryRules);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Assign or update domain packs & organization for a workspace
  app.post('/api/workspace/:id/domain-packs', async (c) => {
    try {
      const id = c.req.param('id');
      const body = await c.req.json() as { organizationId?: string; domainPacks?: string[] };
      const config = await loadConfig();
      const wsPath = await resolveExactWorkspaceById(config.workspacesDir, id);
      if (!wsPath) return c.json({ error: 'Workspace not found.' }, 404);
      const feature = await loadFeatureConfig(wsPath);
      if (!feature) return c.json({ error: 'Failed to load workspace feature.' }, 404);

      if (body.organizationId !== undefined) {
        feature.organizationId = body.organizationId;
      }
      if (Array.isArray(body.domainPacks)) {
        feature.domainPacks = body.domainPacks;
      }

      await saveFeatureConfig(wsPath, feature);
      // Refresh workspace context so AGENTS.md immediately reflects active domain rules
      await refreshWorkspace(wsPath, { force: true }).catch(() => {});

      const resolved = resolveActiveDomainRules(feature.organizationId, feature.domainPacks ?? []);
      return c.json({
        success: true,
        feature,
        ...resolved,
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Update workspace specification / PO requirements & adaptively match domain packs
  app.post('/api/workspace/:id/update-spec', async (c) => {
    try {
      const id = c.req.param('id');
      const body = await c.req.json() as { description: string; autoMatchDomains?: boolean };
      if (!body.description || typeof body.description !== 'string') {
        return c.json({ error: 'Description is required.' }, 400);
      }
      const config = await loadConfig();
      const wsPath = await resolveExactWorkspaceById(config.workspacesDir, id);
      if (!wsPath) return c.json({ error: 'Workspace not found.' }, 404);
      const feature = await loadFeatureConfig(wsPath);
      if (!feature) return c.json({ error: 'Failed to load workspace feature.' }, 404);

      feature.description = body.description.trim();

      const newlyMatched: string[] = [];
      if (body.autoMatchDomains !== false) {
        const matchedPacks = matchDomainPacks(feature.description);
        const currentPacks = new Set(feature.domainPacks ?? []);
        for (const pack of matchedPacks) {
          if (!currentPacks.has(pack.id)) {
            currentPacks.add(pack.id);
            newlyMatched.push(pack.id);
          }
        }
        feature.domainPacks = Array.from(currentPacks);
      }

      await saveFeatureConfig(wsPath, feature);
      await refreshWorkspace(wsPath, { force: true }).catch(() => {});

      return c.json({
        success: true,
        feature,
        newlyMatched,
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
