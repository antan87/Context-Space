import { workspaceDraftKeys } from '../../lib/draftStorage.js';
import { type ReviewOrigin } from './reviewHistory.js';
import type { LineRange } from '../board/lineNotes.js';
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownUp, ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, ExternalLink, FileCode, GitCommitHorizontal, ListTree,
  Flag, FolderTree, Loader2, MoreHorizontal, RefreshCw, Search, X, ZoomIn, ZoomOut,
} from 'lucide-react';
import { MAX_CODE_FONT_SIZE, MIN_CODE_FONT_SIZE, stepCodeFontSize, useCodeFontSize } from './codeFontSize.js';
import { apiFetch } from '../../lib/api/client.js';
import { cn } from '../../lib/utils.js';
import { useElementWidth } from '../../lib/useElementWidth.js';
import { usePageVisible } from '../../lib/usePageVisible.js';
import { useConfig, useWorkspaceRepositories } from '../../lib/api/queries.js';
import type { Feature } from '../../types.js';
import { Button, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from '../../design/index.js';
import { usePaneHotkey } from '../terminal/usePaneHotkey.js';
import { codeRequests, invalidateReferenceIntent, referenceRequestIsCurrent, setCodeWindowFile, useCodeRequest, type CodeRequest, type ReferenceTarget, type RepoFile } from '../workspace-shell/openRequests.js';
import { openReferenceTarget } from '../workspace-shell/useOpenFileReference.js';
import { useLocation, useNavigate } from 'react-router-dom';
import { parseWorkspacePath } from '../chat/chatRoute.js';
import { inferKindFromPath } from '../documents/documentsCatalog.js';
import { CommitReviewPanel } from './CommitReviewPanel.js';
import { FinishPanel } from './FinishPanel.js';
import { ChangesetSymbolNavigator } from './ChangesetSymbolNavigator.js';
import { visibleMatch } from './visibleMatch.js';
import { OpenFilePane, fileKey, type OpenFile } from './OpenFilePane.js';
import { buildRepoScope, isUnchangedFile, repoCountText, repoDescription, repoLineParts, tabLabels, withTab } from './reviewScope.js';
import { FileTree, buildCompactedTree, filterTreeFiles, flattenTreeFiles, getAllDirectoryPaths } from './FileTree.js';
import { fileTypeGlyph } from './fileTypeGlyph.js';
import { plusMinusText, totalLine } from './changeSummary.js';
import { useCommitDraft } from './commitDraftStore.js';
import type { DiffViewMode } from '../cockpit/cockpitStore.js';
import { OPENED_UNLISTED, withOpenedFile } from './openedFileRow.js';
import { getEditorLabel, openInVsCodeAtLine } from './adapters/ExternalDiffLauncher.js';
import { globalChangesetSymbolIndex, useChangesetSymbolStore, type ChangesetSymbol, type RawAstSymbol } from './utils/changesetSymbolIndex.js';
import { recentCommitsKey, refreshIncomingCommits, useIncomingCommits, useRecentCommits } from '../plan/whatsNew.js';
import { useFeedConnected } from '../progress/useScreenFeed.js';
import type { CommitStepLink } from '../board/commitContext.js';
import { useCommitNotes } from '../board/commitNotes.js';
import { usePendingPrFallbackRefetch } from './pendingPrFallback.js';
import { CommitsList, CommitsMain } from './CommitsView.js';
import { useCommitDetail } from './commitData.js';
import { buildCommitRepoGroups, flattenRepoGroupCommits } from './commitListModel.js';
import { applyCodeRequest, newestRecentCommit, sameCommit, type CommitOpen, type CommitRef, type CommitsModeState } from './commitsMode.js';

/** Sidebar width limits: the file names stay readable, and the tree never crowds out the code it selects. */
const TREE_MIN_PX = 160;
const TREE_MAX_PX = 480;
const TREE_DEFAULT_PX = 248;
const TREE_WIDTH_KEY = 'contextspace.code-panel.tree-width';
const REFRESH_MS = 10_000;
/** Below this width the tree and the code cannot sit side by side, so the tree opens over the code. */
const NARROW_PX = 620;

type Mode = 'changes' | 'files';
interface CodeFile { file: string; type: string; additions?: number; deletions?: number; size?: number; mtimeMs?: number }
interface CodeRepo { repoName: string; repoPath: string; files: CodeFile[]; error?: string }
type Selection = OpenFile;

/** How many open files keep their tab (and their place in the file); opening one more lets go of the one used longest ago. */
const MAX_TABS = 8;

type Notice = Exclude<CodeRequest, { kind: 'file' }>;

export interface CodeSectionProps {
  ws: Feature;
  /** False while another section is shown: the listing stops refreshing and the hotkeys stand down. */
  active: boolean;
  syncLoading: boolean;
  syncResults: { repoName: string; success: boolean; message: string }[] | null;
  setSyncResults: (value: null) => void;
  fetchGitChanges: (wsId: string) => Promise<void>;
  handleSyncAll: (wsId: string) => Promise<void>;
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
  /** The panel's own controls (give the chat its room back, close), shown at the end of the toolbar. */
  panelActions?: ReactNode;
  /** Opens the first change at once when nothing is chosen, instead of waiting for a press. */
  autoSelect?: boolean;
  /**
   * Sends a request about a change to the AI session. Resolves true when it was typed into a session; false when there is
   * none to take it (nothing open, disconnected, or a plain shell), and then the request is copied instead.
   */
  onAskAI?: (message: string, onSaved?: () => void) => Promise<boolean>;
  onAskInCLI?: (path: string, range: LineRange) => void | Promise<unknown>;
  /** Back-to-Board control placed at the left of the Review toolbar. */
  backAction?: ReactNode;
  /**
   * Lets the window ask this section to take a step back before it closes: closing an unchanged file that was opened from a diff
   * returns to that diff. The step answers true when it did something.
   */
  registerBackStep?: (step: (() => boolean) | null) => void;
  /** Whether Back now goes to the diff an unchanged file was opened from (the button then names the change, not where Review was opened from). */
  onBackToChange?: (backsToChange: boolean) => void;
  /** Breadcrumb trail shown next to Back when the viewport allows. */
  breadcrumb?: ReactNode;
  /** Optional active Board area title for context. */
  area?: string;
  /** Where closing Review returns (`board` or `terminal`). */
  returnTo?: ReviewOrigin;
  /** Navigates to a plan step on the Board and closes Review. */
  onOpenStep?: (step: CommitStepLink) => void;
  /** Grows with every request to open the window. A request for a commit opens Commits mode on it; any other leaves Commits for the working tree. */
  requestId?: number;
  /** The commit the latest request asked for, with the commits of the row it came from. */
  commitOpen?: CommitOpen;
  /** Told which commit Commits mode is showing (null when another mode is), so closing can return the keyboard to that commit's card. */
  onShownCommit?: (commit: CommitRef | null) => void;
}

const sameFile = (a: RepoFile | null | undefined, b: RepoFile | null | undefined) => Boolean(a && b && a.repoName === b.repoName && a.file === b.file);

function readTreeWidth(): number {
  try {
    const stored = Number.parseInt(localStorage.getItem(TREE_WIDTH_KEY) ?? '', 10);
    return Number.isFinite(stored) ? Math.min(TREE_MAX_PX, Math.max(TREE_MIN_PX, stored)) : TREE_DEFAULT_PX;
  } catch {
    return TREE_DEFAULT_PX;
  }
}

/**
 * The workspace's code, beside the chat: every repository as one tree on the left (its changes,
 * or all of its files), the chosen file on the right, and the actions that finish the work
 * (review and commit, finish, sync) in the header. Paths clicked in the chat open here.
 *
 * Folder state is kept as the folders the user moved away from the default, per mode: in Changes
 * every folder starts open, so a newly changed folder appears open; in Files every folder starts
 * closed. A refresh therefore never reopens what the user closed, nor closes what they opened.
 */
export function CodeSection(props: CodeSectionProps) {
  const { ws, active, showToast } = props;
  const workspace = ws.branchName;
  const { current: draftWorkspace, legacy: legacyDraftWorkspace } = workspaceDraftKeys(ws);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const base = `/api/workspace/${encodeURIComponent(workspace)}`;
  const config = useConfig().data?.config;
  const defaultEditor = config?.defaultEditor;
  const editorLabel = getEditorLabel(defaultEditor);
  // The person's own choice of side by side or inline; until they choose, it follows the room the code has.
  const [userViewMode, setUserViewMode] = useState<DiffViewMode | null>(null);
  const [codeFontSize, setCodeFontSize] = useCodeFontSize();

  const [mode, setMode] = useState<Mode>('changes');
  // Commits mode shows one commit of the repositories: which, the row it came from (for [ and ]) and its open file. It lives here, not in the
  // mode's view, so leaving to Changes or Files and coming back finds the same commit and file.
  const [commits, setCommits] = useState<CommitsModeState>(() => applyCodeRequest({ open: false, commit: null, held: null }, props.commitOpen));
  const [expandedCommit, setExpandedCommit] = useState<CommitRef | null>(() => applyCodeRequest({ open: false, commit: null, held: null }, props.commitOpen).commit);
  const [commitFile, setCommitFile] = useState<string | null>(null);
  const commitsOpen = commits.open;
  const [repos, setRepos] = useState<CodeRepo[]>([]);
  const [listedMode, setListedMode] = useState<Mode | null>(null);
  const [listError, setListError] = useState('');
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  useEffect(() => {
    setCodeWindowFile(workspace, selection ? { repoName: selection.repoName, repoPath: selection.repoPath, file: selection.file } : null);
  }, [workspace, selection]);
  useEffect(() => () => setCodeWindowFile(workspace, null), [workspace]);
  // Every file opened, as a tab; the one on screen is `selection`. Each stays mounted behind it, so going back finds its place.
  const [tabs, setTabs] = useState<Selection[]>([]);
  // What each open file's diff said when it was read (empty for a file with no change), for telling a changed file from one that is not.
  const [diffTexts, setDiffTexts] = useState<Record<string, string>>({});
  const reportDiff = useCallback((key: string, text: string | null) => {
    if (text !== null) setDiffTexts((previous) => (previous[key] === text ? previous : { ...previous, [key]: text }));
  }, []);
  const [reposOpen, setReposOpen] = useState(false);
  const liveRepositories = useWorkspaceRepositories(workspace).data;
  const [notice, setNotice] = useState<Notice | null>(null);
  const [finishOpen, setFinishOpen] = useState(false);
  // What the person unticked in the commit form lives here, not in the form: the form closes whenever a file is opened.
  // The commit form's state lives in a store per workspace, so another workspace never sees it and this one gets it back as it was left.
  const [commit, patchCommit] = useCommitDraft(workspace);
  const [symbolsOpen, setSymbolsOpen] = useState(false);
  const [treeHidden, setTreeHidden] = useState(false);
  const [treeWidth, setTreeWidth] = useState(readTreeWidth);
  const [draggingTree, setDraggingTree] = useState(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const searching = deferredQuery.trim().length > 0;
  // Folders moved away from the default, per `${mode}\0${repo}`; and, while filtering, folders closed.
  const [toggledFolders, setToggledFolders] = useState<Record<string, Set<string>>>({});
  const [searchClosedFolders, setSearchClosedFolders] = useState<Record<string, Set<string>>>({});
  const [collapsedRepos, setCollapsedRepos] = useState<Record<string, boolean>>({});
  const filterInput = useRef<HTMLInputElement>(null);
  const jumpCounter = useRef(0);
  const [sectionElement, setSectionElement] = useState<HTMLElement | null>(null);
  const width = useElementWidth(sectionElement);
  const narrow = width > 0 && width < NARROW_PX;
  // Beside the chat in a small window the toolbar keeps one row: short labels, and Finish moves into the menu.
  const compactToolbar = width > 0 && width < 760;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerToggleRef = useRef<HTMLButtonElement>(null);
  const drawerCloseFocusRef = useRef<'toggle' | null>(null);
  const prevDrawerOpenRef = useRef(false);
  const focusSeqRef = useRef(0);
  const [focusMainRequest, setFocusMainRequest] = useState<{ target: 'heading' | 'file'; seq: number } | null>(null);
  /** Changes and Files choose what the tree lists, so in a narrow panel choosing one shows the tree. */
  const switchMode = (next: Mode) => {
    setCommits((current) => (current.open ? { ...current, open: false } : current));
    setMode(next);
    setFocusMainRequest(null);
    if (narrow) setDrawerOpen(true);
  };
  const showCommits = () => {
    setCommits((current) => (current.open ? current : { ...current, open: true }));
    if (narrow) setDrawerOpen(true);
  };
  const allSymbols = useChangesetSymbolStore();

  // ─── Listing ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    const start = () => { timer ??= window.setInterval(() => setRevision((value) => value + 1), REFRESH_MS); };
    const stop = () => { if (timer !== undefined) window.clearInterval(timer); timer = undefined; };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop();
      else { setRevision((value) => value + 1); start(); }
    };
    if (document.visibilityState !== 'hidden') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { stop(); document.removeEventListener('visibilitychange', onVisibility); };
  }, [active]);

  // The server answers `unchanged` while this token is current, so an idle panel does not re-download the tree.
  const knownListing = useRef<{ key: string; token: string } | null>(null);
  const [listingToken, setListingToken] = useState('');
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const key = `${base}|${mode}`;
    const params = new URLSearchParams(mode === 'files' ? { include: 'all' } : {});
    if (knownListing.current?.key === key) params.set('known', knownListing.current.token);
    setLoading(true);
    void apiFetch<{ changes?: CodeRepo[]; unchanged?: boolean; token?: string }>(`${base}/changes${params.toString() ? `?${params}` : ''}`)
      .then((response) => {
        if (cancelled) return;
        setListError('');
        knownListing.current = response.token ? { key, token: response.token } : null;
        if (response.token) setListingToken(response.token);
        setListedMode(mode);
        if (response.unchanged || !response.changes) return;
        const changes = response.changes;
        setRepos((previous) => (JSON.stringify(previous) === JSON.stringify(changes) ? previous : changes));
        // In Files the listing is every file, so a file missing from it is gone. In Changes a missing file
        // was only committed or reverted, and stays open to show what it is now.
        if (mode === 'files') {
          const listed = (open: RepoFile) => changes.some((repo) => repo.repoName === open.repoName && repo.files.some((file) => file.file === open.file));
          setSelection((current) => (current && !current.pinned && !listed(current) ? null : current));
          setTabs((current) => { const kept = current.filter((tab) => tab.pinned || listed(tab)); return kept.length === current.length ? current : kept; });
        }
      })
      .catch((error) => { if (!cancelled) setListError(error instanceof Error ? error.message : 'Could not list the files.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [base, mode, revision, active]);

  // Every symbol in the change set, so a definition in another changed file is one jump away.
  useEffect(() => {
    if (!active || mode !== 'changes' || !listingToken) return;
    let cancelled = false;
    void apiFetch<{ symbols?: (RawAstSymbol & { repoName: string; filePath: string; repoPath?: string })[] }>(`${base}/changes/symbols`)
      .then((data) => {
        if (cancelled || !Array.isArray(data.symbols)) return;
        const byFile = new Map<string, { repoName: string; filePath: string; repoPath?: string; symbols: RawAstSymbol[] }>();
        for (const symbol of data.symbols) {
          const key = fileKey(symbol.repoName, symbol.filePath);
          const entry = byFile.get(key) ?? { repoName: symbol.repoName, filePath: symbol.filePath, repoPath: symbol.repoPath, symbols: [] };
          entry.symbols.push(symbol);
          byFile.set(key, entry);
        }
        for (const entry of byFile.values()) {
          globalChangesetSymbolIndex.indexFile(entry.repoName, entry.filePath, '', [], entry.repoPath, entry.symbols);
        }
      })
      .catch(() => { /* Symbols are a convenience; the code still shows without them. */ });
    return () => { cancelled = true; };
  }, [active, base, mode, listingToken]);

  // ─── Tree model ────────────────────────────────────────────────────────────
  // A file opened by name that git's listing leaves out (a build output, a local config) gets one row of its own, so the
  // tree has the open file in it. It is judged against the Files listing, once that has arrived.
  const openedUnlisted = mode === 'files' && listedMode === 'files' && !loading && selection?.pinned ? selection : null;
  const shownRepos = useMemo(() => withOpenedFile(repos, openedUnlisted), [repos, openedUnlisted]);
  const totalFiles = useMemo(() => shownRepos.reduce((sum, repo) => sum + (repo.files?.length ?? 0), 0), [shownRepos]);
  const trees = useMemo(() => shownRepos.map((repo) => {
    const files = searching ? filterTreeFiles(repo.files ?? [], deferredQuery) : (repo.files ?? []);
    const root = buildCompactedTree(files);
    return { repo, files, root, folders: getAllDirectoryPaths(root), ordered: flattenTreeFiles(root) };
  }), [shownRepos, searching, deferredQuery]);
  const totals = useMemo(() => {
    const counted = shownRepos.some((repo) => (repo.files ?? []).some((file) => file.additions !== undefined || file.deletions !== undefined));
    if (!counted) return {};
    const files = shownRepos.flatMap((repo) => repo.files ?? []);
    return { additions: files.reduce((sum, file) => sum + (file.additions ?? 0), 0), deletions: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0) };
  }, [shownRepos]);
  const matchingFiles = useMemo(() => trees.reduce((sum, tree) => sum + tree.files.length, 0), [trees]);
  const ordered = useMemo(() => trees.flatMap(({ repo, ordered: files }) => files.map((file) => ({ repoName: repo.repoName, repoPath: repo.repoPath, file: file.file }))), [trees]);
  const currentIndex = selection ? ordered.findIndex((entry) => sameFile(entry, selection)) : -1;

  const expandedFor = useCallback((repoName: string, folders: string[]): Set<string> => {
    if (searching) {
      const closed = searchClosedFolders[repoName];
      return closed ? new Set(folders.filter((folder) => !closed.has(folder))) : new Set(folders);
    }
    const toggled = toggledFolders[`${mode}\0${repoName}`];
    if (mode === 'changes') return toggled ? new Set(folders.filter((folder) => !toggled.has(folder))) : new Set(folders);
    return new Set(toggled ?? []);
  }, [mode, searching, searchClosedFolders, toggledFolders]);

  const setExpandedFor = (repoName: string, folders: string[], expanded: Set<string>) => {
    if (searching) {
      setSearchClosedFolders((previous) => ({ ...previous, [repoName]: new Set(folders.filter((folder) => !expanded.has(folder))) }));
    } else {
      const toggled = mode === 'changes' ? new Set(folders.filter((folder) => !expanded.has(folder))) : new Set(expanded);
      setToggledFolders((previous) => ({ ...previous, [`${mode}\0${repoName}`]: toggled }));
    }
  };

  /** Opens the folders above a file, in whichever modes it can be shown. */
  const revealInTree = (target: RepoFile) => {
    // Every folder prefix, which covers each way the tree can compact single-child folders together.
    const segments = target.file.split('/').slice(0, -1);
    const ancestors = segments.map((_, index) => segments.slice(0, index + 1).join('/'));
    setCollapsedRepos((previous) => (previous[target.repoName] ? { ...previous, [target.repoName]: false } : previous));
    if (ancestors.length === 0) return;
    setToggledFolders((previous) => {
      const next = { ...previous };
      const changesKey = `changes\0${target.repoName}`;
      const filesKey = `files\0${target.repoName}`;
      if (next[changesKey]) next[changesKey] = new Set([...next[changesKey]!].filter((folder) => !ancestors.includes(folder)));
      next[filesKey] = new Set([...(next[filesKey] ?? []), ...ancestors]);
      return next;
    });
    setSearchClosedFolders((previous) => {
      const closed = previous[target.repoName];
      return closed ? { ...previous, [target.repoName]: new Set([...closed].filter((folder) => !ancestors.includes(folder))) } : previous;
    });
  };

  const cameFrom = useRef(new Map<string, string>());
  /** Set when a closed tab hands over to another file: once that file is on screen the keyboard goes into it. */
  const focusShownFile = useRef(false);
  const openFile = (target: RepoFile, options: { line?: number; pinned?: boolean; preserveIntent?: boolean } = {}) => {
    if (!options.preserveIntent) invalidateReferenceIntent();
    jumpCounter.current += 1;
    setNotice(null);
    setDrawerOpen(false);
    setFinishOpen(false);
    setCommits((current) => (current.open ? { ...current, open: false } : current));
    if (commit.open) patchCommit({ open: false });
    // Where each file was opened from, so closing it goes back there and not to whichever tab is next to it.
    if (selection && !sameFile(selection, target)) cameFrom.current.set(fileKey(target.repoName, target.file), fileKey(selection.repoName, selection.file));
    // A file that is already open is gone back to as it was left, unless a line is asked for.
    const open = tabs.find((tab) => sameFile(tab, target));
    const keepPlace = Boolean(open && options.line === undefined && target.lineNoteId === undefined && options.pinned === undefined);
    if (keepPlace && open) {
      setSelection(open);
    } else {
      const next: Selection = { repoName: target.repoName, repoPath: target.repoPath, file: target.file, lineNoteId: target.lineNoteId, line: options.line, jump: jumpCounter.current, pinned: options.pinned ?? false };
      setSelection(next);
      setTabs((current) => withTab(current, next, MAX_TABS));
    }
    revealInTree(target);
  };

  /** Closes a tab. When it is the one on screen, the file beside it comes forward. */
  const closeTab = (tab: Selection) => {
    const index = tabs.findIndex((entry) => sameFile(entry, tab));
    if (index < 0) return;
    const rest = tabs.filter((entry) => !sameFile(entry, tab));
    setTabs(rest);
    setDiffTexts((previous) => { const others = { ...previous }; delete others[fileKey(tab.repoName, tab.file)]; return others; });
    const closedKey = fileKey(tab.repoName, tab.file);
    const originKey = cameFrom.current.get(closedKey);
    cameFrom.current.delete(closedKey);
    if (sameFile(selection, tab)) {
      const origin = rest.find((entry) => fileKey(entry.repoName, entry.file) === originKey);
      setSelection(origin ?? rest[Math.min(index, rest.length - 1)] ?? null);
      // The keyboard goes into the file that comes forward, not to the button that closed the one before.
      if (rest.length > 0) focusShownFile.current = true;
    }
  };


  // Nothing is set when there is no notice: a state update here, in the capture phase of a keystroke, would draw the form again before the typed text reaches it.
  const supersedeReference = () => { invalidateReferenceIntent(); if (notice) setNotice(null); };
  // Only an activation of a form button supersedes a pending reference; Tab, arrows, Escape and mere focus must leave the notice's choices alone.
  const activation = {
    onPointerDownCapture: supersedeReference,
    onKeyDownCapture: (event: ReactKeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') supersedeReference(); },
  };
  const toggleForm = (form: 'commit' | 'finish') => {
    supersedeReference();
    if (form === 'commit') {
      setFinishOpen(false);
      patchCommit({ open: !commit.open });
    } else {
      patchCommit({ open: false });
      setFinishOpen((value) => !value);
    }
  };

  const step = (delta: 1 | -1) => {
    if (ordered.length === 0) return;
    const next = currentIndex === -1 ? (delta > 0 ? 0 : ordered.length - 1) : currentIndex + delta;
    const target = ordered[next];
    if (target) openFile(target);
  };

  // ─── Requests from the chat (clicked paths) ────────────────────────────────
  const request = useCodeRequest(workspace);
  const handledRequest = useRef(0);
  const openFileRef = useRef(openFile);
  useEffect(() => { openFileRef.current = openFile; });
  useEffect(() => {
    if (!request || request.id === handledRequest.current) return;
    handledRequest.current = request.id;
    const asked = request.request;
    if (referenceRequestIsCurrent(asked)) {
      if (asked.kind === 'file') openFileRef.current(asked, { line: asked.line, pinned: true, preserveIntent: true });
      else setNotice(asked);
    }
    codeRequests.acknowledge(workspace, request.id);
  }, [request, workspace]);
  useEffect(() => { if (!active) setNotice(null); }, [active]);

  const [revealCommitSeq, setRevealCommitSeq] = useState(0);
  // A request to open the window: for a commit it opens Commits mode on it (with the row it came from); any other request (the Code button, a
  // file) is the working tree. Only a new request does this, so a refresh of the board or the news never moves the commit, the file or the mode.
  const handledOpen = useRef(props.requestId);
  useEffect(() => {
    if (!active || props.requestId === undefined || props.requestId === handledOpen.current) return;
    handledOpen.current = props.requestId;
    const asked = props.commitOpen;
    if (asked) {
      setCommitFile(null);
      setExpandedCommit({ repo: asked.repo, sha: asked.sha });
      setDrawerOpen(false);
      setRevealCommitSeq((seq) => seq + 1);
    }
    setCommits((current) => applyCodeRequest(current, asked));
  }, [active, props.requestId, props.commitOpen]);

  // ─── Commits mode ──────────────────────────────────────────────────────────
  const visible = usePageVisible();
  const commitsShown = commitsOpen && active;
  const queryClient = useQueryClient();
  const onShownCommit = props.onShownCommit;
  const shownCommit = commitsOpen ? commits.commit : null;
  useEffect(() => { onShownCommit?.(shownCommit); }, [onShownCommit, shownCommit]);
  // A parked Review (closed for the chat) keeps its commits' keys and what was read, so the editor is not drawn again: only the fetching stops.
  const commitDetail = useCommitDetail(workspace, commitsOpen ? commits.commit : null, { enabled: commitsShown });
  const expandedDiffers = Boolean(
    commitsOpen && expandedCommit && (!commits.commit || !sameCommit(expandedCommit, commits.commit)),
  );
  const separateExpandedDetail = useCommitDetail(workspace, expandedDiffers ? expandedCommit : null, { enabled: commitsShown });
  const expandedDetail = expandedDiffers ? separateExpandedDetail : commitDetail;
  const recentQuery = useRecentCommits(commitsOpen ? workspace : null, { enabled: commitsShown });
  const commitNotes = useCommitNotes(commitsOpen ? workspace : null);
  const recent = recentQuery.data;
  const feedConnected = useFeedConnected(workspace, commitsShown && visible);
  const hasPendingPrs = Boolean(recent?.commits.some((repo) => repo.prsPending));
  const prevFeedConnectedRef = useRef(false);
  useEffect(() => {
    const wasConnected = prevFeedConnectedRef.current;
    prevFeedConnectedRef.current = feedConnected;
    if (commitsShown && !wasConnected && feedConnected && hasPendingPrs) {
      void queryClient.invalidateQueries({ queryKey: recentCommitsKey(workspace) });
    }
  }, [commitsShown, feedConnected, hasPendingPrs, queryClient, workspace]);
  // The feed's `commits` event can be missed (it reconnects before the pending response arrives); ask again after 5 s, then 15 s, then stop.
  const refetchRecentCommits = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: recentCommitsKey(workspace) });
  }, [queryClient, workspace]);
  const prsUnavailable = usePendingPrFallbackRefetch(commitsShown && visible && hasPendingPrs, refetchRecentCommits);
  const incomingQuery = useIncomingCommits(workspace, { enabled: commitsShown && visible });
  const incomingReport = incomingQuery.data;
  const [refreshingIncoming, setRefreshingIncoming] = useState(false);
  const handleCheckIncoming = useCallback(() => {
    if (refreshingIncoming || incomingQuery.checking) return;
    setRefreshingIncoming(true);
    void refreshIncomingCommits(queryClient, workspace)
      .catch(() => undefined)
      .finally(() => setRefreshingIncoming(false));
  }, [incomingQuery.checking, queryClient, refreshingIncoming, workspace]);
  const commitGroups = useMemo(
    () => buildCommitRepoGroups(commits.held, recent, commits.commit, commitDetail.data, incomingReport),
    [commits.held, recent, commits.commit, commitDetail.data, incomingReport],
  );
  const allListCommits = useMemo(() => flattenRepoGroupCommits(commitGroups), [commitGroups]);
  const openCommitItem = useMemo(
    () => (commits.commit ? allListCommits.find((entry) => sameCommit(entry, commits.commit)) : undefined),
    [allListCommits, commits.commit],
  );
  const openIncomingMeta = openCommitItem?.incoming
    ? { hostName: openCommitItem.host?.name ?? null, webUrl: openCommitItem.webUrl ?? null }
    : null;
  const openCommitMeta = useMemo(() => {
    if (!commits.commit) return null;
    const recentRepo = recent?.commits.find((item) => item.repo === commits.commit?.repo);
    const incomingRepo = openCommitItem?.incoming
      ? incomingReport?.repos.find((item) => item.repo === commits.commit?.repo)
      : undefined;
    const branch = openCommitItem?.incoming
      ? (openCommitItem.ref ?? incomingRepo?.ref ?? incomingRepo?.branch ?? undefined)
      // A branch is claimed only with evidence: the list put this commit under it (so `branch` is set on the item).
      // A commit under "Other commits" has none, and the repository's current branch must not stand in for it.
      : (openCommitItem?.branch !== undefined
        ? openCommitItem.branch
        : commitDetail.data?.branch);
    const pr = openCommitItem?.pr
      ?? commitDetail.data?.pr
      ?? (openCommitItem?.prNumber !== undefined
        ? recentRepo?.pullRequests?.find((candidate) => candidate.number === openCommitItem.prNumber) ?? null
        : null);
    return branch !== undefined || pr !== null ? { branch, pr } : null;
  }, [commitDetail.data, commits.commit, incomingReport?.repos, openCommitItem, recent?.commits]);
  const currentCommitIndex = useMemo(
    () => (commits.commit ? allListCommits.findIndex((entry) => sameCommit(entry, commits.commit)) : -1),
    [allListCommits, commits.commit],
  );
  const hasNextCommit = currentCommitIndex >= 0 && currentCommitIndex < allListCommits.length - 1;
  const commitFiles = useMemo(() => (commitDetail.data?.files ?? []).map((entry) => entry.path), [commitDetail.data]);
  const chooseCommit = (next: CommitRef) => {
    if (!sameCommit(commits.commit, next)) setCommitFile(null);
    setCommits((current) => ({ ...current, commit: next }));
    setExpandedCommit(next);
    setDrawerOpen(false);
  };
  const stepCommit = (delta: 1 | -1) => {
    if (currentCommitIndex < 0) return;
    const next = allListCommits[currentCommitIndex + delta];
    if (next) chooseCommit({ repo: next.repo, sha: next.sha });
  };
  const requestMainFocus = (target: 'heading' | 'file') => {
    focusSeqRef.current += 1;
    setFocusMainRequest({ target, seq: focusSeqRef.current });
  };
  const closeDrawer = (returnFocus: 'toggle' | 'none' = 'none') => {
    drawerCloseFocusRef.current = returnFocus === 'toggle' ? 'toggle' : null;
    setDrawerOpen(false);
  };
  const handleSelectCommit = (clicked: CommitRef) => {
    const closingDrawer = Boolean(narrow && drawerOpen);
    if (!sameCommit(commits.commit, clicked)) {
      setCommitFile(null);
      setCommits((current) => ({ ...current, commit: clicked }));
      setExpandedCommit(clicked);
      if (closingDrawer) {
        closeDrawer('none');
        requestMainFocus('heading');
      } else {
        setDrawerOpen(false);
      }
      return;
    }
    if (commitFile !== null) {
      setCommitFile(null);
      setExpandedCommit(clicked);
      if (closingDrawer) {
        closeDrawer('none');
        requestMainFocus('heading');
      } else {
        setDrawerOpen(false);
      }
      return;
    }
    if (closingDrawer) {
      setExpandedCommit(clicked);
      closeDrawer('none');
      requestMainFocus('heading');
      return;
    }
    const wasExpanded = Boolean(expandedCommit && sameCommit(expandedCommit, clicked));
    setExpandedCommit(wasExpanded ? null : clicked);
    if (!wasExpanded) setDrawerOpen(false);
  };
  const chooseCommitFile = (file: string) => {
    const closingDrawer = Boolean(narrow && drawerOpen);
    if (commits.commit) setExpandedCommit((current) => (current && sameCommit(current, commits.commit) ? current : commits.commit));
    setCommitFile(file);
    if (closingDrawer) {
      closeDrawer('none');
      requestMainFocus('file');
    } else {
      setDrawerOpen(false);
    }
  };
  const handleSelectFile = (targetCommit: CommitRef, file: string) => {
    const closingDrawer = Boolean(narrow && drawerOpen);
    setCommits((current) => (sameCommit(current.commit, targetCommit) ? current : { ...current, commit: targetCommit }));
    setExpandedCommit(targetCommit);
    setCommitFile(file);
    if (closingDrawer) {
      closeDrawer('none');
      requestMainFocus('file');
    } else {
      setDrawerOpen(false);
    }
  };
  const handleTreeStateChange = (next: { commit: CommitRef | null; expanded: CommitRef | null; file: string | null; chosen?: boolean }) => {
    const closingDrawer = Boolean(narrow && drawerOpen && next.chosen);
    setCommits((current) => ({ ...current, commit: next.commit }));
    setExpandedCommit(closingDrawer ? (next.expanded ?? next.commit) : next.expanded);
    setCommitFile(next.file);
    if (closingDrawer) {
      closeDrawer('none');
      requestMainFocus(next.file ? 'file' : 'heading');
    }
  };
  const stepCommitFile = (delta: 1 | -1) => {
    const index = commitFile ? commitFiles.indexOf(commitFile) : -1;
    const next = commitFiles[index === -1 ? (delta > 0 ? 0 : commitFiles.length - 1) : index + delta];
    if (next) chooseCommitFile(next);
  };
  // With no commit asked for, Commits mode opens on the newest recent commit (or first incoming commit) and shows its description first.
  const newestRecent = newestRecentCommit(recent);
  const defaultCommit = newestRecent ?? allListCommits[0] ?? null;
  useEffect(() => {
    if (!commitsShown || commits.commit || !defaultCommit) return;
    const first = { repo: defaultCommit.repo, sha: defaultCommit.sha };
    setCommits((current) => (current.commit ? current : { ...current, commit: first }));
    setExpandedCommit((current) => current ?? first);
  }, [commitsShown, commits.commit, defaultCommit]);

  // A file opened by name that is not a change can only be shown in the tree under Files. The listing can be up to
  // REFRESH_MS old, and a file made moments ago may be a change it does not have yet, so it is listed again once
  // before the view moves, and Changes stays when the file turns up in it. `revision` is left out of the
  // dependencies on purpose: the answer is judged when that listing has arrived, not when it was asked for.
  const relisted = useRef<string | null>(null);
  useEffect(() => {
    if (!selection?.pinned || mode !== 'changes' || listedMode !== 'changes' || loading) return;
    const listed = repos.some((repo) => repo.repoName === selection.repoName && repo.files.some((file) => file.file === selection.file));
    if (listed) { relisted.current = null; return; }
    const asked = `${selection.repoName}\0${selection.file}\0${selection.jump}`;
    if (relisted.current !== asked) { relisted.current = asked; setRevision((value) => value + 1); return; }
    setMode('files');
  }, [selection, mode, listedMode, repos, loading]);

  // The window opens on something to read: the first change. A path asked for (a request, `notice`) or a form on screen comes first.
  const autoSelect = props.autoSelect;
  const showingForm = commit.open || finishOpen;
  useEffect(() => {
    if (!autoSelect || !active || commitsOpen || selection || notice || showingForm || mode !== 'changes' || listedMode !== 'changes' || loading) return;
    const first = ordered[0];
    if (first) openFileRef.current(first);
  }, [autoSelect, active, commitsOpen, selection, notice, showingForm, mode, listedMode, loading, ordered]);

  // Stepping to the last file disables the button that was pressed: the keyboard must not fall to the page. It stays in the window.
  useEffect(() => {
    if (!active || !sectionElement) return;
    const frame = requestAnimationFrame(() => {
      const held = document.activeElement;
      const lost = !held || held === document.body || (held instanceof HTMLButtonElement && held.disabled && sectionElement.contains(held));
      if (lost) sectionElement.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [currentIndex, active, sectionElement, commitFile, commits.commit?.sha]);

  // ─── The open file ─────────────────────────────────────────────────────────
  const selectedEntry = selection ? repos.find((repo) => repo.repoName === selection.repoName)?.files.find((file) => file.file === selection.file) : undefined;
  const versionOf = useCallback((open: RepoFile) => {
    const entry = repos.find((repo) => repo.repoName === open.repoName)?.files.find((file) => file.file === open.file);
    return entry ? [entry.type, entry.additions, entry.deletions, entry.size, entry.mtimeMs].join(':') : '';
  }, [repos]);

  /** A definition jump or a symbol: the repository and path are known, so it opens directly. */
  const openDefinition = (repoName: string, filePath: string, line?: number) => {
    const repo = repos.find((entry) => entry.repoName === repoName);
    if (!repo) {
      showToast?.(`${repoName}/${filePath} is not in this workspace.`, 'info');
      return;
    }
    openFile({ repoName, repoPath: repo.repoPath, file: filePath }, { line, pinned: true });
  };

  // ─── Commit, finish, sync ──────────────────────────────────────────────────
  const gitChanged = () => {
    void props.fetchGitChanges(workspace);
    setRevision((value) => value + 1);
  };
  const changedFiles = listedMode === 'changes' ? totalFiles : undefined;

  // ─── Sidebar ───────────────────────────────────────────────────────────────
  const setTreeWidthPx = useCallback((value: number) => {
    const width = Math.round(Math.min(TREE_MAX_PX, Math.max(TREE_MIN_PX, value)));
    setTreeWidth(width);
    try { localStorage.setItem(TREE_WIDTH_KEY, String(width)); } catch { /* Width is only a preference. */ }
  }, []);

  const startTreeDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const startX = event.clientX;
    const startWidth = treeWidth;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    setDraggingTree(true);
    const onMove = (move: PointerEvent) => setTreeWidthPx(startWidth + (move.clientX - startX));
    const onUp = (up: PointerEvent) => {
      setDraggingTree(false);
      if (target.hasPointerCapture(up.pointerId)) target.releasePointerCapture(up.pointerId);
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  };

  const changeQuery = (value: string) => {
    // Folders closed while filtering belong to that filter; a new one starts with every match open.
    if (value.trim() !== query.trim()) setSearchClosedFolders({});
    setQuery(value);
  };

  const expandAll = () => {
    setCollapsedRepos({});
    if (searching) { setSearchClosedFolders({}); return; }
    setToggledFolders((previous) => {
      const next = { ...previous };
      for (const { repo, folders } of trees) next[`${mode}\0${repo.repoName}`] = mode === 'changes' ? new Set() : new Set(folders);
      return next;
    });
  };

  const collapseAll = () => {
    if (searching) {
      setSearchClosedFolders(Object.fromEntries(trees.map(({ repo, folders }) => [repo.repoName, new Set(folders)])));
      return;
    }
    setToggledFolders((previous) => {
      const next = { ...previous };
      for (const { repo, folders } of trees) next[`${mode}\0${repo.repoName}`] = mode === 'changes' ? new Set(folders) : new Set();
      return next;
    });
  };

  // Alt+Arrow steps through files; bare j/k stay with the diff viewer's hunks. Stands down in fields, menus, dialogs and find boxes.
  usePaneHotkey((event) => {
    if (!event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const target = event.target instanceof Element ? event.target : null;
    // The chat sits beside Review now: Alt+Arrow typed in its terminal is the shell's, not a step to the next file.
    if (target?.closest('.xterm')) return;
    if (target?.closest('.find-widget, [role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="menu-popup"]')) return;
    if (target && !target.closest('.xterm, .monaco-editor') && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (visibleMatch('[role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="menu-popup"], .find-widget.visible')) return;
    event.preventDefault();
    if (commitsOpen) stepCommitFile(event.key === 'ArrowDown' ? 1 : -1);
    else step(event.key === 'ArrowDown' ? 1 : -1);
  }, { respectTerminal: false, enabled: active });

  // [ and ] go to the previous and next file, as in the Board's reader. Stand down while typing, in menus/dialogs, and in the editor.
  usePaneHotkey((event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || (event.key !== '[' && event.key !== ']')) return;
    if (event.target instanceof Element && event.target.closest('.monaco-editor, .find-widget, [role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="menu-popup"]')) return;
    if (visibleMatch('[role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="menu-popup"], .find-widget.visible')) return;
    event.preventDefault();
    // In Commits, [ and ] move between the commits in the list; in Changes and Files, between files.
    if (commitsOpen) stepCommit(event.key === ']' ? 1 : -1);
    else step(event.key === ']' ? 1 : -1);
  }, { respectTerminal: true, enabled: active });

  // / filters the tree (showing it first if it is hidden); Escape clears the filter.
  usePaneHotkey((event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '/') {
      if (commitsOpen) return;
      event.preventDefault();
      if (narrow) setDrawerOpen(true);
      else setTreeHidden(false);
      requestAnimationFrame(() => { filterInput.current?.focus(); filterInput.current?.select(); });
    } else if (event.key === 'Escape' && !commitsOpen && query) {
      event.preventDefault();
      changeQuery('');
    } else if (event.key === 'Escape' && drawerOpen) {
      event.preventDefault();
      closeDrawer('toggle');
    }
  }, { respectTerminal: true, enabled: active });

  // Narrow (beside the chat in a small window): the code takes the width and the tree opens over it.
  const mainView = commitsOpen ? 'commits' : commit.open ? 'commit' : finishOpen ? 'finish' : 'file';
  const treeAsDrawer = narrow && (selection !== null || mainView !== 'file');
  const treeVisible = narrow ? !treeAsDrawer || drawerOpen : !treeHidden;
  const toggleTree = () => {
    if (narrow) {
      if (drawerOpen) closeDrawer('toggle');
      else setDrawerOpen(true);
    } else {
      setTreeHidden((hidden) => !hidden);
    }
  };

  useLayoutEffect(() => {
    const wasOpen = prevDrawerOpenRef.current;
    prevDrawerOpenRef.current = drawerOpen;
    if (!wasOpen || drawerOpen || !active || !sectionElement) return;
    if (drawerCloseFocusRef.current === 'toggle') {
      drawerCloseFocusRef.current = null;
      drawerToggleRef.current?.focus({ preventScroll: true });
      return;
    }
    if (document.activeElement === null || document.activeElement === document.body) {
      sectionElement.focus({ preventScroll: true });
    }
  }, [drawerOpen, active, sectionElement]);
  const iconButton = 'size-7 p-0';
  // Side by side where the code has 760 px or more, inline (with wrapped lines) below; the viewer's own button wins.
  const codeWidth = width - (treeVisible && !treeAsDrawer && !narrow ? treeWidth + 6 : 0);
  const autoViewMode: DiffViewMode = codeWidth >= 760 ? 'side-by-side' : 'unified';
  const viewMode = userViewMode ?? autoViewMode;

  const tree = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-2 pt-2">
        <div className="relative flex min-w-0 flex-1 items-center">
          <Search className="pointer-events-none absolute left-2 size-3 text-muted-foreground" aria-hidden="true" />
          <input
            ref={filterInput}
            type="search"
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                changeQuery('');
                event.currentTarget.blur();
              }
            }}
            placeholder="Filter files (/)"
            aria-label="Filter files"
            className="h-7 w-full rounded border border-border bg-background pl-6 pr-6 text-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button type="button" aria-label="Clear the filter" title="Clear the filter (Esc)" className="absolute right-1 rounded p-0.5 text-muted-foreground hover:text-foreground"
              onClick={() => { changeQuery(''); filterInput.current?.focus(); }}>
              <X className="size-3" />
            </button>
          )}
        </div>
        <Button size="xs" variant="ghost" className={iconButton} aria-label="Expand all folders" title="Expand all folders" onClick={expandAll}><ChevronsUpDown className="size-3.5" /></Button>
        <Button size="xs" variant="ghost" className={iconButton} aria-label="Collapse all folders" title="Collapse all folders" onClick={collapseAll}><ChevronsDownUp className="size-3.5" /></Button>
      </div>
      <p className="shrink-0 px-2.5 pb-1 pt-1 text-xs text-muted-foreground">
        <span data-testid="search-match-count">{searching ? `${matchingFiles} of ${totalFiles} files match` : mode === 'changes' ? totalLine(totalFiles) : `${totalFiles} file${totalFiles === 1 ? '' : 's'}`}</span>
        {!searching && mode === 'changes' && plusMinusText(totals.additions, totals.deletions) && <span data-testid="change-totals" className="font-mono tabular-nums"> · {plusMinusText(totals.additions, totals.deletions)}</span>}
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1 pb-2 [scrollbar-gutter:stable]">
        {listedMode !== mode && !listError && (
          <p role="status" className="flex items-center gap-1.5 p-2 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" aria-hidden="true" />Listing {mode === 'files' ? 'all files' : 'changes'}…</p>
        )}
        {listedMode === mode && trees.map(({ repo, files, root, folders }) => {
          if (searching && files.length === 0) return null;
          const collapsed = !searching && Boolean(collapsedRepos[repo.repoName]);
          return (
            <div key={repo.repoName}>
              {repos.length > 1 && (
                <button type="button" aria-expanded={!collapsed}
                  className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={() => setCollapsedRepos((previous) => ({ ...previous, [repo.repoName]: !collapsed }))}>
                  <ChevronRight aria-hidden="true" className={cn('size-3 shrink-0 transition-transform', !collapsed && 'rotate-90')} />
                  <span className="truncate">{repo.repoName}</span>
                  <span className="ml-auto shrink-0 font-normal tabular-nums">{files.length}</span>
                </button>
              )}
              {!collapsed && (repo.error ? (
                <p role="alert" className="px-2 text-xs text-destructive">{repo.error}</p>
              ) : (
                <FileTree
                  label={`${repo.repoName} ${mode === 'changes' ? 'changed files' : 'files'}`}
                  files={files}
                  root={root}
                  selectedPath={selection?.repoName === repo.repoName ? selection.file : undefined}
                  revealPath={selection?.repoName === repo.repoName ? selection.file : undefined}
                  revealKey={selection?.jump}
                  expandedPaths={expandedFor(repo.repoName, folders)}
                  onExpandedPathsChange={(expanded) => setExpandedFor(repo.repoName, folders, expanded)}
                  onActivateFile={(file) => openFile({ repoName: repo.repoName, repoPath: repo.repoPath, file: file.file })}
                  renderFile={(file) => {
                    const glyph = fileTypeGlyph(file.file);
                    const Glyph = glyph.icon;
                    const unlisted = file.type === OPENED_UNLISTED;
                    const changed = file.type !== 'unchanged' && !unlisted;
                    return (
                      <span className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 py-1" title={`${file.file}${unlisted ? ' · opened here, ignored by git or not listed yet' : changed ? ` · ${file.type}` : ''}`}>
                        <Glyph className={cn('size-3.5 shrink-0', glyph.className)} aria-hidden="true" />
                        <span className={cn('truncate', file.type === 'deleted' && 'line-through opacity-70')}>{file.file.split('/').at(-1)}</span>
                        <span className="sr-only">{glyph.label}{unlisted ? ', opened here, ignored by git or not listed yet' : changed ? `, ${file.type}` : ''}</span>
                        {unlisted && <span aria-hidden="true" title="Ignored by git" className="ml-auto shrink-0 font-mono text-[10px] font-semibold text-muted-foreground">I</span>}
                        {changed && plusMinusText(file.additions, file.deletions) && (
                          <span className="ml-auto shrink-0 font-mono text-xs tabular-nums text-muted-foreground" title={`${file.additions ?? 0} added, ${file.deletions ?? 0} removed`}>
                            {plusMinusText(file.additions, file.deletions)}
                          </span>
                        )}
                        {changed && (
                          <span aria-hidden="true" title={file.type} className={cn('shrink-0 font-mono text-[10px] font-semibold', !plusMinusText(file.additions, file.deletions) && 'ml-auto',
                            file.type === 'added' || file.type === 'untracked' ? 'text-emerald-500'
                              : file.type === 'deleted' ? 'text-destructive'
                                : file.type === 'renamed' ? 'text-sky-400' : 'text-amber-500')}>
                            {file.type === 'added' || file.type === 'untracked' ? 'A' : file.type === 'deleted' ? 'D' : file.type === 'renamed' ? 'R' : 'M'}
                          </span>
                        )}
                      </span>
                    );
                  }}
                />
              ))}
            </div>
          );
        })}
        {listedMode === mode && searching && matchingFiles === 0 && (
          <div className="space-y-2 p-3 text-center text-xs text-muted-foreground">
            <p>No file matches &ldquo;{deferredQuery}&rdquo;{mode === 'changes' ? ' among the changes' : ''}.</p>
            {mode === 'changes' && <Button size="xs" variant="outline" onClick={() => setMode('files')}>Search all files</Button>}
          </div>
        )}
        {!searching && listedMode === mode && !loading && !listError && totalFiles === 0 && (
          <div className="space-y-2 p-3 text-center text-xs text-muted-foreground">
            <p>{mode === 'changes' ? 'No uncommitted changes.' : 'No files in these repositories.'}</p>
            {mode === 'changes' && <Button size="xs" variant="outline" onClick={() => setMode('files')}>Browse all files</Button>}
          </div>
        )}
      </div>
    </div>
  );

  const fontControls = (
    <>
      <Button size="xs" variant="ghost" className="size-6 p-0" disabled={codeFontSize <= MIN_CODE_FONT_SIZE} aria-label="Smaller code" title="Smaller code" onClick={() => setCodeFontSize((s) => stepCodeFontSize(s, -1))}>
        <ZoomOut className="size-3.5" />
      </Button>
      <Button size="xs" variant="ghost" className="size-6 p-0" disabled={codeFontSize >= MAX_CODE_FONT_SIZE} aria-label="Larger code" title="Larger code" onClick={() => setCodeFontSize((s) => stepCodeFontSize(s, 1))}>
        <ZoomIn className="size-3.5" />
      </Button>
    </>
  );
  const sideTree = commitsOpen ? (
    <CommitsList
      groups={commitGroups}
      commit={commits.commit}
      expanded={expandedCommit}
      file={commitFile}
      revealCommitSeq={revealCommitSeq}
      expandedDetail={expandedDetail}
      prsUnavailable={prsUnavailable}
              recentPending={recentQuery.isPending}
      incomingReport={incomingReport}
      notes={commitNotes}
      checkingIncoming={refreshingIncoming || incomingQuery.checking}
      onCheckIncoming={handleCheckIncoming}
      returnTo={props.returnTo}
      onSelectCommit={handleSelectCommit}
      onSelectFile={handleSelectFile}
      onTreeStateChange={handleTreeStateChange}
    />
  ) : tree;
  const fileName = selection?.file.split('/').at(-1) ?? '';
  const fileFolder = selection ? selection.file.slice(0, selection.file.length - fileName.length) : '';
  // One scope feeds the tree, the tabs, the line above the open file and the count of repositories.
  const scope = useMemo(() => buildRepoScope(repos, liveRepositories), [repos, liveRepositories]);
  const labels = useMemo(() => tabLabels(tabs), [tabs]);
  const repoParts = selection ? repoLineParts(selection.file, scope.find((repo) => repo.name === selection.repoName), selection.repoName) : { head: '', branch: '', tail: '' };
  const selectionUnchanged = selection ? isUnchangedFile(selectedEntry?.type, diffTexts[fileKey(selection.repoName, selection.file)]) === true : false;
  useEffect(() => {
    if (!focusShownFile.current || !selection) return undefined;
    focusShownFile.current = false;
    const frame = requestAnimationFrame(() => {
      const pane = sectionElement?.querySelector<HTMLElement>('[data-open-file][data-visible="true"]');
      (pane?.querySelector<HTMLElement>('.monaco-editor textarea') ?? pane)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [selection, sectionElement]);
  // Back, with an unchanged file open that came from another file: close it and return there, rather than leaving Review.
  const backStepRef = useRef<() => boolean>(() => false);
  const onBackToChange = props.onBackToChange;
  const reportedBack = useRef(false);
  useLayoutEffect(() => {
    const originOf = () => {
      if (!selection || !selectionUnchanged || mainView !== 'file') return null;
      const origin = cameFrom.current.get(fileKey(selection.repoName, selection.file));
      // Only a diff is a place to go back to: a file opened from another file you were only reading leaves Review as Back always did
      const from = origin ? tabs.find((entry) => fileKey(entry.repoName, entry.file) === origin) : undefined;
      const fromEntry = from ? repos.find((repo) => repo.repoName === from.repoName)?.files.find((file) => file.file === from.file) : undefined;
      return origin && from && !isUnchangedFile(fromEntry?.type, diffTexts[origin]) ? origin : null;
    };
    backStepRef.current = () => {
      if (!selection || !originOf()) return false;
      closeTab(selection);
      return true;
    };
    const backs = originOf() !== null;
    if (backs !== reportedBack.current) { reportedBack.current = backs; onBackToChange?.(backs); }
  });
  const registerBackStep = props.registerBackStep;
  useEffect(() => {
    registerBackStep?.(() => backStepRef.current());
    return () => registerBackStep?.(null);
  }, [registerBackStep]);
  const canReadRendered = selectedEntry && selectedEntry.type !== 'deleted' && selectedEntry.type !== 'unchanged'
    && inferKindFromPath(selectedEntry.file) === 'markdown';

  const noticeEl = notice ? <ReferenceNotice notice={notice} editorLabel={editorLabel}
            onChoose={(candidate) => { if (notice.kind === 'ambiguous') { setNotice(null); openReferenceTarget(workspace, candidate, notice.line, notice.opener, navigate); } }}
            onSearch={(text) => { setMode('files'); if (narrow) setDrawerOpen(true); else setTreeHidden(false); changeQuery(text); }}
            onOpenInEditor={(path) => openInVsCodeAtLine('', path, notice.line ?? 1, 1, defaultEditor)}
            onDismiss={() => { invalidateReferenceIntent(); setNotice(null); }} /> : null;
  return (
    <section ref={setSectionElement} tabIndex={-1} aria-label="Workspace code" className="flex h-full min-h-0 min-w-0 flex-col bg-background outline-hidden">
      <div
        role="toolbar"
        aria-label="Review"
        className="flex min-h-12 min-w-0 shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b border-border bg-card px-1.5 py-1 @[34rem]:gap-x-2 @[34rem]:px-3 @[30rem]:px-2 select-none"
      >
        {props.backAction}
        {props.breadcrumb}
        <Button ref={drawerToggleRef} size="icon-sm" variant={treeVisible ? 'secondary' : 'ghost'} className={cn(iconButton, 'shrink-0')} aria-label={treeVisible ? 'Hide the file tree' : 'Show the file tree'} aria-expanded={treeVisible}
          title={treeVisible ? 'Hide the file tree' : 'Show the file tree'} onClick={toggleTree}>
          <FolderTree className={cn('size-3.5', treeVisible && 'text-foreground')} />
        </Button>
        <div role="group" aria-label="Show" className="inline-flex h-8 shrink-0 items-center rounded-md bg-muted/60 p-0.5">
          <button type="button" aria-pressed={!commitsOpen && mode === 'changes'} onClick={() => switchMode('changes')}
            className={cn('inline-flex h-7 items-center gap-1 whitespace-nowrap rounded px-1 @[36rem]:px-2 text-xs', !commitsOpen && mode === 'changes' ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}>
            Not committed{changedFiles !== undefined && changedFiles > 0 ? <span className="hidden @[36rem]:inline tabular-nums text-muted-foreground">{changedFiles}</span> : null}
          </button>
          <button type="button" aria-pressed={commitsOpen} onClick={showCommits}
            className={cn('inline-flex h-7 items-center whitespace-nowrap rounded px-1 @[36rem]:px-2 text-xs', commitsOpen ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}>
            Commits
          </button>
          <button type="button" aria-pressed={!commitsOpen && mode === 'files'} onClick={() => switchMode('files')}
            className={cn('inline-flex h-7 items-center whitespace-nowrap rounded px-1 @[36rem]:px-2 text-xs', !commitsOpen && mode === 'files' ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}>
            Repo files
          </button>
        </div>
        {loading && <Loader2 className="hidden @[36rem]:block size-3 shrink-0 animate-spin text-muted-foreground" aria-label="Refreshing" />}
        <div role="group" aria-label="Actions" className="ml-auto flex shrink-0 items-center gap-1">
          {!commitsOpen && (<>
          <Button size="sm" variant={mainView === 'commit' ? 'secondary' : 'outline'} disabled={changedFiles === 0} aria-pressed={mainView === 'commit'}
            aria-label="Review & commit" title="Review the changes and commit them" className="px-2 @[34rem]:px-2.5" {...activation}
            onClick={() => toggleForm('commit')}>
            {/* In a very narrow pane the button is its icon (the name and tooltip stay), so the bar keeps one row */}
            <GitCommitHorizontal className="block @[30rem]:hidden @[40rem]:block size-3.5" /><span className="hidden @[30rem]:inline">{compactToolbar ? 'Commit' : 'Review & commit'}</span>
          </Button>
          {!compactToolbar && (
            <Button size="sm" variant={mainView === 'finish' ? 'secondary' : 'ghost'} aria-pressed={mainView === 'finish'} {...activation}
              onClick={() => toggleForm('finish')}>
              Finish…
            </Button>
          )}
          <Menu>
            <MenuTrigger className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="More code actions" title="More code actions">
              <MoreHorizontal className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end" className="w-60">
              {compactToolbar && (
                <MenuItem onClick={() => toggleForm('finish')}><Flag />Finish…</MenuItem>
              )}
              <MenuItem onClick={() => setRevision((value) => value + 1)}><RefreshCw />Refresh now</MenuItem>
              <MenuItem disabled={allSymbols.length === 0} onClick={() => setSymbolsOpen((value) => !value)}>
                <ListTree />Find a symbol in the changes{allSymbols.length ? ` (${allSymbols.length})` : ''}
              </MenuItem>
              {ws.mode !== 'in-place' && (
                <>
                  <MenuSeparator />
                  <MenuItem disabled={props.syncLoading} onClick={() => void props.handleSyncAll(workspace)}><ArrowDownUp />Sync with the base branches</MenuItem>
                </>
              )}
            </MenuPopup>
          </Menu>
          </>)}
          {props.panelActions && <span aria-hidden="true" className="mx-0.5 hidden h-4 w-px bg-border @[32rem]:block" />}
          {props.panelActions}
        </div>
      </div>

      {listError && (
        <p role="alert" className="shrink-0 border-b border-border px-3 py-2 text-xs text-destructive">
          {listError} <button type="button" className="underline" onClick={() => setRevision((value) => value + 1)}>Retry</button>
        </p>
      )}

      {/* With only the list on screen (a narrow panel, nothing open) the notice about a path being looked for sits above the list. */}
      {narrow && !treeAsDrawer && noticeEl}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {treeVisible && !treeAsDrawer && (
          <>
            <aside aria-label="Files" className={cn('flex min-h-0 flex-col bg-muted/10', narrow ? 'min-w-0 flex-1' : 'shrink-0 border-r border-border')} style={narrow ? undefined : { width: treeWidth }}>
              {sideTree}
            </aside>
            {!narrow && (
              <div
                role="separator" aria-label="Resize the file tree" aria-orientation="vertical" tabIndex={0}
                aria-valuenow={treeWidth} aria-valuemin={TREE_MIN_PX} aria-valuemax={TREE_MAX_PX}
                title="Drag to resize the file tree; double-click to reset"
                onPointerDown={startTreeDrag}
                onDoubleClick={() => setTreeWidthPx(TREE_DEFAULT_PX)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft') { event.preventDefault(); setTreeWidthPx(treeWidth - 16); }
                  if (event.key === 'ArrowRight') { event.preventDefault(); setTreeWidthPx(treeWidth + 16); }
                }}
                className={cn('w-1.5 shrink-0 cursor-col-resize touch-none select-none transition-colors',
                  draggingTree ? 'bg-primary/60' : 'hover:bg-primary/40 focus-visible:bg-primary/50')}
              />
            )}
          </>
        )}
        {treeAsDrawer && drawerOpen && (
          <>
            <button type="button" aria-label="Close the file tree" className="absolute inset-0 z-20 bg-background/40 backdrop-blur-[1px]" onClick={() => closeDrawer('toggle')} />
            <aside aria-label="Files" className="absolute inset-y-0 left-0 z-30 flex w-[min(320px,88%)] flex-col border-r border-border bg-background shadow-2xl">
              {sideTree}
            </aside>
          </>
        )}

        {!(narrow && !treeAsDrawer) && (
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {noticeEl}
          {props.syncResults && ws.mode !== 'in-place' && (
            <ResultBanner title="Sync results" onDismiss={() => props.setSyncResults(null)}
              rows={props.syncResults.map((result) => ({ key: result.repoName, ok: result.success, text: result.success ? `Synced (${result.message})` : `Conflict: ${result.message}` }))} />
          )}
          {commit.results && (
            <ResultBanner title="Commit results" onDismiss={() => patchCommit({ results: null })}
              rows={commit.results.map((result) => ({
                key: result.repoName, ok: result.success,
                text: result.committed
                  ? `Committed ${result.filesChanged} file(s) (${result.commitHash ? result.commitHash.slice(0, 7) : 'no hash'}) on ${result.branch}${result.pushed ? ', pushed' : ', not pushed'}`
                  : `Error: ${result.message}`,
              }))} />
          )}
          {symbolsOpen && allSymbols.length > 0 && (
            <div className="max-h-[45%] shrink-0 overflow-auto border-b border-border p-2">
              <ChangesetSymbolNavigator
                symbols={allSymbols}
                activeFilePath={selection?.file}
                editorLabel={editorLabel}
                onSelectSymbol={(symbol: ChangesetSymbol) => { setSymbolsOpen(false); openDefinition(symbol.repoName, symbol.filePath, symbol.lineNumber); }}
                onOpenInVsCode={(symbol: ChangesetSymbol) => {
                  const repoPath = symbol.repoPath || repos.find((repo) => repo.repoName === symbol.repoName)?.repoPath || '';
                  openInVsCodeAtLine(repoPath, symbol.filePath, symbol.lineNumber, symbol.column, defaultEditor);
                }}
                onClose={() => setSymbolsOpen(false)}
              />
            </div>
          )}

          {!commitsOpen && (tabs.length > 0 || scope.length > 1) && (
            <div data-testid="review-tabs" className="flex shrink-0 items-stretch border-b border-border bg-muted/20">
              <div role="group" aria-label="Open files" className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none]">
                {tabs.map((tab, index) => {
                  const current = sameFile(tab, selection) && mainView === 'file';
                  const label = labels[index]!;
                  return (
                    <div key={fileKey(tab.repoName, tab.file)} data-open-tab={tab.file} data-open-tab-repo={tab.repoName}
                      className={cn('relative flex shrink-0 items-stretch border-r border-border', current ? 'bg-background' : 'hover:bg-accent/50')}>
                      {current && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-primary" />}
                      <button type="button" aria-current={current ? 'true' : undefined} title={label.title}
                        className="flex min-h-10 max-w-44 min-w-0 flex-col items-start justify-center px-2.5 py-1 text-left outline-none focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => openFile(tab)}>
                        <span className="max-w-full truncate text-xs leading-4 text-muted-foreground">{label.repo}</span>
                        <span className={cn('max-w-full truncate text-xs leading-4', current ? 'font-medium text-foreground' : 'text-foreground/80')}>{label.name}</span>
                      </button>
                      <button type="button" aria-label={`Close ${label.name} from ${label.repo}`} title="Close this tab"
                        className="my-auto mr-1 grid size-6 shrink-0 place-items-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => closeTab(tab)}>
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
              {scope.length > 1 && (
                <button type="button" data-testid="review-repo-count" aria-expanded={reposOpen} aria-controls="review-repos"
                  className="shrink-0 border-l border-border px-2.5 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setReposOpen((value) => !value)}>
                  {repoCountText(scope.length)}
                </button>
              )}
            </div>
          )}
          {!commitsOpen && reposOpen && scope.length > 1 && (
            <ul id="review-repos" aria-label="Repositories shown" className="shrink-0 space-y-0.5 border-b border-border bg-muted/10 px-3 py-1.5 text-xs">
              {scope.map((repo) => <li key={repo.name} className="truncate" title={repoDescription(repo)}><span className="font-medium text-foreground">{repo.name}</span><span className="text-muted-foreground">{repoDescription(repo).slice(repo.name.length)}</span></li>)}
            </ul>
          )}
          {mainView === 'commits' ? (
            <CommitsMain
              // A commit asked for again (the card, a marker) opens fresh, at its top: Review stays mounted while closed, so it would keep the old place
              key={revealCommitSeq}
              workspace={workspace}
              commit={commits.commit}
              detail={commitDetail}
              incomingMeta={openIncomingMeta}
              commitMeta={openCommitMeta}
              commitSteps={openCommitItem?.steps}
              file={commitFile}
              ordered={commitFiles}
              hasNextCommit={hasNextCommit}
              onOpenFile={chooseCommitFile}
              onSelectCommitView={() => setCommitFile(null)}
              onNextCommit={() => stepCommit(1)}
              onStepFile={stepCommitFile}
              onOpenStep={props.onOpenStep}
              viewMode={viewMode}
              onToggleViewMode={() => setUserViewMode(viewMode === 'side-by-side' ? 'unified' : 'side-by-side')}
              fontControls={fontControls}
              showToast={showToast}
              recentPending={recentQuery.isPending}
              focusTargetRequest={focusMainRequest}
            />
          ) : mainView === 'commit' ? (
            <div className="min-h-0 flex-1 overflow-auto p-3" onPointerDownCapture={supersedeReference} onKeyDownCapture={supersedeReference} onInputCapture={supersedeReference}>
              <CommitReviewPanel ws={ws} message={commit.message} setMessage={(message) => patchCommit({ message })}
                onClose={() => patchCommit({ open: false })}
                onCompleted={(results) => patchCommit({ results, open: false, excluded: new Set(), message: '' })}
                excluded={commit.excluded as Set<string>} onExcludedChange={(excluded) => patchCommit({ excluded })} push={commit.push} onPushChange={(push) => patchCommit({ push })}
                onGitChanged={gitChanged} />
            </div>
          ) : mainView === 'finish' ? (
            <div className="min-h-0 flex-1 overflow-auto p-3" onPointerDownCapture={supersedeReference} onKeyDownCapture={supersedeReference} onInputCapture={supersedeReference}>
              <FinishPanel ws={ws} onClose={() => setFinishOpen(false)} onGitChanged={gitChanged} />
            </div>
          ) : null}
          {/* The open files stay mounted, one over another, whatever the main view: going back to one finds its place as it was left. */}
          <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', mainView !== 'file' && 'invisible absolute inset-0 pointer-events-none')} inert={mainView !== 'file' ? true : undefined}>
            {!selection ? (
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground">
                <FileCode className="size-8 opacity-35" aria-hidden="true" />
                <p className="text-xs">Choose a file to see its code and what changed.</p>
                <p className="text-xs">Paths in the chat open here. <kbd className="font-mono">Alt+↓</kbd> steps through files, <kbd className="font-mono">/</kbd> filters them.</p>
              </div>
            ) : (
              <>
              {/* Which file, in which repository, going to which branch, in which worktree: one line, from the same scope as the tree and the tabs. */}
              <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border/60 px-2.5">
                {/* The file, the repository and "worktree" are never cut; the branch name is the part that gives way, its whole name in the tooltip. */}
                <span data-testid="review-repo-line" className="flex min-w-0 flex-1 whitespace-pre text-xs">
                  <span className="shrink-0 font-medium text-foreground">{fileName}</span>
                  <span className={cn('text-muted-foreground', repoParts.branch ? 'shrink-0' : 'min-w-0 truncate')}>{repoParts.head.slice(fileName.length)}</span>
                  {repoParts.branch && <span className="min-w-0 truncate text-muted-foreground" title={repoParts.branch}>{repoParts.branch}</span>}
                  {repoParts.tail && <span className="shrink-0 text-muted-foreground">{repoParts.tail}</span>}
                </span>
                {selectionUnchanged && (
                  <span data-testid="review-not-changed" title="No uncommitted change in this file. It is open to read." className="shrink-0 rounded border border-border px-1.5 text-xs text-muted-foreground">Not changed</span>
                )}
              </div>
              <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border pl-2.5 pr-1">
                <p className="min-w-0 flex-1 truncate text-xs" title={`${selection.repoName}/${selection.file}`}>
                  <span className="text-muted-foreground">{repos.length > 1 ? `${selection.repoName}/` : ''}{fileFolder}</span>
                  <span className="font-medium text-foreground">{fileName}</span>
                  {selection.line ? <span className="text-muted-foreground">:{selection.line}</span> : null}
                </p>
                {ordered.length > 1 && (
                  <div className="flex shrink-0 items-center">
                    <Button size="xs" variant="ghost" className="size-6 p-0" disabled={currentIndex === 0} aria-label="Previous file" aria-keyshortcuts="Alt+ArrowUp" title="Previous file (Alt+↑)" onClick={() => step(-1)}>
                      <ChevronLeft className="size-3.5" />
                    </Button>
                    <span className="min-w-10 text-center text-xs tabular-nums text-muted-foreground">{currentIndex >= 0 ? currentIndex + 1 : '–'} / {ordered.length}</span>
                    <Button size="xs" variant="ghost" className="size-6 p-0" disabled={currentIndex === ordered.length - 1} aria-label="Next file" aria-keyshortcuts="Alt+ArrowDown" title="Next file (Alt+↓)" onClick={() => step(1)}>
                      <ChevronRight className="size-3.5" />
                    </Button>
                  </div>
                )}
                {canReadRendered && (
                  <Button size="xs" variant="ghost" className="h-6 shrink-0 whitespace-nowrap text-xs" onClick={(event) => {
                    openReferenceTarget(workspace, {
                      file: selection.file,
                      viewer: 'reader',
                      origin: { kind: 'repository', repoName: selection.repoName, repoPath: selection.repoPath },
                    }, undefined, event.currentTarget, parseWorkspacePath(pathname)?.section === 'board' ? undefined : navigate);
                  }}>
                    Read rendered
                  </Button>
                )}
                <div className="flex shrink-0 items-center gap-0.5">{fontControls}</div>
                <Button size="xs" variant="ghost" className="size-6 p-0" title={`Open in ${editorLabel}`} aria-label={`Open in ${editorLabel}`}
                  onClick={() => openInVsCodeAtLine(selection.repoPath, selection.file, selection.line ?? 1, 1, defaultEditor)}>
                  <ExternalLink className="size-3.5" />
                </Button>
              </div>
              </>
            )}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
              {tabs.map((tab) => (
                <OpenFilePane
                  key={JSON.stringify([draftWorkspace, tab.repoPath, tab.repoName, tab.file])}
                  base={base}
                  workspace={workspace}
                  draftWorkspace={draftWorkspace}
                  legacyDraftWorkspace={legacyDraftWorkspace}
                  file={tab}
                  visible={sameFile(tab, selection) && mainView === 'file'}
                  active={active}
                  version={versionOf(tab)}
                  defaultEditor={defaultEditor}
                  viewMode={viewMode}
                  onToggleViewMode={() => setUserViewMode(viewMode === 'side-by-side' ? 'unified' : 'side-by-side')}
                  onNextFile={currentIndex >= 0 && currentIndex < ordered.length - 1 ? () => step(1) : undefined}
                  onPrevFile={currentIndex > 0 ? () => step(-1) : undefined}
                  onOpenDefinition={openDefinition}
                  onAskAI={props.onAskAI}
                  onAskInCLI={props.onAskInCLI}
                  showToast={showToast}
                  onDiff={reportDiff}
                  onRetry={() => setRevision((value) => value + 1)}
                />
              ))}
            </div>
          </div>
        </div>
        )}
      </div>
    </section>
  );
}

function ResultBanner({ title, rows, onDismiss }: { title: string; rows: { key: string; ok: boolean; text: string }[]; onDismiss: () => void }) {
  return (
    <div role="status" className="shrink-0 border-b border-border bg-muted/20 px-3 py-2 text-xs">
      <div className="mb-1 flex items-center justify-between">
        <span className="font-semibold">{title}</span>
        <button type="button" className="text-[11px] text-muted-foreground hover:text-foreground" onClick={onDismiss}>Dismiss</button>
      </div>
      <ul className="space-y-0.5 font-mono text-[11px]">
        {rows.map((row) => (
          <li key={row.key} className="flex justify-between gap-2">
            <span className="font-semibold">{row.key}</span>
            <span className={row.ok ? 'text-success-foreground' : 'text-destructive-foreground'}>{row.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReferenceNotice({ notice, editorLabel, onChoose, onSearch, onOpenInEditor, onDismiss }: {
  notice: Notice;
  editorLabel: string;
  onChoose: (candidate: ReferenceTarget) => void;
  onSearch: (text: string) => void;
  onOpenInEditor: (absolutePath: string) => void;
  onDismiss: () => void;
}) {
  const name = notice.path.split('/').filter(Boolean).at(-1) ?? notice.path;
  const shown = `${notice.path}${notice.line ? `:${notice.line}` : ''}`;
  return (
    <div role={notice.kind === 'locating' ? 'status' : 'alert'} data-testid="code-reference-notice" className="shrink-0 border-b border-border bg-muted/30 px-3 py-2 text-xs">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 space-y-1.5">
          {notice.kind === 'locating' && (
            <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="size-3 animate-spin" aria-hidden="true" />Looking for <code className="font-mono text-foreground">{shown}</code>…</p>
          )}
          {notice.kind === 'ambiguous' && (
            <>
              <p><code className="font-mono">{shown}</code> matches {notice.candidates.length}{notice.truncated ? ' or more' : ''} files. Choose one:</p>
              <ul className="space-y-0.5">
                {notice.candidates.map((candidate) => (
                  <li key={`${candidate.origin.kind}/${candidate.origin.kind === 'repository' ? candidate.origin.repoPath : candidate.origin.workspacePath}/${candidate.file}`}>
                    <button type="button" className="w-full truncate rounded px-1.5 py-0.5 text-left font-mono hover:bg-accent" onClick={() => onChoose(candidate)}>
                      <span className="text-muted-foreground">{candidate.origin.kind === 'workspace' ? 'Workspace' : candidate.origin.repoName}/</span>{candidate.file}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {notice.kind === 'not-found' && (
            <>
              <p>
                <code className="font-mono">{shown}</code>{' '}
                {notice.reason === 'directory' ? 'is a folder, not a file.'
                  : notice.reason === 'outside-roots' ? "is outside this workspace and its repositories."
                    : notice.reason === 'error' ? `could not be looked up: ${notice.message ?? 'unknown error'}.`
                      : "is not a file in this workspace or its repositories."}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {notice.reason === 'outside-roots' && notice.absolutePath
                  ? <Button size="xs" variant="outline" onClick={() => onOpenInEditor(notice.absolutePath!)}><ExternalLink className="size-3" />Open in {editorLabel}</Button>
                  : <Button size="xs" variant="outline" onClick={() => onSearch(notice.reason === 'directory' ? notice.path : name)}><Search className="size-3" />Find &ldquo;{notice.reason === 'directory' ? notice.path : name}&rdquo; in Files</Button>}
              </div>
            </>
          )}
        </div>
        {notice.kind !== 'locating' && (
          <button type="button" aria-label="Dismiss" className="rounded p-0.5 text-muted-foreground hover:text-foreground" onClick={onDismiss}><X className="size-3" /></button>
        )}
      </div>
    </div>
  );
}

