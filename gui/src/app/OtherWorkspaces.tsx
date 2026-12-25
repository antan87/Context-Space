import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { activityNotes, useSessionActivity } from '../features/chat/sessionActivity.js';
import { useLiveSessions } from '../features/chat/useLiveSessions.js';
import { useRunningTerminals } from '../features/chat/useRunningTerminals.js';
import { workspaceTitle } from '../features/overview/workspaceTitle.js';
import type { RunningTerminal } from '../features/terminal/client.js';
import { workspacePlaceStatus, workspaceSwitchPath, type WorkspacePlaces } from '../features/workspace-shell/workspacePlaces.js';
import type { WorktreeTitleOverride } from '../features/worktrees/worktreeStore.js';
import { workspaceDraftKeys } from '../lib/draftStorage.js';
import { cn } from '../lib/utils.js';
import type { Feature } from '../types.js';
import { MENU_ROW } from './menuRow.js';
import { MenuState } from './MenuState.js';
import { useUnsentDrafts } from './useConversationMenuState.js';
import { useWorkSummaries } from './useWorkSummaries.js';
import { recentWorkspaces } from './workspaceList.js';
import { passes, savedWorkFilter, saveWorkFilter, type WorkFilter } from './workFilter.js';
import { ago, workState, type WorkGroup, type WorkState } from './workState.js';

const META = 'text-xs text-muted-foreground';
// A long list is not drawn at once.
const FIRST_ROWS = 30;
const NONE: Record<WorkFilter, string> = {
  all: '', active: 'Nothing waits for you or works now', needs: 'Nothing waits for you now', working: 'No AI works now', stopped: 'No AI has stopped',
};
const UNKNOWN = 'Could not check what the workspaces do';
const NO_TERMINALS: RunningTerminal[] = [];
const CHIP = 'flex min-h-7 items-center gap-1 rounded-full border border-border px-1.5 text-xs font-medium tabular-nums transition-[background-color,border-color,transform] duration-120 hover:border-border-hover hover:bg-accent active:scale-95 aria-pressed:border-primary aria-pressed:bg-primary/10 motion-reduce:transition-none';
/** The counters over the list. Each shows only its own when it is pressed. */
const GROUPS: { group: WorkGroup; icon: WorkState['icon']; label: string }[] = [
  { group: 'needs', icon: 'Question', label: 'Waiting for you' },
  { group: 'working', icon: 'Running', label: 'Working' },
  { group: 'stopped', icon: 'Stopped', label: 'Stopped' },
];

/**
 * One line for each: its name, since when it waits or is still, and an icon for what goes on. It takes plain values, so a
 * row is drawn again only when something in it changed.
 */
const OtherWorkLink = memo(function OtherWorkLink({ workspace, title, to, place, icon, since, sinceLong, tab, activity, onSelect }: {
  workspace: Feature; title: string; to: string; place: string; icon?: WorkState['icon']; since?: string; sinceLong?: string; tab?: string; activity: string; onSelect: () => void;
}) {
  const unsent = useUnsentDrafts(workspaceDraftKeys(workspace).current) !== '';
  const shown = unsent && (!icon || icon === 'Stopped') ? 'Unsent' : icon;
  // The age is that of the AI's work, not of the message that was not sent.
  const words = shown === 'Unsent' ? 'Unsent message' : shown && [shown === 'Question' ? 'Waiting for you' : shown, sinceLong].filter(Boolean).join(', ');
  return <Link to={to} onClick={onSelect} data-sidebar-session={tab} aria-label={title} title={[title, words, place].filter(Boolean).join('\n')}
    aria-description={[words ?? place, activity].filter(Boolean).join(', ')} className={MENU_ROW}>
    <span className="min-w-0 flex-1 truncate">{title}</span>
    {since && shown !== 'Unsent' && <span className={cn(META, 'shrink-0 tabular-nums')}>{since}</span>}
    {shown && <MenuState state={shown} words={words} />}
  </Link>;
});

/**
 * The workspaces that are not open: what waits, works or has stopped, the last opened first. It is a part of its own that
 * takes plain or stable values, so the words arriving in the open chat do not draw it again.
 */
