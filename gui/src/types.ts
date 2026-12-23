/**
 * What the server and the screens exchange. Both read the same description, so a change to it that a screen cannot
 * handle fails the build. The types further down are only used here.
 */

import type { ChangedFile } from '../../src/shared/commits.js';
import type { InputRequest as OpenRequest, LiveEvent as ServerLiveEvent } from '../../src/shared/screen.js';
import type { WorkroomSnapshot } from '../../src/shared/workrooms.js';
import type { RepoAccess } from '../../src/shared/delivery.js';
import type { WorkspaceSkillsConfig, WorkspaceVerificationReport } from '../../src/types.js';

export type {
  EvidenceState, FastForwardResult, RepoFinishReport as FinishRepoReport, FinishReport, FreshnessStatus,
  IsolationPlan, PlanFinishItem, ProgressionDecision, RepoAccess, RepoEvidence, RepoFreshness,
} from '../../src/shared/delivery.js';
export type { WorkDocument, WorkGuidance } from '../../src/shared/documents.js';
export type { MilestoneFact, MilestoneState, ProgressFacts, RepoChangeFact } from '../../src/shared/progress.js';
export type { AnnotationTag, InputRequest as OpenQuestion, PullRequestTab, ScreenEvent } from '../../src/shared/screen.js';
export type {
  AdapterConfigField, AgentMcpOutcome, AgentMcpResult, AgentMcpState, AgentMcpStatus, HarnessSummary as HarnessInfo,
  McpAgentId, ProcfileSuggestion, SkillDiagnostic as SkillDiagnosticItem, StorageAdapterMeta,
  ToolUpdateStatus as ToolStatus, WorkspaceBackupStatus,
} from '../../src/shared/setup.js';
export type {
  WorkflowStepProgress, WorkroomDocument, WorkroomDocumentName, WorkroomParticipant, WorkroomResourceManifest,
  WorkroomRole, WorkroomSnapshot,
} from '../../src/shared/workrooms.js';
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

/** An agent's question to the user, and the workspace it was asked in (GET /api/attention). */
export type InputRequest = OpenRequest & { workspaceId: string };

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
export type ChangedFileEntry = Pick<ChangedFile, 'file'> & Partial<ChangedFile>;

export interface RepoChangeListing {
  repoName: string;
  repoPath: string;
  files: ChangedFileEntry[];
  error?: string;
}

