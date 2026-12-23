/**
 * @module mcp/room-tools
 * Participant-scoped MCP tools for multi-agent conversation rooms.
 * Enabled only when ContextSpace injects CTXSPACE_ROOM_URL and CTXSPACE_ROOM_TOKEN
 * into an ACP session's MCP subprocess environment.
 */

import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { MCP_ROOM_TOKEN_ENV, MCP_ROOM_TOKEN_FILE_ENV, MCP_ROOM_URL_ENV } from '../utils/constants.js';
import type { NexusFlowTool, ToolResult } from './tools.js';

const REQUEST_TIMEOUT_MS = 10_000;
const ROOM_TOKEN_FILE_PATTERN = /^[0-9a-f]{64}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const emptySchema = z.object({}).strict();
const messageAgentSchema = z.object({
  to: z.string().trim().min(1).max(120).describe('Recipient agent alias (e.g. "Codex"), participant ID, or "all".'),
  message: z.string().trim().min(1).max(100_000).describe('Message to deliver to the target agent(s).'),
  messageId: z.string().regex(/^[\w-]{1,128}$/).describe('Unique idempotency key for this message (retrying with the same ID returns the cached result).'),
}).strict();

function parseLoopbackBrokerUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname)) return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

function readRoomToken(): string | null {
  const tokenFile = process.env[MCP_ROOM_TOKEN_FILE_ENV]?.trim();
  if (tokenFile) {
    try {
      const token = readFileSync(tokenFile, 'utf8').trim();
      if (ROOM_TOKEN_FILE_PATTERN.test(token)) return token;
      return null;
    } catch {
      return null;
    }
  }
  const direct = process.env[MCP_ROOM_TOKEN_ENV]?.trim();
  return direct || null;
}

function roomConfig(): { url: string; token: string } | null {
  const url = parseLoopbackBrokerUrl(process.env[MCP_ROOM_URL_ENV]);
  const token = readRoomToken();
  if (!url || !token) return null;
  return { url, token };
}

function friendlyError(error: unknown): string {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    return issue ? `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}` : 'Invalid input.';
  }
  return error instanceof Error ? error.message : String(error);
}

async function roomBrokerFetch(
  path: string,
  init: { method: 'GET' | 'POST'; body?: string },
): Promise<{ ok: true; parsed: unknown } | { ok: false; error: string }> {
  const config = roomConfig();
  if (!config) {
    return { ok: false, error: 'Room tools are unavailable outside a live multi-agent chat session.' };
  }
  try {
    // codeql[js/file-access-to-http] — CTXSPACE_ROOM_TOKEN_FILE is restricted to a 64-char hex
    // ephemeral participant token (ROOM_TOKEN_FILE_PATTERN), and parseLoopbackBrokerUrl restricts
    // the destination strictly to a local loopback HTTP URL (127.0.0.1 / localhost / [::1]).
    // Locked in by non-loopback URL and non-token file rejection tests in conversation-room-mcp.test.ts.
    const response = await fetch(`${config.url}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${config.token}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: init.body } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text };
    }
    if (!response.ok) {
      const errorMessage = parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Room broker request failed (${response.status}).`;
      return { ok: false, error: errorMessage };
    }
    return { ok: true, parsed };
  } catch (error) {
    return { ok: false, error: friendlyError(error) };
  }
}

export function isRoomBoundSession(): boolean {
  return Boolean(
    process.env[MCP_ROOM_URL_ENV]?.trim()
    || process.env[MCP_ROOM_TOKEN_FILE_ENV]?.trim()
    || process.env[MCP_ROOM_TOKEN_ENV]?.trim(),
  );
}

export function hasRoomBrokerConfig(): boolean {
  return roomConfig() !== null;
}

/** Whether the person lets this agent change the workspace right now. No answer counts as no. */
export async function queryCallerMayChange(): Promise<boolean> {
  const result = await roomBrokerFetch('/agents', { method: 'GET' });
  if (!result.ok || !result.parsed || typeof result.parsed !== 'object') return false;
  return (result.parsed as { callerMayChange?: unknown }).callerMayChange === true;
}

async function callRoomBroker(
  path: string,
  init: { method: 'GET' | 'POST'; body?: string },
): Promise<ToolResult> {
  const result = await roomBrokerFetch(path, init);
  if (!result.ok) {
    return { isError: true, content: [{ type: 'text', text: result.error }] };
  }
  return { content: [{ type: 'text', text: JSON.stringify(result.parsed, null, 2) }] };
}

export const roomTools: NexusFlowTool[] = [
  {
    name: 'list_room_agents',
    description: 'List active and departed agents in this multi-agent conversation room, including caller identity, who may edit files (access), model/effort, memory, coarse account limits, and active hop budget.',
    enabled: () => roomConfig() !== null,
    annotations: {
      title: 'List room agents',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      ...z.toJSONSchema(emptySchema, { io: 'input' }),
      additionalProperties: false,
    },
    handler: async (args) => {
      try {
        emptySchema.parse(args ?? {});
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: friendlyError(error) }] };
      }
      return callRoomBroker('/agents', { method: 'GET' });
    },
  },
  {
    name: 'message_agent',
    description: 'Send a direct message to another agent in this conversation room (or "all"). Sender identity is derived from your session token. Returns immediately once queued, awaiting approval, paused at the hop cap, or blocked. A limitNote in the result means a recipient is close to its account limit or has reached it: consider waiting for the reset or asking another agent. To split work, name the part the other agent takes and the part you keep. An agent that is working gets the message when its answer ends.',
    enabled: () => roomConfig() !== null,
    annotations: {
      title: 'Message another agent in the room',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      ...z.toJSONSchema(messageAgentSchema, { io: 'input' }),
      additionalProperties: false,
    },
    handler: async (args) => {
      let validated: z.output<typeof messageAgentSchema>;
      try {
        validated = messageAgentSchema.parse(args ?? {});
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: friendlyError(error) }] };
      }
      return callRoomBroker('/message', {
        method: 'POST',
        body: JSON.stringify(validated),
      });
    },
  },
];
