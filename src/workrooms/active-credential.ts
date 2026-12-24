/**
 * @module workrooms/active-credential
 * The saved connection of the Workroom a workspace is in, and a client for it. Kept apart from the manager so a tool
 * server can read it without loading what hosts a Workroom.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { getConfigDir } from '../core/workspace/config.js';
import { PinnedWorkroomClient } from './client.js';
import { WorkroomValidationError } from './contracts.js';

export interface ActiveWorkroomCredentialV1 {
  readonly schemaVersion: 1;
  readonly workspaceId: string;
  readonly roomId: string;
  readonly url: string;
  readonly fingerprint: string;
  readonly agentToken: string;
  readonly memberId?: string;
  readonly ownerPid?: number;
  readonly ownershipId?: string;
}

export function activeCredentialPath(workspaceId: string, homeDir = getConfigDir()): string {
  const safePrefix = workspaceId.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 64) || 'workspace';
  const identity = createHash('sha256').update(workspaceId, 'utf8').digest('hex').slice(0, 16);
  return path.join(homeDir, 'workrooms', 'active', `${safePrefix}-${identity}.json`);
}

export async function loadPinnedWorkroomClientForWorkspace(workspaceId: string): Promise<PinnedWorkroomClient> {
  let credential: ActiveWorkroomCredentialV1;
  try {
    credential = JSON.parse(await fs.readFile(activeCredentialPath(workspaceId), 'utf8')) as ActiveWorkroomCredentialV1;
  } catch {
    throw new WorkroomValidationError('No active Workroom connection is registered for this workspace.');
  }
  if (credential.schemaVersion !== 1 || credential.workspaceId !== workspaceId || !credential.agentToken) {
    throw new WorkroomValidationError('The active Workroom connection record is invalid.');
  }
  return new PinnedWorkroomClient(credential.url, credential.fingerprint, credential.agentToken);
}
