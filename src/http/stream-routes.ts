/**
 * @module http/stream-routes
 * The messages that the people and assistants of a workspace share, and which chats wait for an answer.
 */

import type { Hono } from 'hono';
import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';

import { loadConfig } from '../core/workspace/config.js';
import { serverEventBus } from '../core/app/event-bus.js';
import { resolveWorkspaceChatLedger, readWorkspaceChatMessages } from '../utils/constants.js';
import { latestInputRequest, type InputRequest } from '../core/questions/attention.js';
import { type WorkroomSnapshotV1 } from '../workrooms/contracts.js';
import { loadPinnedWorkroomClientForWorkspace } from '../workrooms/active-credential.js';
import { workroomManager } from '../workrooms/manager.js';
import { errorResponse, resolveWorkspacePath } from './request.js';

// Newest "agent needs input" request for each named workspace (the open CLI chats).
// Cheap by design: it only tail-reads the ledgers of the ids it is given, no directory scan.
const ATTENTION_MAX_WORKSPACES = 100;

/** Mounted behind the server's guards. */
export function registerStreamRoutes(app: Hono): void {
  // Get workspace collaboration stream (.nexusflow/chat.jsonl or .contextspace/chat.jsonl)
  app.get('/api/workspace/:id/stream', async (c) => {
    try {
      const id = c.req.param('id');
      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      const { messages, ledgerInfo } = await readWorkspaceChatMessages(workspacePath);

      let isRemoteActive = false;
      let remoteStatus: { roomId?: string; name?: string; url?: string } | null = null;
      let workflowProgress: WorkroomSnapshotV1['workflowProgress'] | null = null;

      try {
        const client = await loadPinnedWorkroomClientForWorkspace(id);
        const snapshot = await client.snapshot();
        isRemoteActive = true;
        workflowProgress = snapshot.workflowProgress ?? null;
        remoteStatus = {
          roomId: snapshot.roomId,
          name: snapshot.name,
        };
      } catch {
        // Fallback to in-process workroomManager
        try {
          if (workroomManager.hasActiveRoom()) {
            const status = await workroomManager.status();
            if ((status.mode === 'host' || status.mode === 'guest') && status.localWorkspaceId === id) {
              isRemoteActive = true;
              workflowProgress = status.snapshot?.workflowProgress ?? null;
              remoteStatus = {
                roomId: status.roomId,
                url: status.url,
                name: status.name,
              };
            }
          }
        } catch {
          // ignore
        }
      }

      // Reconcile messages with live authoritative workflow progress by stepId
      const stepMap = new Map<string, NonNullable<WorkroomSnapshotV1['workflowProgress']>['steps'][number]>();
      if (workflowProgress?.steps) {
        for (const step of workflowProgress.steps) {
          stepMap.set(step.stepId, step);
        }
      }

      const reconciledMessages = messages.map((msg) => {
        if (!msg.stepId || typeof msg.stepId !== 'string') return msg;
        const liveStep = stepMap.get(msg.stepId);
        if (!liveStep) return msg;
        return {
          ...msg,
          stepProposal: liveStep,
        };
      });

      const relLedgerPath = ledgerInfo.isLegacy ? '.nexusflow/chat.jsonl' : '.contextspace/chat.jsonl';
      return c.json({
        workspaceId: id,
        messages: reconciledMessages,
        workflowProgress,
        isRemoteActive,
        remoteStatus,
        isLegacy: ledgerInfo.isLegacy,
        ledgerPath: relLedgerPath,
      });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  // Post a message to workspace collaboration stream
  app.post('/api/workspace/:id/stream', async (c) => {
    try {
      const id = c.req.param('id');
      const body = (await c.req.json()) as {
        message: string;
        harness?: string;
        author?: string;
        status?: string;
        stepId?: string;
        evidence?: string;
      };
      const message = String(body.message ?? '').trim();
      if (!message) {
        return c.json({ error: 'Message cannot be empty.' }, 400);
      }

      const config = await loadConfig();
      const workspacePath = resolveWorkspacePath(config.workspacesDir, id);

      const ledger = await resolveWorkspaceChatLedger(workspacePath);
      await fs.mkdir(ledger.chatDir, { recursive: true });
      const chatFile = ledger.chatPath;

      const isHuman = body.author === 'human' || body.harness === 'developer' || body.harness === 'human';
      const status = body.status ? String(body.status).trim() : (body.stepId ? 'proposed' : undefined);
      const effectiveStatus = (!isHuman && status === 'completed') ? 'proposed' : status;

      const entry = {
        id: createHash('sha256').update(Date.now() + message).digest('hex').slice(0, 12),
        timestamp: new Date().toISOString(),
        harness: body.harness || (isHuman ? 'developer' : 'agent'),
        author: isHuman ? 'human' : 'agent',
        status: effectiveStatus,
        message,
        ...(body.stepId ? { stepId: body.stepId } : {}),
        ...(body.evidence ? { evidence: body.evidence } : {}),
        ...(isHuman && effectiveStatus === 'completed' ? { confirmedBy: 'human', confirmedAt: new Date().toISOString() } : {}),
      };

      await fs.appendFile(chatFile, JSON.stringify(entry) + '\n', 'utf-8');
      serverEventBus.notifyWorkspace(workspacePath, 'screen', id);

      return c.json({ success: true, entry });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get('/api/attention', async (c) => {
    try {
      const config = await loadConfig();
      const ids = [...new Set((c.req.query('workspaces') ?? '').split(',').map((id) => id.trim()).filter(Boolean))]
        .slice(0, ATTENTION_MAX_WORKSPACES);
      const found = await Promise.all(ids.map(async (workspaceId) => {
        try {
          const request = await latestInputRequest(resolveWorkspacePath(config.workspacesDir, workspaceId));
          return request ? { workspaceId, ...request } : null;
        } catch {
          // An id outside the workspaces directory or an unreadable ledger is not an alert.
          return null;
        }
      }));
      return c.json({ requests: found.filter((request): request is InputRequest & { workspaceId: string } => request !== null) });
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
