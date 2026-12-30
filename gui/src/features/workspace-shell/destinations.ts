export const ARTIFACTS_LABEL = 'Artifacts';
export const HOME_LABEL = 'Home';
export const ARCHIVED_RECORD_LABEL = 'Record';

interface Destination {
  /** The existing workspace section label, where this destination has a URL segment today. */
  sectionLabel?: string;
  job: string;
  home: string;
  live: boolean;
}

/** Approved layout, revision 3, “Destination map”. Enable each home when its slice delivers it. */
export const DESTINATIONS = {
  chat: { sectionLabel: 'Chat', job: 'Read and continue the selected conversation with its own draft', home: 'Menu → Conversation', live: true },
  overview: { sectionLabel: 'Workspace overview', job: 'Summarize the work, link to Plan, show inputs and per-repo Review and Prepare for editing', home: 'Menu → Overview', live: true },
  goal: { sectionLabel: 'Goal', job: 'See who is working on each step, answer questions and review recent activity', home: 'Menu → Goal', live: true },
  plan: { sectionLabel: 'Plan', job: 'See progress, find a step and open its conversation or evidence', home: 'Menu → Plan', live: false },
  board: { sectionLabel: 'Board', job: 'Explore the plan on a canvas and return to the same step', home: 'Plan → Open the Board', live: false },
  documents: { sectionLabel: ARTIFACTS_LABEL, job: 'Find artifacts by step, see provenance and versions, upload, edit drafts and recover conflicts', home: 'Menu → Artifacts', live: true },
  browser: { sectionLabel: 'Browser', job: 'Preview running local apps, wireframes and web pages beside the chat', home: 'Menu → Browser', live: true },
  skills: { sectionLabel: 'Skills', job: 'Read workspace skills and lessons, toggle skills and add a skill', home: 'Menu → Skills', live: true },
  changes: { sectionLabel: 'Review', job: 'Inspect changes, commits and files, keep notes and finish work with their return paths', home: 'Review → Code', live: false },
  sessions: { sectionLabel: 'Session history', job: 'Browse history, search transcripts, inspect usage and resume the CLI', home: 'Find → Session history, also via the terminal shortcut', live: false },
  services: { sectionLabel: 'Services', job: 'Inspect running services and logs', home: 'Find → Running app and services, with its own controls in the VS Code shell', live: false },
  knowledge: { job: 'Read workspace knowledge from its old address', home: 'Board → Knowledge reader', live: false },
  terminal: { job: 'Use independent terminal sessions, scrollback and terminal-only agents', home: 'Conversation actions → Open terminal, with an explicit return', live: false },
  editors: { job: 'Open or choose an editor and open the current file in it', home: 'Workspace actions and per-file Review actions', live: false },
  viewModes: { job: 'Choose how much of the workspace to show', home: 'Conversation with one destination: its Expand / Show chat and Close, and Review → Expand / Show chat', live: true },
  workspaceList: { job: 'Search, sort and switch workspaces, resume or unpin sessions', home: 'All work, with a short Other work switcher in the menu', live: true },
  docking: { job: 'Dock or undock a second workspace', home: 'Workspace actions', live: false },
  globalTools: { job: 'Open Settings, Projects, Workrooms, Skills & agents, Guide, appearance and updates', home: 'All work → Global menu', live: true },
  start: { job: 'Start a workspace, choose repos and prepare isolated worktrees', home: 'All work → Start', live: true },
  archived: { job: 'Inspect the record, read-only Board and Artifacts, or restore the workspace', home: 'All work → Archived, without a conversation to close to', live: true },
  workspaceActions: { job: 'Copy branch or context, verify, inspect warnings, archive, restore or delete', home: 'Workspace name → Workspace actions', live: false },
  notifications: { job: 'See waiting alerts, unread activity and title counts, dismiss notices, see updates and toasts', home: 'Existing notifications, plus a waiting-work shortcut when the menu is folded', live: true },
  connectAgent: { job: 'Connect an agent when none is available', home: 'Agent connection screen from All work and Connections', live: false },
  newConversation: { job: 'Start a conversation in the current workspace', home: 'Menu → Conversation → New conversation', live: true },
  review: { job: 'Choose a repo, review Summary, Code and Answers, wait for the agent or get a second opinion', home: 'Menu → Review, full-width while the agent produces the initial change or responds to notes', live: false },
  connections: { job: 'See the connection count and configure agents, sign-in and models', home: 'Menu → Connections → Inline card', live: false },
  steps: { sectionLabel: 'Steps', job: 'See what an agent did in one turn, step by step, with the command behind each', home: 'Conversation → the line under a reply', live: true },
  pulls: { sectionLabel: 'Pull requests', job: 'See the work’s pull request beside the chat: where it is, its code with the comments at their lines, the comments and the checks', home: 'Menu → Pull requests', live: true },
  insights: { sectionLabel: 'Insights', job: 'Connect data sources and build monitoring widgets', home: 'Menu → Insights', live: true },
} as const satisfies Record<string, Destination>;

