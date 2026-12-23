/**
 * What the server and the screens exchange. Both read the same description, so a change to it that a screen cannot
 * handle fails the build. The types further down are only used here.
 */

import type { LiveEvent as ServerLiveEvent } from '../../src/shared/screen.js';
import type { RepoAccess } from '../../src/shared/delivery.js';
import type { WorkspaceSkillsConfig, WorkspaceVerificationReport } from '../../src/types.js';

export type {
  EvidenceState, FastForwardResult, RepoFinishReport as FinishRepoReport, FinishReport, FreshnessStatus,
  IsolationPlan, PlanFinishItem, ProgressionDecision, RepoAccess, RepoEvidence, RepoFreshness,
} from '../../src/shared/delivery.js';
export type { MilestoneFact, MilestoneState, ProgressFacts, RepoChangeFact } from '../../src/shared/progress.js';
export type { AnnotationTag, InputRequest as OpenQuestion, PullRequestTab, ScreenEvent } from '../../src/shared/screen.js';
export type {
  AdapterConfigField, AgentMcpOutcome, AgentMcpResult, AgentMcpState, AgentMcpStatus, HarnessSummary as HarnessInfo,
  McpAgentId, ProcfileSuggestion, SkillDiagnostic as SkillDiagnosticItem, StorageAdapterMeta,
  ToolUpdateStatus as ToolStatus, WorkspaceBackupStatus,
} from '../../src/shared/setup.js';
export type {
  AIAssistant, AISession, BranchFleetMember, CategoryRepoBinding, CategoryTagPack, CategoryType, CodexAgentItem,
  NexusFlowConfig as ContextSpaceConfig, CostConfidence, DetectedAI, DetectedEditor, DomainPack, Feature,
  FinishRecord, LifecycleStep, LifecycleStepStatus, NormalizedRemainingQuota, NormalizedUsage, OrchestrationDetection,
  OrganizationConventions, Project, ProjectRepo, QuotaWindow, RepoInfo, RunningOrchestrator, RunningService,
  ServiceConfig, ServiceFailure, SessionAssistant, SkillCategory, SkillItem, SkillParameter, SkillSupportingFile,
  SyncStatus, ChatMessage as TranscriptMessage, VerificationOverrideRecord, WorkspaceCategoryRules,
  WorkspaceLaunchIcon, WorkspaceLaunchTarget, WorkspaceLaunchTargetKind, WorkspaceLifecycle, WorkspaceMode,
  WorkspaceSkillsConfig, WorkspaceStatus, WorkspaceVerificationReport,
} from '../../src/types.js';

/** What the live feed tells the screens. The server sends a change to the Board among its screen events; the feed takes it out. */
export type LiveEvent = ServerLiveEvent | { type: 'board'; timestamp: string; revision: number };

/** What the server says about one workspace's skills: the saved choice, what it turns on, and what the tools can read now. */
export interface WorkspaceSkillsState {
  config: WorkspaceSkillsConfig;
  /** Ids the saved selection turns on (categories + single picks - exceptions). Built-in tool skills are never in it. */
  resolvedSkills: string[];
  /** Ids that have a SKILL.md in the workspace's .agents/skills or .claude/skills right now. */
  installedSkills: string[];
}

// ─── Workrooms ────────────────────────────────────────────────────────────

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

export interface WorkroomResourceManifest {
  schemaVersion: 1;
  kind: 'skill' | 'agent' | 'workflow';
  id: string;
  version: string;
  digest: string;
  ownerMemberId: string;
  maintainerMemberIds: string[];
  createdAt: string;
  dependencies: Array<{ kind: 'skill' | 'agent' | 'workflow'; id: string; version: string; digest: string }>;
  compatibility?: {
    platforms?: Array<'win32' | 'linux' | 'darwin'>;
    nexusflow?: string;
    contextspace?: string;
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
    pinnedResources: WorkroomResourceManifest[];
    createdAt: string;
  };
  documents: Record<WorkroomDocumentName, WorkroomDocument>;
  participants: WorkroomParticipant[];
  pendingJoins: Array<{ id: string; displayName: string; requestedAt: string }>;
  resources: WorkroomResourceManifest[];
  workflowProgress?: {
    workflow: { kind: 'workflow'; id: string; version: string; digest: string };
    package: {
      schemaVersion: 1;
      id: string;
      version: string;
      name: string;
      description: string;
      markdown: string;
      steps: Array<{ id: string; title: string; requiresEvidence: boolean }>;
      dependencies: Array<{ kind: 'skill' | 'agent' | 'workflow'; id: string; version: string; digest: string }>;
    };
    revision: number;
    steps: WorkflowStepProgress[];
  };
  activity: Array<{ sequence: number; type: string; actorId: string; createdAt: string; summary: string }>;
}

