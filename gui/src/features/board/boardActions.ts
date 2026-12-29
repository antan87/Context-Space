import { createContext } from 'react';
import type { AskLine } from '../../lib/content/askText.js';
import type { MarkdownDocumentLinks } from '../../components/ChatMarkdown.js';
import { apiFetch } from '../../lib/api/client.js';
import { API_BASE } from '../../lib/apiBase.js';
import { KNOWLEDGE_FILE } from '../../lib/brand.js';
import { agoText } from '../plan/whatsNew.js';
import { fileTitle } from './boardDock.js';
import { authorName } from './boardLayout.js';
import type { AreaCountKind } from './boardCountNav.js';

/** A file of the workspace for the reader beside the board, and what to call it. `card` is the board card it is the content of. */
export interface ReaderTarget {
  /** The file, for a source document the name it is kept under, or for a commit a short label (`repo · sha`). */
  path: string;
  title: string;
  line?: number;
  endLine?: number;
  lineNoteId?: string;
  card?: string;
  /** The plan step key the picture or file belongs to, when opened from a step or its overview thumbnail. */
  stepKey?: string;
  /** The id of a source document: it is read by the work route, through the storage port, and not from the workspace folder by `path`. */
  source?: string;
  repo?: { name: string; path: string };
  /** The text of the card the file belongs to, and its whole byline: the reader shows them under the file, where the card shows only the start of the text. */
  text?: string;
  byline?: string;
  /** When set, this is a repository commit: it opens in the Code window's Commits mode (GET /api/workspace/:id/commits/:repo/:sha), not in the reader. */
  commit?: { repo: string; sha: string };
  /** The part of the document to scroll to: the text of its heading. Used by the answers, which open their file at the part a card is from. */
  heading?: string;
  /** The workspace's knowledge, read as entries (KnowledgeView) and not as a document. `entry` is the one to open it on (its `entryKey`); none opens it at the top. */
  knowledge?: { entry?: string };
}

/** Knowledge in the reader: its file under the title, opened on an entry when one is named. */
export const knowledgeTarget = (entry?: string | null): ReaderTarget => ({ path: KNOWLEDGE_FILE, title: 'Knowledge', knowledge: entry ? { entry } : {} });

/** "by claude · 5 min ago", and who changed it since when someone did. */
export function bylineText(data: { by: string; at: string; updatedBy: string; updatedAt: string }): string {
  const made = agoText(data.at);
  const edited = Date.parse(data.updatedAt) - Date.parse(data.at) > 1000
    ? ` · edited${data.updatedBy === data.by ? '' : ` by ${authorName(data.updatedBy)}`} ${agoText(data.updatedAt)}`.trimEnd()
    : '';
  return `by ${authorName(data.by)}${made ? ` · ${made}` : ''}${edited}`;
}

