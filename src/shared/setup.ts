/**
 * @module shared/setup
 * What this computer has: storage, assistants and their tools, and the state of skills and services.
 */

/** Describes a single configurable field for an adapter. */
export interface AdapterConfigField {
  /** Machine-readable key, stored in config.json. */
  key: string;
  /** Human-readable label for CLI prompts and GUI forms. */
  label: string;
  /** Value type — 'path' renders a file picker in the GUI. */
  type: 'string' | 'boolean' | 'number' | 'path';
  /** Whether the field must be set before the adapter can be used. */
  required?: boolean;
  /** Default value when not explicitly configured. */
  default?: unknown;
  /** Help text shown in CLI prompts and GUI tooltips. */
  description?: string;
}

/** Metadata that makes an adapter self-describing and discoverable. */
export interface StorageAdapterMeta {
  /** Unique machine-readable identifier (e.g. 'obsidian'). */
  name: string;
  /** Human-readable name for CLI tables and GUI dropdowns (e.g. 'Obsidian Vault'). */
  displayName: string;
  /** One-line description of what this adapter does. */
  description: string;
  /** Configuration fields this adapter accepts. Empty array = no config needed. */
  configFields: AdapterConfigField[];
}

/** The harnesses with `mcp: true` in the registry. TARGETS below has exactly one target for each. */
export type McpAgentId = 'claude' | 'antigravity' | 'codex' | 'pi';

export type AgentMcpState =
  | { state: 'not-installed' }
  /** `stale`: it runs the npm package, which stopped at 2.39, while a lasting copy of the app's version exists. */
  | { state: 'registered'; serverName: string; stale?: string }
  | { state: 'missing' }
  /** Installed, but it cannot use MCP servers until `reason` is resolved. */
  | { state: 'unsupported'; reason: string }
  /** A config file exists but could not be read; it is left alone. */
  | { state: 'unreadable'; reason: string };

export interface AgentMcpStatus {
  id: McpAgentId;
  name: string;
  /** The config file inspected, for messages. */
  configPath: string;
  status: AgentMcpState;
}

export type AgentMcpOutcome =
  | { result: 'not-installed' }
  | { result: 'added'; how: string }
  | { result: 'already'; serverName: string; stale?: string }
  | { result: 'would-add'; how: string }
  | { result: 'skipped'; reason: string }
  | { result: 'failed'; reason: string };

export interface AgentMcpResult {
  id: McpAgentId;
  name: string;
  outcome: AgentMcpOutcome;
}

export interface ToolUpdateStatus {
  id: string;
  name: string;
  command: string;
  installed: boolean;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  updateCmd: string;
}

/**
 * The folders inside a workspace that a harness can read skills from.
 * A new folder also needs an entry in `SKILL_FOLDER_ADAPTERS` and a lock adapter in resources/contracts.ts.
 */
export type WorkspaceSkillFolder = '.agents/skills' | '.claude/skills';

export interface HarnessSummary {
  id: string;
  name: string;
  workspaceSkillFolder: WorkspaceSkillFolder;
  globalSkillRoots: string[];
  history: boolean;
  instructionsFile: string | null;
}

/**
 * Retrieves all available skills (built-in templates + user directory + optional workspace directory).
 */
export interface SkillDiagnostic {
  id: string;
  scope: 'global' | 'workspace';
  message: string;
  /** 'error': the skill failed to load or cannot be projected. 'warning': it is usable but needs review. Absent means 'error'. */
  level?: 'error' | 'warning';
  /** The skill loaded but has a root entry that prevents workspace projection. */
  code?: 'unexpected-root-entry';
  /** Harness id when the skill belongs to a harness's own folder, which the user does not maintain here. */
  source?: string;
}

/** A suggested `Procfile.dev` for one repository, built from its guessed services. */
export interface ProcfileSuggestion { file: string; content: string }

/** Whether the workspace artifact repository has a remote, and where. `url` is safe to display. */
export type WorkspaceRemote =
  | { state: 'configured'; name: string; url: string }
  | { state: 'none' };

export interface WorkspaceBackupStatus {
  remote: WorkspaceRemote;
  /** What has been written by hand, and so cannot be regenerated. `planningNotes`: the plan has items, or the old notes file has rows. */
  handWritten: { knowledgeEntries: number; planningNotes: boolean };
  /** Hand-written content exists and there is no remote: it exists on this computer only. */
  atRisk: boolean;
  /** What is at risk, in one plain sentence, or null when nothing is. */
  summary: string | null;
  /** The summary plus the commands that fix it, for places that print text. Null when nothing is at risk. */
  message: string | null;
}

/**
 * Checks the two folders a first run asks for. The schema only proves a path
 * is absolute; this proves it is usable, so setup can explain a bad path
 * before saving instead of failing later when a workspace is created.
 */
export type FolderStatus = 'ok' | 'missing' | 'not-directory' | 'not-readable' | 'not-writable' | 'invalid';

export interface FolderCheck {
  /** Absolute, `~`-expanded path that would be saved. */
  path: string;
  status: FolderStatus;
  message: string;
  /** A missing folder whose nearest existing parent is writable. */
  canCreate?: boolean;
  /** Git repositories found in the code folder (code folder only). */
  repoCount?: number;
}

export interface ConfigPathsReport {
  ok: boolean;
  devDir?: FolderCheck;
  workspacesDir?: FolderCheck;
}

/** Shared factual inventory for the local guide and support-report exclusions. */
export interface DataClass {
  id: string;
  title: string;
  owner: string;
  storage: string;
  network: string;
  retention: string;
  controls: string;
  recovery: string;
}

export interface ResourcePreviewItem {
  kind: 'skill' | 'agent';
  id: string;
  title: string;
  description: string;
  /** Workspace-relative files this resource adds. */
  files: string[];
  /** Why a selected skill adds no files when its package is skipped. */
  skippedMessage?: string;
}

export interface QuarantineEntry {
  id: string;
  harness: string;
  label: string;
  /** Skills folder the skill came from, which the restore must stay inside. */
  root: string;
  /** Where the skill folder was before it was quarantined. */
  originalPath: string;
  quarantinedAt: string;
  /** Folder that holds the moved skill and its manifest. */
  entryDir: string;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  content: string;
  custom: boolean;
}

export interface TerminalInfo { id: string; workspace: string; target: string; label: string; cwd: string; sessionId?: string; startedAt: string; state: 'running' | 'exited'; exitCode?: number; exitedAt?: string }

/** A running terminal as the app-wide list shows it: where it is, whether a window shows it, when it last printed or worked and, with no window, when it stops. */
export interface RunningTerminal extends TerminalInfo {
  attached: boolean;
  lastOutputAt?: string;
  /** When this terminal last did real work (prompt submitted or output after a prompt). */
  lastWorkAt?: string;
  /** True when a CLI terminal was started without a prompt and has received no submitted prompt yet. */
  idleStart?: boolean;
  stopsAt?: string;
}

/** One step of making a workspace, as the page follows it. */
export interface CreationStep {
  id: string;
  name: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  message: string;
}
