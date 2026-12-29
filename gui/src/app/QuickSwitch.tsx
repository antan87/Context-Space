import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, FileText, FolderGit2, Search, X } from 'lucide-react';
import { ARTIFACTS_LABEL, HOME_LABEL, workspaceMenuPath } from '../features/workspace-shell/destinations.js';
import type { WorktreeTitleOverride } from '../features/worktrees/worktreeStore.js';
import type { Feature } from '../types.js';
import { apiFetch } from '../lib/api/client.js';
import { parseWorkspacePath } from '../features/chat/chatRoute.js';
import { workspaceTitle } from '../features/overview/workspaceTitle.js';
import { cleanDocumentCatalog, documentCatalogKey } from '../features/documents/documentsCatalog.js';
import { documentRowKey, repositoryDocumentSearch } from '../features/documents/repositoryDocuments.js';
import type { ReferenceTarget } from '../features/workspace-shell/openRequests.js';
import { openReferenceTarget } from '../features/workspace-shell/useOpenFileReference.js';
import { workspaceBackLabel, type WorkspacePlaces } from '../features/workspace-shell/workspacePlaces.js';
import { exactFirst, isArchivedWorkspace, jumpTargets, matchesJumpQuery, recentWorkspaces } from './workspaceList.js';
import { isSkillCopy } from '../features/documents/artifactFiles.js';
import { artifactAuthorLabel } from '../features/documents/artifactAuthor.js';
import { AI_ARTIFACTS, artifactDescription } from '../features/documents/artifactGroups.js';
import { jumpFileResults } from './jumpToFiles.js';
import { QUICK_SWITCH_OPEN_EVENT } from './quickSwitchEvents.js';

/** So many workspaces are drawn at once. Typing finds the others. */
const MOST_WORKSPACES = 100;

type JumpAction = { id: string; title: string; detail: string } & (
  | { route: string; back?: string }
  | { target: ReferenceTarget; fullPath: string; exactPath: boolean; combined?: boolean; skill?: boolean; authorLabel?: string }
);

