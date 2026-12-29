/**
 * @module http/workspace-middleware
 * Shared Hono 5 + Zod 4 helpers for workspace-scoped routes: parameter validation,
 * workspace resolution, JSON body parsing, and consistent error mapping.
 */

import type { Context, Handler, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { ArchivedWorkspaceError } from '../core/workspace/archive-guard.js';
import { PathAccessError, errorResponse } from './request.js';

export type WorkspaceResolver = (id: string) => Promise<string | null>;

export interface WorkspaceRouteVariables {
  workspaceId: string;
  workspacePath: string;
}

const workspaceIdParam = z.string().trim().min(1);

/** Structured HTTP JSON error mapped directly to an HTTP response by `workspaceRoute`. */
export class HttpJsonError extends Error {
  constructor(
    public readonly status: ContentfulStatusCode,
    message: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HttpJsonError';
  }
}

/** Formats the first Zod 4 validation issue into a concise single-line message. */
export function formatZodIssue(error: z.ZodError, fallback = 'Invalid request.'): string {
  const issue = error.issues[0];
  if (!issue) return fallback;
  return issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message;
}

/** Parses and validates a JSON request body with Zod 4, throwing `HttpJsonError(400)` on failure. */
export async function parseJsonBody<S extends z.ZodType>(
  c: Context,
  schema: S,
  invalidJsonMessage = 'The request must be JSON.',
): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpJsonError(400, invalidJsonMessage);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpJsonError(400, formatZodIssue(parsed.error));
  }
  return parsed.data;
}

/**
 * Hono 5 middleware that validates `:id` and attaches `workspaceId` and `workspacePath`
 * to context variables, returning 400 for invalid ids/paths and 404 when not found.
 */
export function resolveWorkspaceMiddleware(
  resolveWorkspace: WorkspaceResolver,
): MiddlewareHandler<{ Variables: WorkspaceRouteVariables }> {
  return async (c, next) => {
    const parsedId = workspaceIdParam.safeParse(c.req.param('id'));
    if (!parsedId.success) {
      return c.json({ error: formatZodIssue(parsedId.error) }, 400);
    }
    try {
      const workspacePath = await resolveWorkspace(parsedId.data);
      if (!workspacePath) {
        return c.json({ error: 'Workspace not found.' }, 404);
      }
      c.set('workspaceId', parsedId.data);
      c.set('workspacePath', workspacePath);
      return await next();
    } catch (error) {
      if (error instanceof PathAccessError) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
  };
}

export interface WorkspaceRouteOptions {
  /** Domain-specific error mapper; return a Response to handle, or undefined to fall through. */
  onError?: (c: Context, error: unknown) => Response | undefined;
  /** Optional fallback status for unmapped Errors (defaults to `errorResponse` / 500). */
  fallbackStatus?: ContentfulStatusCode;
}

/**
 * Wraps a workspace-scoped Hono 5 route handler with `:id` validation, workspace
 * resolution (404 when missing), Zod 4 / JSON validation (400), and consistent
 * error responses.
 */
export function workspaceRoute(
  resolveWorkspace: WorkspaceResolver,
  action: (root: string, c: Context) => Promise<Response | object>,
  options: WorkspaceRouteOptions = {},
): Handler {
  return async (c) => {
    try {
      const id = workspaceIdParam.parse(c.req.param('id'));
      const root = await resolveWorkspace(id);
      if (!root) return c.json({ error: 'Workspace not found.' }, 404);
      const result = await action(root, c);
      return result instanceof Response ? result : c.json(result);
    } catch (error) {
      if (error instanceof HttpJsonError) {
        return c.json({ error: error.message, ...(error.extra ?? {}) }, error.status);
      }
      if (error instanceof z.ZodError) {
        return c.json({ error: formatZodIssue(error) }, 400);
      }
      if (error instanceof SyntaxError) {
        return c.json({ error: 'Invalid request.' }, 400);
      }
      const mapped = options.onError?.(c, error);
      if (mapped) return mapped;
      if (options.fallbackStatus !== undefined) {
        if (error instanceof PathAccessError) return c.json({ error: error.message }, 400);
        if (error instanceof ArchivedWorkspaceError) return c.json({ error: error.message, code: error.code }, 409);
        return c.json({ error: error instanceof Error ? error.message : String(error) }, options.fallbackStatus);
      }
      return errorResponse(c, error);
    }
  };
}