/** What the nodes on the canvas need from the page around it: which workspace they are in, how to open a file, and how to open or fold a group. */
export interface BoardActions {
  planDbId?: string;
  workspaceId: string;
  /** The workspace folder, so a link to a file can name it by its full path. */
  workspacePath?: string;
  /** Shows a file of the workspace in the reader beside the board. `opener` is what the keyboard goes back to when the reader closes; without one, the link that was just pressed. */
  openInReader: (target: ReaderTarget, opener: HTMLElement | null) => void;
  /** Opens a file in the Code window at a line: a repository's file (`repo`) or one of the workspace's own. `opener` is where the keyboard goes back to. */
  openCode?: (target: { repo?: { name: string; path: string }; file: string; line?: number }, opener: HTMLElement | null) => void;
  /** Opens (`true`) or folds (`false`) a group: a checkpoint frame, the plan's own frame, the documents or a repository's commits. */
  toggleGroup: (id: string, open: boolean) => void;
  /** A button of a group that has just opened or folded, to put the keyboard on when it was on the one that was pressed. */
  keepFocus: (id: string, button: HTMLElement) => void;
  /** Opens the row of an Area that was pressed, or closes it when it is open already. */
  toggleRow?: (rowId: string) => void;
  openArtifacts?: () => void;
  /** Shows another page of the row that is open. */
  setRowPage?: (rowId: string, page: number) => void;
  /** Shows another tab of the row that is not tied to a step, from its first page, leaving the row open or folded as it is. */
  setRowTab?: (rowId: string, tab: 'media' | 'notes') => void;
  /** Steps into an area from Level 0 (Overview) into Level 1 (Area). */
  openArea?: (id: string, button: HTMLElement) => void;
  /** Steps into an area directly targeting a specific step row. */
  openStep?: (areaId: string, stepKey: string, button?: HTMLElement | null) => void;
  /** Steps into an area targeting a specific count kind (e.g. 'pictures', 'notes', 'files', 'commits', 'updates'). */
  openCount?: (areaId: string, kind: AreaCountKind, button?: HTMLElement | null) => void;
  /** Selects a card to follow its thread (lights up connected chain and dims the rest), or null to clear. */
  selectThread?: (nodeId: string | null) => void;
  /** Submits an answer to a plan decision directly from a board card. */
  answerDecision?: (key: string, answer: string, expected?: string, options?: import('../plan/planFile.js').AnswerOptions) => Promise<boolean>;
  /** Errors encountered when answering decisions, keyed by decision key. */
  decisionErrors?: Record<string, string>;
  /** Toggles a plan step (or checkpoint) done state directly from the board. */
  toggleStep?: (key: string, done: boolean, expected?: string, rev?: number) => Promise<boolean>;
  /** Says which step is worked on now (its key), or that none is (null). Local to the workspace: PLAN.md is not changed. Returns true if it worked. */
  setNow?: (key: string | null) => Promise<boolean>;
  /** The keys of the open steps that can be worked on now (not headings). */
  nowKeys?: Set<string>;
  /** The step someone said they work on now, when it is set. */
  nowKey?: string | null;
  /** Runs a verification check for a checkpoint directly from the board. */
  runCheck?: (checkpointKey: string) => Promise<boolean>;
  /** Step keys currently busy mutating. */
  busyStepKeys?: Set<string>;
  /** Errors encountered when toggling steps or running checks, keyed by step/checkpoint key. */
  stepErrors?: Record<string, string>;
  /** Adds a new note card to the board. Returns true if successful. */
  addNote?: (note: { title: string; body?: string; area?: string; step?: string; pinned?: boolean }) => Promise<boolean>;
  /** Opens the board-level edit dialog for a note card so live board/plan refreshes cannot unmount it mid-edit. */
  editNote?: (note: {
    id: string;
    title: string;
    body: string;
    pinned: boolean;
    archived?: boolean;
    area?: string;
    step?: string;
    rev?: number;
  }) => void;
  /** Updates an existing note card on the board. Returns true if successful. */
  /** Rejects with the server's error when the note changed since the edit started (`rev`), so the dialog can keep what was typed. */
  updateNote?: (id: string, updates: { title?: string; body?: string; pinned?: boolean; archived?: boolean; area?: string | null; step?: string | null; rev?: number }) => Promise<boolean>;
  /** Removes a card from the board. Returns true if successful. */
  deleteNote?: (id: string) => Promise<boolean>;
  /** Whether the board is in read-only mode (e.g. for archived workspaces). */
  readOnly?: boolean;
  /** Title of the currently stepped Area when inside Level 1 (Area view). */
  activeAreaTitle?: string;
  /** Available areas on the board for area/step picking in note dialogs. */
  availableAreas?: Array<{
    id: string;
    title: string;
    steps?: Array<{ key: string; text: string; done?: boolean }>;
  }>;
  /** Prefills the CLI terminal with a card context and switches to split view if needed. */
  askInCLI?: (context: string | AskLine) => void;
  /** Adds a step to a checkpoint (`checkpoint` is its key; none: the plan's own frame) from the card's own "Add step" form. Without it the form writes to the plan itself, as the Board does. Returns true if it worked. */
  addStep?: (change: { step: string; checkpoint?: string }) => Promise<boolean>;
  /** Where a card's picture comes from, when it is not the workspace's own file (the design page's made-up cards have none). Default: the server's file route. */
  pictureUrl?: (path: string) => string;
}

