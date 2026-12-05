import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, FileText, FolderGit2, Search, X } from 'lucide-react';
import { ARTIFACTS_LABEL, HOME_LABEL } from '../features/workspace-shell/destinations.js';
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
import { isArchivedWorkspace, jumpTargets, matchesJumpQuery, recentWorkspaces } from './workspaceList.js';
import { artifactTitle } from '../features/documents/artifactFiles.js';
import { jumpFileResults } from './jumpToFiles.js';
import { QUICK_SWITCH_OPEN_EVENT, openQuickSwitch } from './quickSwitchEvents.js';

type JumpAction = { id: string; title: string; detail: string } & (
  | { route: string; back?: string }
  | { target: ReferenceTarget; fullPath: string }
);

/** The full sidebar's "Jump to…" field. It only asks; the one QuickSwitch mounted in the sidebar answers. */
export function QuickSwitchField() {
  return <button type="button" data-sidebar-jump="" onClick={openQuickSwitch} className="mx-2.5 my-2 flex h-9 items-center gap-2 rounded-lg border border-input bg-background/60 px-2.5 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground" aria-label="Search and jump to a workspace" aria-keyshortcuts="Control+k Meta+k"><Search size={14} /><span>Jump to…</span><kbd className="ml-auto rounded border border-border px-1 text-xs">⌘ / Ctrl K</kbd></button>;
}

