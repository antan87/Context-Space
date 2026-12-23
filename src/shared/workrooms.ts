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