export const OtherWorkspaces = memo(function OtherWorkspaces({ workspaces, current, activeIds, places, customTitles, pathname, waits, openTabs, attentive, now, onSelect }: {
  workspaces: Feature[];
  current: Feature;
  activeIds: string[];
  places: WorkspacePlaces;
  customTitles?: Record<string, WorktreeTitleOverride>;
  pathname: string;
  /** What waits for the person, a line for each: since when (ms) and the workspace. */
  waits: string;
  openTabs: string[];
  attentive: boolean;
  now: number;
  onSelect: () => void;
}) {
  const { data: summaries, isPending: checking, isError: unknown } = useWorkSummaries(activeIds, attentive);
  const terminals = useRunningTerminals().data;
  const { now: terminalsAt } = useLiveSessions();
  const activity = useSessionActivity();
  const entries = useMemo(() => {
    const other = workspaces.filter(entry => !entry.archivedAt && entry !== current);
    return [...new Set([...recentWorkspaces(other, places, other.length), ...other])];
  }, [workspaces, current, places]);
  const ordered = useMemo(() => {
    const waitsSince = new Map<string, number>();
    for (const line of waits ? waits.split('\n') : []) {
      const space = line.indexOf(' ');
      if (!waitsSince.has(line.slice(space + 1))) waitsSince.set(line.slice(space + 1), Number(line.slice(0, space)));
    }
    const terminalsOf = new Map<string, RunningTerminal[]>();
    for (const terminal of terminals ?? []) {
      if (terminal.target !== 'shell') terminalsOf.set(terminal.workspace, [...terminalsOf.get(terminal.workspace) ?? [], terminal]);
    }
    return entries.map(entry => ({ entry, state: workState(summaries?.[entry.branchName],
      terminalsOf.get(entry.branchName) ?? terminalsOf.get(entry.id) ?? NO_TERMINALS, waitsSince.get(entry.branchName), terminalsAt) }));
  }, [entries, summaries, terminals, terminalsAt, waits]);
  const [filter, setFilter] = useState(savedWorkFilter);
  const [limit, setLimit] = useState(FIRST_ROWS);
  const chosen = ordered.filter(({ state }) => passes(filter, state));
  const counts = { needs: 0, working: 0, stopped: 0 };
  for (const { state } of ordered) if (state) counts[state.group] += 1;
  // What waits for the person or runs is always in the list, however long ago it was opened. The limit is for the others.
  let others = 0;
  const listed = chosen.filter(({ state }) => state?.group === 'needs' || state?.group === 'working' || (others += 1) <= limit);

  // Another choice settles in once. The rows stay the same elements, so nothing is drawn twice for it.
  const rows = useRef<HTMLDivElement>(null);
  const settled = useRef(filter);
  useLayoutEffect(() => {
    if (settled.current === filter) return;
    settled.current = filter;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    rows.current?.animate([{ opacity: 0.3, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
  }, [filter]);

  function show(next: WorkFilter) {
    setFilter(next);
    saveWorkFilter(next);
    setLimit(FIRST_ROWS);
  }
  const toggle = (one: WorkFilter) => show(filter === one ? 'all' : one);

  return <>
    {ordered.length > 0 && <div role="group" aria-label="Show only" className="flex shrink-0 flex-wrap gap-1 px-3 pb-1.5">
      <button type="button" aria-pressed={filter === 'active'} title="Only what waits for you or works" className={cn(CHIP, 'px-2')} onClick={() => toggle('active')}>Active</button>
      {GROUPS.map(({ group, icon, label }) => (counts[group] > 0 || filter === group) &&
        <button key={group} type="button" aria-pressed={filter === group} aria-label={`${label}: ${counts[group]}`} title={`${label}: ${counts[group]}`}
          className={CHIP} onClick={() => toggle(group)}>
          <MenuState state={icon} words={`${label}: ${counts[group]}`} still /><span key={counts[group]} className="menu-count">{counts[group]}</span>
        </button>)}
    </div>}
    <div role="region" aria-label="Other workspaces" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-2">
      <div ref={rows}>
        {!ordered.length && <p className={cn(META, 'px-2')}>No other active workspaces</p>}
        {unknown && chosen.length > 0 && <p className={cn(META, 'px-2 pb-1')}>{UNKNOWN}</p>}
        {ordered.length > 0 && !chosen.length && <div className={cn(META, 'space-y-1 px-2')}>
          <p>{checking ? 'Checking the workspaces…' : unknown ? UNKNOWN : NONE[filter]}</p>
          <button type="button" className="min-h-6 text-primary underline-offset-4 hover:underline" onClick={() => show('all')}>Show all {ordered.length}</button>
        </div>}
        {listed.map(({ entry, state }) => {
          const age = state?.since ? ago(state.since, Math.max(now, terminalsAt)) : undefined;
          return <OtherWorkLink key={entry.id} workspace={entry} title={workspaceTitle(entry, customTitles?.[entry.branchName]?.title)} icon={state?.icon}
            since={age?.short} sinceLong={age?.long} to={workspaceSwitchPath(entry, pathname, places)}
            place={workspacePlaceStatus(places.get(entry.branchName), 0, false, now)}
            tab={openTabs.find(tab => tab === entry.branchName || tab === entry.id)} onSelect={onSelect}
            activity={activityNotes(activity[entry.branchName]).join(', ')} />;
        })}
        {listed.length < chosen.length && <button type="button" className={cn(MENU_ROW, 'text-primary')} onClick={() => setLimit(limit + FIRST_ROWS)}>
          Show {Math.min(FIRST_ROWS, chosen.length - listed.length)} more
        </button>}
      </div>
    </div>
  </>;
});