export type WorkroomStatus =
  | { mode: 'idle' }
  | { mode: 'locked'; roomType: 'host' | 'guest' }
  | { mode: 'host'; roomId: string; name: string; url: string; localWorkspaceId: string; certificateFingerprint: string; snapshot: WorkroomSnapshot }
  | { mode: 'guest'; roomId: string; name?: string; url: string; status: 'pending' | 'accepted' | 'rejected'; connection?: 'connected' | 'disconnected' | 'revoked'; memberId?: string; localWorkspaceId?: string; snapshot?: WorkroomSnapshot };

export interface WorkspaceStreamMessage {
  id?: string;
  timestamp?: string;
  harness?: string;
  author?: string;
  message?: string;
  content?: string;
  stepId?: string;
  evidence?: string;
  status?: string;
  confirmedBy?: string;
  confirmedAt?: string;
  stepProposal?: {
    stepId?: string;
    status?: string;
    evidence?: string;
    revision?: number;
    updatedAt?: string;
    [key: string]: unknown;
  } | null;
  syncError?: string | null;
  type?: string;
  artifacts?: Array<{ title: string; path: string; summary?: string }>;
  targetHarness?: string;
  [key: string]: unknown;
}

export interface WorkspaceSyncResult {
  repoName: string;
  success: boolean;
  message: string;
  status?: string;
  conflict?: unknown;
}

/** An agent asked for the user's attention through the MCP `request_user_input` tool. */
export interface InputRequest {
  workspaceId: string;
  id: string;
  timestamp: string;
  harness: string;
  message: string;
  /** Short answers the agent suggests. A button fills the prompt with one. */
  options?: string[];
}

export interface WorkspaceStreamResponse {
  workspaceId: string;
  messages: WorkspaceStreamMessage[];
  workflowProgress?: {
    workflowId?: string;
    version?: string;
    revision?: number;
    steps: Array<{
      stepId: string;
      status: string;
      evidence?: string;
      revision: number;
      updatedAt?: string;
    }>;
  } | null;
  isRemoteActive: boolean;
  remoteStatus: {
    roomId: string;
    url?: string;
    name?: string;
  } | null;
  isLegacy?: boolean;
  ledgerPath?: string;
}

export type WorkspaceRepoVerification = WorkspaceVerificationReport['repos'][number] & {
  freshness: 'fresh' | 'stale' | 'unknown';
  freshnessReason?: 'commits' | 'files' | 'undone' | 'head';
};

export interface WorkDocument {
  id: string;
  title: string;
  role: 'requirements' | 'design' | 'evidence' | 'reference';
  status: 'draft' | 'approved' | 'superseded';
  scope: { milestoneId?: string; project?: boolean };
  summary: string;
  filename?: string;
  url?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkGuidance {
  version: 1;
  revision: number;
  workType: 'bug' | 'feature' | 'performance' | 'refactor' | 'rewrite';
  size: 'small' | 'standard' | 'epic';
  assignment: {
    stage: 'investigate' | 'design' | 'implement' | 'verify' | 'review' | 'release';
    objective: string;
    expectedOutput: string;
    stopCondition: string;
    milestoneId?: string;
  };
  documents: WorkDocument[];
}

// ─── Repository safety & delivery ──────────────────────────────────────────

/** Live state of one workspace repository (GET /api/workspace/:id/repositories). */
export interface WorkspaceRepository {
  name: string;
  access: RepoAccess;
  editable: boolean;
  /** Where the workspace reads the repo and, when editable, edits it. */
  path: string;
  /** The user's own checkout. */
  sourcePath: string;
  /** Current branch, or null when detached. */
  branch: string | null;
  /** Branch edits land on; null for references. */
  expectedBranch: string | null;
  onExpectedBranch: boolean;
  baseBranch: string;
  headSha: string | null;
  dirty: boolean;
  changedFiles: Array<{ code: string; path: string }>;
  ahead: number | null;
  behind: number | null;
  remoteUrl: string | null;
}

export interface CommitRepoResult {
  repoName: string;
  success: boolean;
  committed: boolean;
  pushed: boolean;
  pushError?: string;
  branch: string;
  commitHash: string;
  filesChanged: number;
  message: string;
}

export interface CommitResponse {
  results: CommitRepoResult[];
  skipped: Array<{ name: string; reason: string }>;
  conventionWarning?: string;
}

// ─── Progress facts and the screen feed ────────────────────────────────────

/** One changed file, as GET /api/workspace/:id/changes lists it. */
export interface ChangedFileEntry {
  file: string;
  type?: string;
  additions?: number;
  deletions?: number;
  mtimeMs?: number;
}

export interface RepoChangeListing {
  repoName: string;
  repoPath: string;
  files: ChangedFileEntry[];
  error?: string;
}

