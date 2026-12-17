import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpDown, Check, Ellipsis, MessageSquare, Pin, RefreshCw } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { ALL_WORK_PATH } from './allWorkPath.js';
import { Button, ContextRing, IconButton, Input, Menu, MenuItem, MenuPopup, MenuTrigger, Textarea, Tooltip, TooltipPopup, TooltipTrigger } from '../design/index.js';
import { ContextSpaceIcon } from '../components/icons/ContextSpaceIcon.js';
import { cn } from '../lib/utils.js';
import { GITHUB_REPO_URL } from '../brand.js';
import { useClockTick } from '../lib/useClockTick.js';
import { usePlanFile } from '../features/plan/planFile.js';
import { focusOf } from '../features/plan/focus.js';
import { workspaceHappening, workspaceRecency, workspaceStatusLine } from '../features/overview/workspaceCards.js';
import { workspaceTitle } from '../features/overview/workspaceTitle.js';
import { useFloatingChat } from '../features/chat/floatingChatStore.js';
import type { ThreadSummary } from '../features/chat/chatThreads.js';
import { useChatThreads } from '../features/chat/useChatThreads.js';
import { useRunningTerminals } from '../features/chat/useRunningTerminals.js';
import { useLiveSessions } from '../features/chat/useLiveSessions.js';
import type { LiveSessions } from '../features/chat/liveSessions.js';
import { LiveDot } from '../features/chat/LiveMarker.js';
import { conversationPath, readConversationSnapshot } from '../features/chat/useConversationView.js';
import { cycleKeysLabel, isApplePlatform, sessionModifierName } from '../features/workspace-shell/sessionShortcuts.js';
import { sessionToFocusAfterClose } from '../features/workspace-shell/sessionFocus.js';
import { parseWorkspacePath } from '../features/chat/chatRoute.js';
import { workspaceSwitchPath, type WorkspacePlace } from '../features/workspace-shell/workspacePlaces.js';
import type { Feature } from '../types.js';
import { COLOR_THEMES, useTheme } from './ThemeProvider.js';
import { sortWorkspaces, workspacesForList, type WorkspaceSortOption } from './workspaceList.js';
import { useConversationMenuState } from './useConversationMenuState.js';
import type { AppSidebarProps } from './AppSidebar.js';

const SORT_OPTIONS: Record<WorkspaceSortOption, string> = {
  'opened-desc': 'Recently opened',
  'created-desc': 'Newest',
  'created-asc': 'Oldest',
  'changes-desc': 'Changes',
  'name-asc': 'A–Z',
  'repos-desc': 'Repos',
};