export const BoardActionsContext = createContext<BoardActions | null>(null);

/** The id of the card the reader shows, so that card is marked. Apart from the actions, so the actions (and the text of every card) stay as they are while the reader comes and goes. */
export const BoardReadingContext = createContext<string | null>(null);

/** Where the app serves a file of the workspace from, as the documents panel reads it. */
/** The address of a picture a card draws: the page's own resolver when it gives one, else the workspace's file. */
export const pictureSrc = (actions: Pick<BoardActions, 'workspaceId' | 'pictureUrl'>, path: string) =>
  actions.pictureUrl ? actions.pictureUrl(path) : documentFileUrl(actions.workspaceId, path);

export const documentFileUrl = (workspaceId: string, path: string, repo?: string) =>
  `${API_BASE}/api/workspace/${encodeURIComponent(workspaceId)}/documents/file?name=${encodeURIComponent(path)}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`;

export interface DocumentViewLinkResult {
  token: string;
  url: string;
  scope: string;
}

/** Requests a read-only scoped view token and URL (/view/<token>/<path>) from the backend. */
export async function requestDocumentViewLink(
  workspaceId: string,
  name: string,
  signal?: AbortSignal,
  repo?: string,
  locked?: boolean,
): Promise<DocumentViewLinkResult> {
  return apiFetch<DocumentViewLinkResult>(
    `/api/workspace/${encodeURIComponent(workspaceId)}/documents/view-link`,
    {
      method: 'POST',
      body: JSON.stringify({ name, ...(repo ? { repo } : {}), ...(locked ? { locked } : {}) }),
      signal,
    },
  );
}

/**
 * What the links in the text of a card may open: a file of the workspace opens in the reader, by its path from the workspace
 * folder (a card is not a file, so there is no folder to read a relative path from). `opener` is what the keyboard goes back
 * to when the reader closes; without one it is the link that was pressed. `onOpen` runs as a file is opened, for what has to
 * give way (a dialog).
 */
export const cardLinks = (actions: BoardActions, opener: HTMLElement | null = null, onOpen?: () => void): MarkdownDocumentLinks => ({
  workspaceRoot: actions.workspacePath,
  fileUrl: (path) => documentFileUrl(actions.workspaceId, path),
  onOpenFile: (path) => { onOpen?.(); actions.openInReader({ path, title: fileTitle(path) }, opener); },
});

const usable = (element: HTMLElement) =>
  element.getAttribute('tabindex') !== '-1' && !element.hasAttribute('disabled') && element.getClientRects().length > 0 && !element.closest('[hidden], [aria-hidden="true"]');

/**
 * The control of a card that does its main action: its title, which is a button (or a link) named "Open <title>" or "Read <title>" and
 * marked `data-card-main`. A card with no such control has its first control that the keyboard can reach and the eye can see (a link inside
 * clamped text is neither), or none.
 */
export function firstControl(card: HTMLElement, selector = 'button, a[href]'): HTMLElement | null {
  const main = card.querySelector<HTMLElement>('[data-card-main]');
  if (main && usable(main)) return main;
  for (const element of card.querySelectorAll<HTMLElement>(selector)) {
    if (usable(element)) return element;
  }
  return null;
}

const hasControlChar = (text: string) => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0 && code <= 31) || code === 127) return true;
  }
  return false;
};

/**
 * Parses a commit node ID (`commit:<repo>:<sha>[#<index>]`) into its repository and SHA.
 * Returns null if the format does not match, or if repo contains slashes, backslashes,
 * control characters, or is empty.
 */
export function parseCommitNodeId(id: string): { repo: string; sha: string } | null {
  const match = /^commit:(.+):([0-9a-f]{7,64})(?:#[0-9]{1,3})?$/i.exec(id);
  if (!match) return null;
  const repo = match[1];
  if (!repo || repo.length > 200 || repo === '.' || repo === '..' || repo.includes('/') || repo.includes('\\') || hasControlChar(repo)) {
    return null;
  }
  return { repo, sha: match[2].toLowerCase() };
}