/**
 * The Jump to dialog and its one ⌘K / Ctrl K listener. Mount it once, whatever the sidebar shows: the rail has no
 * field, so the shortcut and the rail's icon are its only ways in. A native dialog supplies focus containment,
 * Escape, and focus restoration.
 */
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
  const [activeId, setActiveId] = useState<string | null>(null);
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
  const fileActions = jumpFileResults(catalog.data, repoTerm ? repository.data?.items ?? [] : [], fileTerm, workspace?.workspacePath ?? '')
    .map((item): JumpAction => {
      const repo = 'repo' in item ? item : undefined;
      const title = artifactTitle(item.path, item.title, [workspace?.branchName, workspace?.name], Boolean(repo));
      return {
        id: `file:${workspaceId}:${documentRowKey(item)}`,
        title,
        detail: repo ? `${repo.repo} · ${item.path}` : item.path,
        fullPath: repo ? `${repo.repo}/${item.path}` : item.path,
        target: {
          file: item.path,
          viewer: 'reader',
          title,
          origin: repo
            ? { kind: 'repository', repoName: repo.repo, repoPath: repo.repoPath }
            : { kind: 'workspace', workspacePath: workspace?.workspacePath ?? '' },
        },
      };
    });

  const targets = jumpTargets(workspaces, pathname, places, customTitles);
  const recent = query.trim() ? [] : recentWorkspaces(targets, places, 6);
  const recentRoutes = new Set(recent.map((target) => target.route));
  const recentActions = recent.map(({ title, workspace, route }) => ({
    id: route,
    title,
    detail: `${isArchivedWorkspace(workspace) ? 'Archived · ' : ''}${title !== workspace.branchName ? `${workspace.branchName} · ` : ''}${statusOf(workspace.branchName, workspace.id)}`,
    back: workspaceBackLabel(workspace, pathname, places),
    route,
  }));
  const otherActions = [
    { title: 'New workspace', detail: 'Start a task with your repos', route: '/new' },
    { title: HOME_LABEL, detail: 'Pick up where you left off', route: '/overview' },
    ...targets,
    { title: 'Projects', detail: 'Manage repositories', route: '/projects' },
    { title: 'Workrooms', detail: 'Collaborate with your team', route: '/workrooms' },
    { title: 'Skills & agents', detail: 'Assistant instructions', route: '/skills' },
    { title: 'Settings', detail: 'Make this space yours', route: '/settings' },
  ].filter((action) => !recentRoutes.has(action.route) && matchesJumpQuery(
    `${action.title} ${action.detail} ${'workspace' in action ? `${action.description ?? ''} ${action.workspace.name ?? ''} ${action.branchName}` : ''}`, query,
  )).map((action) => ({ ...action, id: action.route }));
  const actions: JumpAction[] = [...recentActions, ...otherActions, ...fileActions];
  const current = Math.max(0, actions.findIndex((action) => action.id === activeId));
  const selected = actions[current];
  // Retain even the initially highlighted row if a later exact match moves ahead of it.
  if (selected && selected.id !== activeId) setActiveId(selected.id);
  function open() {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    onOpen?.();
    setQuery('');
    setActiveId(null);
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

  function renderAction(action: JumpAction, index: number) {
    const file = 'target' in action;
    const back = 'back' in action ? action.back : undefined;
    const Glyph = file ? FileText : FolderGit2;
    return (
      <div
        key={action.id}
        id={`quick-result-${index}`}
        role="option"
        aria-selected={index === current}
        onMouseMove={() => setActiveId(action.id)}
        onClick={() => choose(action)}
        className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ${index === current ? 'bg-accent text-accent-foreground' : ''}`}
      >
        <Glyph size={17} aria-hidden="true" className="shrink-0 text-primary" />
        <div className={'grid min-w-0 flex-1 items-center gap-x-3 ' + (back ? 'sm:grid-cols-[minmax(0,1fr)_minmax(0,42%)]' : '')}>
          <div className="min-w-0">
            <div className="line-clamp-2 wrap-anywhere text-sm font-medium" title={action.title}>{action.title}</div>
            <div title={file ? action.fullPath : action.detail} className="mt-0.5 truncate text-xs text-muted-foreground">{action.detail}</div>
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
      if (opener.current && !opener.current.isConnected) fallbackFocus?.()?.focus();
    }} className="context-switch m-auto w-[min(640px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-border bg-popover p-0 text-popover-foreground shadow-2xl" onClick={(e) => { if (e.target === dialog.current) { const box = e.currentTarget.getBoundingClientRect(); if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dialog.current.close(); } }}>
      <h2 id="quick-switch-title" className="sr-only">Jump to a workspace or page</h2>
      <div className="flex items-center gap-3 border-b border-border px-5 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-inset has-[input:focus-visible]:ring-ring"><Search size={18} className="text-primary" /><input ref={input} value={query} onChange={(e) => { setQuery(e.target.value); setActiveId(null); }} onKeyDown={(e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (actions.length) {
            const next = (current + (e.key === 'ArrowDown' ? 1 : -1) + actions.length) % actions.length;
            setActiveId(actions[next].id);
          }
        }
        if (e.key === 'Enter' && selected) { e.preventDefault(); choose(selected); }
      }} role="combobox" aria-expanded="true" aria-controls="quick-results" aria-autocomplete="list" aria-activedescendant={actions[current] ? `quick-result-${current}` : undefined} aria-label={workspace ? "Search pages, workspaces and artifacts" : "Search pages and workspaces"} placeholder="Where do you want to go?" className="h-16 min-w-0 flex-1 bg-transparent text-sm outline-none" /><button onClick={() => dialog.current?.close()} aria-label="Close search" className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-accent"><X size={17} /></button></div>
      <div ref={results} id="quick-results" role="listbox" aria-label="Destinations" className="max-h-[min(400px,60vh)] overflow-y-auto p-2">
        {recentActions.length > 0 && (
          <div role="group" aria-labelledby="quick-recent-title">
            <div id="quick-recent-title" className="px-3 pb-1 pt-1.5 text-xs font-semibold text-muted-foreground">Recent</div>
            {recentActions.map(renderAction)}
          </div>
        )}
        {otherActions.map((action, index) => renderAction(action, recentActions.length + index))}
        {fileGroupTitle && fileActions.length > 0 && (
          <div role="group" aria-labelledby="quick-files-title">
            <div id="quick-files-title" title={fileGroupTitle} className="truncate px-3 pb-1 pt-1.5 text-xs font-semibold text-muted-foreground">
              {fileGroupTitle}
            </div>
            {fileActions.map((action, index) => renderAction(action, recentActions.length + otherActions.length + index))}
          </div>
        )}
        {!actions.length && <p className="p-8 text-center text-sm text-muted-foreground">No results. Try a workspace name or “Settings”.</p>}
      </div>
      <div className="border-t border-border px-5 py-3 text-xs text-muted-foreground">↑ ↓ to navigate · Enter to open · Esc to close</div>
    </dialog>
  </>;
}