type DestinationId = keyof typeof DESTINATIONS;
export type WorkspaceSection = {
  [Id in DestinationId]: typeof DESTINATIONS[Id] extends { sectionLabel: string } ? Id : never;
}[DestinationId];

export const SECTION_LABELS = Object.fromEntries(
  Object.entries(DESTINATIONS).flatMap(([id, entry]) => 'sectionLabel' in entry ? [[id, entry.sectionLabel]] : []),
) as Record<WorkspaceSection, string>;

type OldAddressResolution = {
  section: WorkspaceSection;
  open?: 'knowledge-reader' | 'code-window';
};

/** The current open requests replace their old address with the underlying section. The Code window is active-only. */
export const OLD_WORKSPACE_ADDRESSES = {
  board: { today: { section: 'board' }, final: 'board' },
  plan: { today: { section: 'board' }, final: 'plan' },
  changes: { today: { section: 'board', open: 'code-window' }, final: 'changes' },
  services: { today: { section: 'board' }, final: 'services' },
  knowledge: { today: { section: 'board', open: 'knowledge-reader' }, final: 'knowledge' },
  documents: { today: { section: 'documents' }, final: 'documents' },
  sessions: { today: { section: 'sessions' }, final: 'sessions' },
} as const satisfies Record<string, { today: OldAddressResolution; final: DestinationId }>;

export function oldAddressToday(segment: string): OldAddressResolution | undefined {
  if (!Object.hasOwn(OLD_WORKSPACE_ADDRESSES, segment)) return undefined;
  return OLD_WORKSPACE_ADDRESSES[segment as keyof typeof OLD_WORKSPACE_ADDRESSES].today;
}

/** Bare active workspaces open the Board. Unknown segments fall back to Overview. */
export function parseSection(segment: string | undefined | null): WorkspaceSection {
  if (!segment) return 'board';
  return oldAddressToday(segment)?.section ?? (Object.hasOwn(SECTION_LABELS, segment) ? segment as WorkspaceSection : 'overview');
}

/**
 * The old Knowledge address `/workspaces/:id/knowledge`: the Board opens with Knowledge in its reader, which is where
 * Knowledge is read now. Gives the workspace and the address to replace it with, or null for any other path.
 */
export function knowledgeRedirect(pathname: string): { workspaceId: string; to: string } | null {
  const parts = pathname.split('/').filter(Boolean); // ['workspaces', id, section]
  if (parts[0] !== 'workspaces' || !parts[1] || !parts[2]) return null;
  const resolution = oldAddressToday(parts[2]);
  if (resolution?.open !== 'knowledge-reader') return null;
  return { workspaceId: decodeURIComponent(parts[1]), to: `/workspaces/${parts[1]}/${resolution.section}` };
}

/**
 * An archived workspace shows its record, not the places where work happens:
 * no changes, services, sessions or skills to act on. The board remains available to inspect the canvas.
 */
export const ARCHIVED_SECTIONS: readonly WorkspaceSection[] = ['overview', 'plan', 'board', 'documents'];

/** The section to render: an archived workspace falls back to its overview. */
export function visibleSection(section: WorkspaceSection, archived: boolean): WorkspaceSection {
  return archived && !ARCHIVED_SECTIONS.includes(section) ? 'overview' : section;
}

/**
 * The section a workspace address (`/workspaces/<id>[/<section>]`) shows, for the page and the menu alike. An address without a section opens an active
 * workspace on its Board and an archived one on its record.
 */
export function shownSection(pathname: string, archived: boolean): WorkspaceSection {
  const segment = /^\/workspaces\/[^/]+\/([^/]+)/.exec(pathname)?.[1];
  return archived && !segment ? 'overview' : visibleSection(parseSection(segment), archived);
}

/** The menu opens today's working surfaces while their final layouts are built. */
export function workspaceMenuPath(branch: string, entry: 'chat' | 'goal' | 'plan' | 'documents' | 'browser' | 'overview' | 'skills' | 'sessions' | 'pulls' | 'insights'): string {
  return `/workspaces/${encodeURIComponent(branch)}/${entry === 'plan' ? 'board' : entry}`;
}