/** Find has one global keyboard listener and uses a native dialog for Escape and focus containment. */
export function QuickSwitch({ workspaces, customTitles, places, statusOf, onOpen, fallbackFocus }: {
  workspaces: Feature[];
  customTitles?: Record<string, WorktreeTitleOverride>;
  places: WorkspacePlaces;
  statusOf: (branch: string, id: string) => string;
  /** Told as it opens, so a sheet underneath can close first and Escape then closes only this. */
  onOpen?: () => void;
  /** Where focus goes when it closes and what opened it is gone (a field inside a sheet that closed). */
  fallbackFocus?: () => HTMLElement | null;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [opened, setOpened] = useState(false);
  const [highlight, setHighlight] = useState<{ id: string; manual: boolean } | null>(null);
  const [debouncedTerm, setDebouncedTerm] = useState('');
  const workspaceRoute = parseWorkspacePath(pathname);
  const workspace = workspaces.find((entry) => entry.branchName === workspaceRoute?.workspace);
  const workspaceId = workspace?.branchName ?? '';
  const fileGroupTitle = workspace && `${ARTIFACTS_LABEL} in ${workspaceTitle(workspace, customTitles?.[workspaceId]?.title)}`;
  const fileTerm = opened && workspaceId ? query.trim() : '';
  useEffect(() => {
    if (!fileTerm) return;
    const timeout = setTimeout(() => setDebouncedTerm(fileTerm), 250);
    return () => clearTimeout(timeout);
  }, [fileTerm]);

  const catalog = useQuery({
    queryKey: documentCatalogKey(workspaceId),
    queryFn: async ({ signal }) => cleanDocumentCatalog(await apiFetch<unknown>(
      `/api/workspace/${encodeURIComponent(workspaceId)}/documents/catalog`,
      { signal },
    )),
    enabled: Boolean(fileTerm),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  // Leave the previous query key immediately, even during the debounce.
  const repoTerm = fileTerm === debouncedTerm ? fileTerm : '';
  const repository = useQuery({
    ...repositoryDocumentSearch(workspaceId, repoTerm),
    enabled: Boolean(repoTerm),
    refetchOnWindowFocus: false,
  });
  const fileGroups = jumpFileResults(catalog.data, repoTerm ? repository.data?.items ?? [] : [], fileTerm, workspace?.workspacePath ?? '', [workspace?.branchName, workspace?.name])
    .map(({ title, files }) => ({ title, actions: files.map((item): JumpAction => {
      const repo = item.repo && item.repoPath ? { name: item.repo, path: item.repoPath } : undefined;
      const skill = isSkillCopy(item.path);
      const fullPath = repo ? `${repo.name}/${item.path}` : item.path;
      const pathDetail = repo ? `${repo.name} · ${item.path}` : item.path;
      const authorLabel = artifactAuthorLabel(item.author);
      return {
        id: `file:${workspaceId}:${documentRowKey(item)}`,
        title: item.title,
        detail: title === AI_ARTIFACTS && !skill ? artifactDescription(item) || pathDetail : pathDetail,
        authorLabel,
        combined: Boolean(item.claudePath),
        skill,
        exactPath: item.exactPath,
        fullPath: [authorLabel, item.claudePath ? `${fullPath} · ${item.claudePath}` : fullPath].filter(Boolean).join(' · '),
        target: {
          file: item.path,
          viewer: 'reader',
          title: item.title,
          origin: repo
            ? { kind: 'repository', repoName: repo.name, repoPath: repo.path }
            : { kind: 'workspace', workspacePath: workspace?.workspacePath ?? '' },
        },
      };
    }) }));
  const searchingRepos = Boolean(fileTerm && (!repoTerm || repository.isPending));

  // Closed, it holds no list: it is on every page, and every word that arrives in a chat comes by here.
  const targets = opened ? jumpTargets(workspaces, pathname, places, customTitles) : [];
  const recent = query.trim() ? [] : recentWorkspaces(targets, places, 6);
  const recentRoutes = new Set(recent.map((target) => target.route));
  const recentActions = recent.map(({ title, workspace, route }) => ({
    id: route,
    title,
    detail: `${isArchivedWorkspace(workspace) ? 'Archived · ' : ''}${title !== workspace.branchName ? `${workspace.branchName} · ` : ''}${statusOf(workspace.branchName, workspace.id)}`,
    back: workspaceBackLabel(workspace, pathname, places),
    route,
  }));
  const found = !opened ? [] : [
    { title: 'New workspace', detail: 'Start a task, with or without repos', route: '/new' },
    { title: HOME_LABEL, detail: 'Pick up where you left off', route: '/overview' },
    ...(workspace && !workspace.archivedAt ? [{
      title: 'Browser', detail: 'Preview localhost apps, wireframes and web pages beside chat', route: workspaceMenuPath(workspaceId, 'browser'),
    }, {
      title: 'Session history', detail: 'Browse transcripts, usage and CLI resume', route: workspaceMenuPath(workspaceId, 'sessions'),
    }] : []),
    ...exactFirst(targets, query),
    { title: 'Dashboards', detail: 'Numbers from your own sources', route: '/dashboards' },
    { title: 'Projects', detail: 'Manage repositories', route: '/projects' },
    { title: 'Workrooms', detail: 'Collaborate with your team', route: '/workrooms' },
    { title: 'Skills & agents', detail: 'Assistant instructions', route: '/skills' },
    { title: 'Settings', detail: 'Make this space yours', route: '/settings' },
  ].filter((action) => !recentRoutes.has(action.route) && matchesJumpQuery(
    `${action.title} ${action.detail} ${'workspace' in action ? `${action.description ?? ''} ${action.workspace.name ?? ''} ${action.branchName}` : ''}`, query,
  )).map((action) => ({ ...action, id: action.route }));
  let workspacesFound = recent.length;
  const otherActions = found.filter((action) => !('workspace' in action) || (workspacesFound += 1) <= MOST_WORKSPACES);
  const notDrawn = found.length - otherActions.length;
  const actions: JumpAction[] = [...recentActions, ...otherActions, ...fileGroups.flatMap(group => group.actions)];
  const actionIndexes = new Map(actions.map((action, index) => [action.id, index]));
  const highlightedIndex = highlight ? actionIndexes.get(highlight.id) : undefined;
  // Keep the automatic highlight only when exact path matches moved ahead of it.
  const current = highlightedIndex !== undefined && (highlight?.manual
    || actions.slice(0, highlightedIndex).every(action => 'exactPath' in action && action.exactPath))
    ? highlightedIndex : 0;
  const selected = actions[current];
  if (selected && selected.id !== highlight?.id) setHighlight({ id: selected.id, manual: false });
  function open() {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    onOpen?.();
    setQuery('');
    setHighlight(null);
    setOpened(true);
    dialog.current?.showModal();
    if (results.current) results.current.scrollTop = 0;
    input.current?.focus();
  }
  function choose(action: JumpAction) {
    dialog.current?.close();
    if ('route' in action) {
      navigate(action.route);
      return;
    }
    const from = opener.current;
    opener.current = null; // The reader takes focus when it opens.
    if (action.combined) {
      navigate(`/workspaces/${encodeURIComponent(workspaceId)}/documents`, { state: { artifactPath: action.target.file } });
      return;
    }
    openReferenceTarget(workspaceId, action.target, undefined, from, workspaceRoute?.section === 'board' ? undefined : navigate);
  }
  // Effect events always see the latest props (onOpen), which a listener added once would not.
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (dialog.current?.open) dialog.current.close();
      else open();
    }
  });
  const onOpenRequest = useEffectEvent(() => { if (!dialog.current?.open) open(); });
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => onKey(event);
    const request = () => onOpenRequest();
    window.addEventListener('keydown', keydown);
    window.addEventListener(QUICK_SWITCH_OPEN_EVENT, request);
    return () => {
      window.removeEventListener('keydown', keydown);
      window.removeEventListener(QUICK_SWITCH_OPEN_EVENT, request);
    };
  }, []);
  useEffect(() => {
    if (dialog.current?.open) document.getElementById(`quick-result-${current}`)?.scrollIntoView({ block: 'nearest' });
  }, [current, selected?.id]);

  function renderAction(action: JumpAction) {
    const index = actionIndexes.get(action.id);
    const file = 'target' in action;
    const back = 'back' in action ? action.back : undefined;
    const Glyph = file ? FileText : FolderGit2;
    return (
      <div
        key={action.id}
        id={`quick-result-${index}`}
        role="option"
        aria-selected={index === current}
        onMouseMove={() => setHighlight({ id: action.id, manual: true })}
        onClick={() => choose(action)}
        className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ${index === current ? 'bg-accent text-accent-foreground' : ''}`}
      >
        <Glyph size={17} aria-hidden="true" className="shrink-0 text-primary" />
        <div className={'grid min-w-0 flex-1 items-center gap-x-3 ' + (back ? 'sm:grid-cols-[minmax(0,1fr)_minmax(0,42%)]' : '')}>
          <div className="min-w-0">
            <div className="line-clamp-2 wrap-anywhere text-sm font-medium" title={action.title}>{action.title}</div>
            <div title={file ? action.fullPath : action.detail} className="mt-0.5 truncate text-xs text-muted-foreground">
              {file && action.skill && <span>Skill · </span>}
              {file && action.authorLabel && <><span className="font-medium text-foreground/85" data-artifact-author="">{action.authorLabel}</span>{' · '}</>}
              {action.detail}
            </div>
          </div>
          {back && <div className="mt-0.5 wrap-anywhere text-xs text-muted-foreground sm:mt-0 sm:text-right">{back}</div>}
        </div>
        {!back && <ArrowRight size={14} aria-hidden="true" className="shrink-0" />}
      </div>
    );
  }

  return <>
    <dialog ref={dialog} aria-labelledby="quick-switch-title" onClose={() => {
      if (dialog.current?.open) return;
      setOpened(false);
      if (opener.current && (!opener.current.isConnected || !opener.current.getClientRects().length)) fallbackFocus?.()?.focus();
    }} className="context-switch m-auto w-[min(640px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-border bg-popover p-0 text-popover-foreground shadow-2xl" onClick={(e) => { if (e.target === dialog.current) { const box = e.currentTarget.getBoundingClientRect(); if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dialog.current.close(); } }}>
      <h2 id="quick-switch-title" className="sr-only">Jump to a workspace or page</h2>
      <div className="flex items-center gap-3 border-b border-border px-5 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-inset has-[input:focus-visible]:ring-ring"><Search size={18} className="text-primary" /><input ref={input} value={query} onChange={(e) => { setQuery(e.target.value); setHighlight(null); }} onKeyDown={(e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (actions.length) {
            const next = (current + (e.key === 'ArrowDown' ? 1 : -1) + actions.length) % actions.length;
            setHighlight({ id: actions[next].id, manual: true });
          }
        }
        if (e.key === 'Enter' && selected) { e.preventDefault(); choose(selected); }
      }} role="combobox" aria-expanded="true" aria-controls="quick-results" aria-autocomplete="list" aria-activedescendant={actions[current] ? `quick-result-${current}` : undefined} aria-label={workspace ? "Search pages, workspaces and artifacts" : "Search pages and workspaces"} placeholder="Where do you want to go?" className="h-16 min-w-0 flex-1 bg-transparent text-sm outline-none" /><button onClick={() => dialog.current?.close()} aria-label="Close search" className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-accent"><X size={17} /></button></div>
      <div ref={results} id="quick-results" role="listbox" aria-label="Destinations" className="max-h-[min(540px,70vh)] overflow-y-auto p-2 pb-3">
        {recentActions.length > 0 && (
          <div role="group" aria-labelledby="quick-recent-title">
            <div id="quick-recent-title" className="px-3 pb-1 pt-1.5 text-xs font-semibold text-muted-foreground">Recent</div>
            {recentActions.map(renderAction)}
          </div>
        )}
        {otherActions.map(renderAction)}
        {notDrawn > 0 && <p className="px-3 py-2 text-xs text-muted-foreground">{notDrawn} more workspaces. Type a name to find one.</p>}
        {fileGroupTitle && fileGroups.length > 0 && (
          <div role="group" aria-labelledby="quick-files-title">
            <div id="quick-files-title" title={fileGroupTitle} className="truncate px-3 pb-1 pt-1.5 text-xs font-semibold text-muted-foreground">
              {fileGroupTitle}
            </div>
            {fileGroups.map(({ title, actions }) => (
              <div key={title} role="group" aria-label={title}>
                <div aria-hidden="true" className="px-3 py-1 text-xs text-muted-foreground">{title}</div>
                {actions.map(renderAction)}
              </div>
            ))}
          </div>
        )}
        {!actions.length && !searchingRepos && <p className="p-8 text-center text-sm text-muted-foreground">No results. Try a workspace name or “Settings”.</p>}
      </div>
      {searchingRepos && <p role="status" className="px-5 pb-2 text-xs text-muted-foreground">Searching repositories…</p>}
      <div className="border-t border-border px-5 py-3 text-xs text-muted-foreground">↑ ↓ to navigate · Enter to open · Esc to close</div>
    </dialog>
  </>;
}
