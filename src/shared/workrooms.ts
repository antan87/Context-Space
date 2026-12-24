/**
 * @module shared/workrooms
 * Workrooms: the rooms on this computer, what can be shared in them, and the steps the members follow.
 */

export interface WorkroomNetworkInterface {
  readonly name: string;
  readonly address: string;
  readonly family: 'IPv4' | 'IPv6';
  readonly internal: boolean;
}

export interface PausedWorkroom {
  readonly roomId: string;
  readonly name: string;
  readonly workspaceId: string;
  readonly address: string;
  readonly port: number;
  readonly createdAt: string;
}

export interface QuarantinedWorkroom {
  readonly roomId: string;
  readonly status: 'failed' | 'in-progress';
  readonly name?: string;
  readonly workspaceId?: string;
  readonly recordedAt?: string;
}

export interface LocalShareableResource {
  readonly kind: 'skill' | 'agent' | 'workflow';
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly custom: boolean;
}

export type MilestoneStatus = 'proposed' | 'in_progress' | 'completed' | 'failed' | 'rejected';

export interface MilestoneStepProposal {
  stepId?: string;
  status?: string;
  evidence?: string;
  revision?: number;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface MilestoneEntry {
  stepId?: string;
  status?: string;
  author?: string;
  harness?: string;
  confirmedBy?: string;
  confirmedAt?: string;
  stepProposal?: MilestoneStepProposal | null;
  syncError?: string | null;
  message?: string;
  content?: string;
  evidence?: string;
}

export type WorkroomRole = 'host' | 'publisher' | 'member';

export type WorkroomDocumentName = 'plan' | 'decisions' | 'handoff';

export interface WorkroomParticipant {
  id: string;
  displayName: string;
  role: WorkroomRole;
  joinedAt: string;
  lastSeenAt: string;
  revokedAt?: string;
}

export interface WorkroomDocument {
  name: WorkroomDocumentName;
  revision: number;
  content: string;
  updatedAt: string;
  updatedBy: string;
  history: Array<{ revision: number; content: string; updatedAt: string; updatedBy: string }>;
}

/** One exact version of something shared in a room. */
export interface WorkroomResourceRef {
  kind: 'skill' | 'agent' | 'workflow';
  id: string;
  version: string;
  digest: string;
}

export interface WorkroomResourceManifest {
  schemaVersion: 1;
  kind: 'skill' | 'agent' | 'workflow';
  id: string;
  version: string;
  digest: string;
  ownerMemberId: string;
  maintainerMemberIds: string[];
  createdAt: string;
  dependencies: WorkroomResourceRef[];
  compatibility?: {
    platforms?: Array<'win32' | 'linux' | 'darwin'>;
    nexusflow?: string;
  };
  quarantinedAt?: string;
}

export interface WorkflowStepProgress {
  stepId: string;
  status: 'pending' | 'in_progress' | 'completion_proposed' | 'completed' | 'skipped';
  revision: number;
  evidence?: string;
  proposedBy?: string;
  updatedBy: string;
  updatedAt: string;
}

/** A room as its members see it. */
export interface WorkroomSnapshot {
  schemaVersion: 1;
  roomId: string;
  name: string;
  address: string;
  port: number;
  certificateFingerprint: string;
  revision: number;
  createdAt: string;
  bundle: {
    schemaVersion: 1;
    project: { id: string; name: string };
    feature: { id: string; goal: string; description: string };
    repos: Array<{
      id: string;
      name: string;
      remoteUrl: string;
      defaultBranch: string;
      handoff?: { branch: string; commit: string; ahead: number; behind: number; dirty: boolean; publishedAt: string; publishedBy: string };
    }>;
    pinnedResources: WorkroomResourceRef[];
    createdAt: string;
  };
  documents: Record<WorkroomDocumentName, WorkroomDocument>;
  participants: WorkroomParticipant[];
  pendingJoins: Array<{ id: string; displayName: string; requestedAt: string }>;
  resources: WorkroomResourceManifest[];
  workflowProgress?: {
    workflow: WorkroomResourceRef;
    package: {
      schemaVersion: 1;
      id: string;
      version: string;
      name: string;
      description: string;
      markdown: string;
      steps: Array<{ id: string; title: string; requiresEvidence: boolean }>;
      dependencies: WorkroomResourceRef[];
    };
    revision: number;
    steps: WorkflowStepProgress[];
  };
  activity: Array<{ sequence: number; type: string; actorId: string; createdAt: string; summary: string }>;
}

/** What sharing a workspace would send, for the person to read first. */
export interface WorkroomPreview {
  workspaceId: string;
  bundle: WorkroomSnapshot['bundle'];
  bundleDigest: string;
  bundleWarnings: string[];
  documents: Record<WorkroomDocumentName, string>;
  warnings: Record<WorkroomDocumentName, string[]>;
}