function WorkspaceRow({ workspace, title, selected, to, tab, shortcut, place, terminalActivity, now, thread, live, questions, question, changed,
  onResume, onUnpin, onRestore, restoring }: {
  workspace: Feature;
  title: string;
  selected: boolean;
  to: string;
  tab?: string;
  shortcut?: string;
  place?: WorkspacePlace;
  terminalActivity?: string;
  now: number;
  thread?: ThreadSummary;
  live?: LiveSessions;
  questions: number;
  question?: string;
  changed: number;
  onResume: () => void;
  onUnpin?: () => void;
  onRestore?: () => void;
  restoring?: boolean;
}) {
  const id = useId();
  const row = useRef<HTMLLIElement>(null);
  const [shown, setShown] = useState(false);
  const { branchName, repos, archivedAt } = workspace;
  useEffect(() => {
    const element = row.current;
    if (!element || shown || archivedAt) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setShown(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [shown, archivedAt]);

  const plan = usePlanFile(archivedAt ? null : branchName, selected || tab ? 'live' : shown ? 'first-show' : 'cache-only');
  const snapshot = useQuery({
    queryKey: ['workspace-menu-conversation', branchName],
    queryFn: ({ signal }) => readConversationSnapshot(conversationPath(branchName), signal),
    enabled: !archivedAt && (shown || selected || Boolean(tab)),
    staleTime: 20_000,
    refetchInterval: 20_000,
    retry: false,
  });
  const conversation = useConversationMenuState(workspace, snapshot.data);
  const focus = focusOf(plan.data, undefined, now);
  const milestones = plan.data?.checkpoints.map(checkpoint => ({
    title: checkpoint.title,
    state: checkpoint.done ? 'done' as const : checkpoint === focus?.checkpoint ? 'in_progress' as const : 'upcoming' as const,
  })) ?? [];
  const happening = plan.data && workspaceHappening(plan.data, now);
  const step = happening?.word ? happening.text : undefined;
  const status = workspaceStatusLine(plan.data, { error: plan.isError, questions, question, live, chatOpen: Boolean(tab) });
  const summary = archivedAt ? 'Archived'
    : [conversation.title, thread?.goal, step, workspace.description].find(text => text && text !== title) ?? status;
  const activityAt = [terminalActivity, archivedAt, plan.data?.now?.at, ...(plan.data?.changes ?? []).map(change => change.at)]
    .reduce((latest, at) => Math.max(latest, Date.parse(at ?? '') || 0), 0);
  const recency = activityAt > (place?.openedAt ?? 0)
    ? workspaceRecency(undefined, new Date(activityAt).toISOString(), now)
    : workspaceRecency(place, workspace.createdAt, now);
  const repoLabel = repos.map(repo => repo.split(/[\\/]/).filter(Boolean).at(-1) ?? repo).join(', ');
  const waiting = conversation.waiting ? conversation.status : questions || live?.state === 'waiting' ? 'Question' : undefined;
  const activity = waiting ?? conversation.status;
  const showStatus = !archivedAt && !conversation.waiting && status !== summary && (status !== 'No plan yet' || !activity);
  const pinHint = 'Kept at the top while you work in it. Alt+↑/↓ moves between these.';

  return (
    <li ref={row} className="group relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 border-t border-[var(--divider)] px-2 hover:bg-accent/50 sm:px-3">
      <Tooltip>
        <TooltipTrigger render={<Link to={to} data-sidebar-workspace={branchName} data-sidebar-session={tab} aria-label={title} aria-describedby={id}
        aria-keyshortcuts={tab ? 'Delete' : undefined} aria-current={selected ? 'page' : undefined}
        onKeyDown={onUnpin ? event => { if (event.key === 'Delete') { event.preventDefault(); onUnpin(); } } : undefined}
        className="grid min-w-0 grid-cols-[1.75rem_minmax(0,1fr)] items-center gap-2 rounded-sm py-3 focus-visible:outline-2 focus-visible:outline-ring after:absolute after:inset-0 sm:gap-3" />}>
        {plan.data && (milestones.length > 0 || plan.data.steps.length > 0)
          ? <ContextRing size={28} aria-hidden="true" milestones={milestones.length ? milestones : plan.data.steps.map(step => ({
            title: step.text, state: step.done ? 'done' : step === focus?.step ? 'in_progress' : 'upcoming',
          }))} />
          : <MessageSquare size={16} aria-hidden="true" className="text-muted-foreground" />}
        <span className="min-w-0">
          <span className="flex items-center gap-1.5">
            {live && !archivedAt && <LiveDot state={live.state} />}
            <span className="line-clamp-2 min-w-0 wrap-anywhere text-sm font-semibold" title={title}>{title}</span>
            {tab && <span role="img" aria-label={pinHint} title={pinHint} className="inline-flex shrink-0 text-muted-foreground"><Pin size={12} aria-hidden="true" /></span>}
          </span>
          <span id={id} className="block">
            <span className="block truncate text-[length:var(--type-ui-size)]" title={summary}>{summary.split(/\r?\n/, 1)[0]}</span>
            <span className="block truncate text-xs text-muted-foreground" title={repoLabel || undefined}>
              {repoLabel || 'No repo selected'}
              {activity && <> · <span className={waiting ? 'text-warning-foreground' : undefined}>{activity}</span></>}
              {showStatus && <> · <span title={question && status}>{status.split(/\r?\n/, 1)[0]}</span></>}
              {changed > 0 && !archivedAt && <> · <span>{changed} {changed === 1 ? 'file' : 'files'} to review</span></>}
            </span>
          </span>
        </span>
        </TooltipTrigger>
        <TooltipPopup side="right" className="max-w-64 wrap-anywhere">
          {[branchName, ...repos, shortcut].filter(Boolean).join(' · ')}
        </TooltipPopup>
      </Tooltip>
      <div className="flex shrink-0 flex-col items-end gap-1 py-2 text-xs">
        {recency && <time dateTime={recency.iso} className="text-right tabular-nums text-muted-foreground">{recency.text}</time>}
        {onRestore && <Button size="sm" variant="ghost" className="relative z-10" disabled={restoring !== undefined}
          aria-label={`Restore ${title}`} onClick={onRestore}>{restoring ? 'Restoring…' : 'Restore'}</Button>}
        {!archivedAt && <div className={cn('relative z-10 flex flex-wrap justify-end gap-1', !selected && !tab &&
          'pointer-events-none absolute right-2 top-full -translate-y-full rounded-md bg-card opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 sm:right-3 [@media(hover:none)]:relative [@media(hover:none)]:inset-auto [@media(hover:none)]:translate-y-0 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100')}>
          <Button size="xs" variant="ghost" className="text-xs font-normal" aria-label={`Resume chat for ${title}`} onClick={onResume}>Resume chat</Button>
          {onUnpin && <Button size="xs" variant="ghost" className="text-xs font-normal" aria-label={`Unpin ${title}`} title="Stop keeping it at the top. Nothing is closed or stopped." onClick={onUnpin}>Unpin</Button>}
        </div>}
      </div>
    </li>
  );
}

interface AllWorkProps extends AppSidebarProps {
  from?: string;
  archivedInitially: boolean;
  questionStatus: (branch: string, id: string) => { count: number; question?: string };
  attentive: boolean;
  onBack: () => void;
  onGlobalNavigate: () => void;
  onUnpin: (entry: Feature) => void;
  onResume: (branch: string) => void;
}

export function AllWork({
  from, archivedInitially, workspaces = [], workspacesLoading, places = new Map(), workspaceStatuses = {},
  questionStatus, attentive, customTitles, initialSearch = '', onRestore, onBack, onGlobalNavigate, onResume, onUnpin,
  appVersion, onCheckForUpdates, checkingForUpdates,
}: AllWorkProps) {
  const navigate = useNavigate();
  const { openTabs, removeTab } = useFloatingChat();
  const { assistants } = useLiveSessions();
  const runningTerminals = useRunningTerminals().data;
  const terminalActivity = new Map<string, string>();
  for (const terminal of runningTerminals ?? []) {
    const at = terminal.lastOutputAt ?? terminal.startedAt;
    if (at && Date.parse(at) > (Date.parse(terminalActivity.get(terminal.workspace) ?? '') || 0)) {
      terminalActivity.set(terminal.workspace, at);
    }
  }
  const threads = useChatThreads(workspaces, attentive);
  const { theme, setTheme, colorTheme, setColorTheme } = useTheme();
  const [goal, setGoal] = useState('');
  const [search, setSearch] = useState(initialSearch);
  const [sort, setSort] = useState<WorkspaceSortOption>('opened-desc');
  const [limit, setLimit] = useState(30);
  const [archived, setArchived] = useState(archivedInitially);
  const [restoring, setRestoring] = useState<string>();
  const [appearance, setAppearance] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLUListElement>(null);
  const now = useClockTick();
  const apple = isApplePlatform();
  const archivedCount = workspaces.filter(entry => entry.archivedAt).length;
  const originWorkspace = from && parseWorkspacePath(from);
  useEffect(() => { heading.current?.focus(); }, []);

  const listed = sortWorkspaces(
    workspacesForList(workspaces, archived, search, customTitles), sort, places, workspaceStatuses, customTitles,
  );
  const tabIndex = (entry: Feature) => {
    const index = openTabs.findIndex(tab => tab === entry.branchName || tab === entry.id);
    return index === -1 ? openTabs.length : index;
  };
  const pinned = archived && !search.trim() ? workspaces.filter(entry => !entry.archivedAt && tabIndex(entry) < openTabs.length) : [];
  const ordered = [...pinned, ...listed].sort((a, b) => tabIndex(a) - tabIndex(b));
  const shown = ordered.slice(0, Math.max(limit, openTabs.length));

  function unpin(tab: string, entry: Feature) {
    onUnpin(entry);
    const next = sessionToFocusAfterClose(openTabs, tab);
    removeTab(tab, { follow: false });
    requestAnimationFrame(() => {
      const row = next && results.current?.querySelector<HTMLElement>(`[data-sidebar-session="${CSS.escape(next)}"]`);
      const same = results.current?.querySelector<HTMLElement>(`[data-sidebar-workspace="${CSS.escape(entry.branchName)}"]`);
      (row || same || searchField.current)?.focus();
    });
  }

  return (
    <div className="px-3 py-6 sm:px-6 min-[901px]:pt-[72px]">
      <div className="mx-auto max-w-[684px]">
        <div className="px-2 sm:px-3">
          <div className="mb-4 flex items-center justify-between gap-2">
            <ContextSpaceIcon size={32} />
            <div className="flex items-center gap-2">
              {from && <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft size={14} /> Back</Button>}
              <Menu>
                <MenuTrigger render={<IconButton label="Global menu" icon={<Ellipsis />} />} />
                <MenuPopup align="end" className="w-48">
                  {[
                    ['Home', '/overview'], ['Projects', '/projects'], ['Workrooms', '/workrooms'],
                    ['Skills & agents', '/skills'], ['Agents', '/agents'], ['Settings', '/settings'], ['Guide', '/guide'],
                  ].map(([label, path]) => <MenuItem key={path} render={<Link to={path!} onClick={event => {
                    if (event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) onGlobalNavigate();
                  }} />}>{label}</MenuItem>)}
                  <MenuItem render={<a href={`${GITHUB_REPO_URL}#readme`} target="_blank" rel="noreferrer" />}>Documentation</MenuItem>
                  <MenuItem onClick={() => setAppearance(value => !value)}>Appearance</MenuItem>
                  <MenuItem disabled={checkingForUpdates || !onCheckForUpdates} onClick={onCheckForUpdates}><RefreshCw size={14} /> Check for updates</MenuItem>
                  {appVersion && <p className="px-2 py-1 text-xs text-muted-foreground">v{appVersion}</p>}
                </MenuPopup>
              </Menu>
            </div>
          </div>
          {appearance && <div className="mb-4 flex flex-wrap gap-2 border-y border-[var(--divider)] py-2">
            {COLOR_THEMES.map(palette => <Button key={palette.id} size="sm" variant="ghost"
              aria-label={`Switch to ${palette.label} palette`} title={`${palette.label} palette — ${palette.description}`} aria-pressed={colorTheme === palette.id} onClick={() => setColorTheme(palette.id)}>{palette.label}</Button>)}
            <Button size="sm" variant="outline" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</Button>
          </div>}
          <h1 ref={heading} tabIndex={-1} data-all-work-heading className="mb-2 rounded-sm text-xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-ring min-[901px]:text-[26px]">
            What do you want to get done?
          </h1>
          <form className="rounded-card border border-border bg-card p-2" onSubmit={event => {
            event.preventDefault();
            onGlobalNavigate();
            navigate('/new', { state: { initialGoal: goal } });
          }}>
            <Textarea aria-label="New workspace goal" placeholder="Write it in your own words" rows={2}
              className="block rounded-sm border-0 bg-transparent text-base shadow-none before:hidden sm:text-base dark:bg-transparent [&_textarea]:min-h-14" value={goal} onChange={event => setGoal(event.target.value)} />
            <div className="mt-1 flex justify-end">
              <Button type="submit" size="sm">Start</Button>
            </div>
          </form>
        </div>
        <section aria-label="Workspace list" className="mt-8 min-[901px]:mt-10">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-2 sm:px-3">
            <h2 className="text-sm font-semibold">Pick up your work</h2>
            <div className="flex min-w-0 items-center gap-1.5">
              <Input ref={searchField} type="search" aria-label="Search workspaces" placeholder="Search workspaces" className="h-7 w-40 min-w-0 text-xs"
                value={search} onChange={event => { setSearch(event.target.value); setLimit(30); }} />
              <Menu>
                <MenuTrigger render={<IconButton label="Sort workspaces" icon={<ArrowUpDown />} />} />
                <MenuPopup align="end">
                  {(Object.keys(SORT_OPTIONS) as WorkspaceSortOption[]).map(key => (
                    <MenuItem key={key} onClick={() => { setSort(key); setLimit(30); }}>
                      {SORT_OPTIONS[key]} {sort === key && <Check size={14} aria-hidden="true" />}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            </div>
          </div>
          {!shown.length && <p role="status" className="border-t border-[var(--divider)] px-3 py-4 text-sm text-muted-foreground">
            {workspacesLoading ? 'Loading workspaces…' : search.trim() ? 'No workspaces match' : archived ? 'No archived workspaces' : 'No active workspaces'}
          </p>}
          <ul ref={results} data-sidebar-workspaces="" aria-label="Workspaces">
            {shown.map(entry => {
              const { branchName, id } = entry;
              const index = tabIndex(entry);
              const tab = openTabs[index];
              const { count, question } = questionStatus(branchName, id);
              return <WorkspaceRow key={id}
                workspace={entry} title={workspaceTitle(entry, customTitles?.[branchName]?.title)}
                selected={Boolean(originWorkspace && [id, branchName].includes(originWorkspace.workspace))}
                to={workspaceSwitchPath(entry, from ?? ALL_WORK_PATH, places)}
                tab={tab} shortcut={tab ? [
                  index < 9 ? `${sessionModifierName(apple)}+${index + 1}` : '', cycleKeysLabel(apple),
                ].filter(Boolean).join(' · ') : undefined}
                place={places.get(branchName)} terminalActivity={terminalActivity.get(branchName) ?? terminalActivity.get(id)} now={now}
                live={assistants.get(branchName) ?? assistants.get(id)} thread={tab ? threads.summaries.get(tab) : undefined}
                questions={entry.archivedAt ? 0 : count} question={entry.archivedAt ? undefined : question}
                changed={workspaceStatuses[branchName]?.changedFiles ?? 0}
                onResume={() => onResume(branchName)}
                onUnpin={tab ? () => unpin(tab, entry) : undefined}
                restoring={restoring === undefined ? undefined : restoring === branchName}
                onRestore={entry.archivedAt && onRestore ? async () => {
                  setRestoring(branchName);
                  try { await onRestore(branchName); } finally { setRestoring(undefined); }
                  if (document.activeElement === document.body) searchField.current?.focus();
                } : undefined}
              />;
            })}
          </ul>
          {shown.length < ordered.length && <Button variant="ghost" size="sm" className="mt-2" onClick={() => setLimit(shown.length + 30)}>
            Show more workspaces ({ordered.length - shown.length} remaining)
          </Button>}
          <div role="group" aria-label="Which workspaces to list" className="flex gap-2 border-t border-[var(--divider)] px-2 py-2 sm:px-3">
            {([false, true] as const).map(value => <Button key={String(value)} size="sm" variant="ghost"
              className={archived === value ? 'underline underline-offset-4' : 'text-muted-foreground'}
              aria-pressed={archived === value} onClick={() => { setArchived(value); setSearch(''); setLimit(30); }}>
              {value ? `Archived (${archivedCount})` : `Active (${workspaces.length - archivedCount})`}
            </Button>)}
          </div>
        </section>
      </div>
    </div>
  );
}
