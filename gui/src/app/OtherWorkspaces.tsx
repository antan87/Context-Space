import { memo, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Archive, ChevronRight } from 'lucide-react';
import { IconButton } from '../design/index.js';
import type { WorkSummary } from '../../../src/agent/conversation-summary.js';
import { activityNotes, useSessionActivity } from '../features/chat/sessionActivity.js';
import { useLiveSessions } from '../features/chat/useLiveSessions.js';
import { useRunningTerminals } from '../lib/requests/useRunningTerminals.js';
import { workspaceTitle } from '../lib/content/workspaceTitle.js';
import { plainText } from '../lib/plainText.js';
import type { WorkspaceNeeds } from '../features/overview/needsYou.js';
import type { RunningTerminal } from '../lib/requests/terminals.js';
import { workspacePlaceStatus, workspaceSwitchPath, type WorkspacePlaces } from '../features/workspace-shell/workspacePlaces.js';
import type { WorktreeTitleOverride } from '../features/worktrees/worktreeStore.js';
import { workspaceDraftKeys } from '../lib/draftStorage.js';
import { cn } from '../lib/utils.js';
import type { Feature } from '../types.js';
import { requestArchive } from '../lib/places/archiveRequest.js';
import { MENU_ROW } from './menuRow.js';
import { MenuState } from './MenuState.js';
import { LookingIcon, ONLY_LOOKING } from './OnlyLooking.js';
import { useUnsentDrafts } from './useConversationMenuState.js';
import { useWorkSummaries } from './useWorkSummaries.js';
import { groupWorkspaces } from './workGroups.js';
import type { WaitsFor } from './waitingWork.js';
import { workState, type WorkState } from './workState.js';
import { shortAge, useTimeFormat } from '../lib/time.js';

const META = 'text-xs text-muted-foreground';
// A long list is not drawn at once.
const FIRST_ROWS = 30;
const UNKNOWN = 'Could not check what the workspaces do';
const NO_TERMINALS: RunningTerminal[] = [];
const GROUP_HEADER = 'sticky top-0 z-10 flex min-h-8 w-full items-center gap-1.5 px-2 pt-1 text-left text-xs font-semibold text-muted-foreground menu-group-header';

/** For a tooltip, on one line. */
const shorten = (text: string) => {
  const line = plainText(text).replace(/\s+/g, ' ').trim();
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
};

function mergeWorkSummary(polled: WorkSummary | undefined, live: WorkSummary | null | undefined): WorkSummary | null | undefined {
  if (live === undefined) return polled;
  if (!live) {
    if (!polled) return null;
    const latest = Math.max(polled.workedAt ?? 0, polled.lastAt ?? 0);
    return {
      ...(polled.cliAt ? { cliAt: polled.cliAt } : {}),
      ...(latest > 0 ? { workedAt: latest } : {}),
    };
  }
  const workedAt = Math.max(polled?.workedAt ?? 0, polled?.lastAt ?? 0, live.workedAt ?? 0, live.lastAt ?? 0);
  return {
    ...live,
    ...(polled?.cliAt ? { cliAt: polled.cliAt } : {}),
    ...(workedAt > (live.lastAt ?? 0) ? { workedAt } : {}),
    ...(polled?.otherRunning && !live.otherRunning ? { otherRunning: true as const } : {}),
  };
}

/**
 * One line per workspace: its name, when an AI last worked there, and an icon for what goes on. It takes plain values,
 * so a row is drawn again only when something in it changed.
 */
const OtherWorkLink = memo(function OtherWorkLink({ workspace, title, to, place, icon, since, sinceLong, asks, reached, focus, tab, activity, current, looking, quiet, onSelect }: {
  workspace: Feature; title: string; to: string; place: string; icon?: WorkState['icon']; since?: string; sinceLong?: string;
  asks?: string; reached?: string; focus?: string; tab?: string; activity: string; current: boolean; looking: boolean; quiet: boolean; onSelect: () => void;
}) {
  const unsent = useUnsentDrafts(workspaceDraftKeys(workspace).current) !== '';
  const shown = unsent && (!icon || icon === 'Stopped') ? 'Unsent' : (quiet && icon === 'Stopped' ? undefined : icon);
  // The age is that of the AI's work, not of the message that was not sent.
  const words = shown === 'Unsent' ? 'Unsent message' : icon && [icon === 'Question' ? 'Waiting for you' : icon, sinceLong].filter(Boolean).join(', ');
  const row = <Link to={to} onClick={onSelect} data-sidebar-session={tab} aria-label={title} aria-current={current ? 'page' : undefined}
    title={[title, looking && ONLY_LOOKING, asks, words, reached, focus, place].filter(Boolean).join('\n')}
    aria-description={[looking && 'Only looking', words ?? place, asks, reached, focus, activity].filter(Boolean).join(', ')}
    className={cn(MENU_ROW, current ? 'bg-primary/10 font-semibold text-foreground menu-row-current' : quiet ? 'font-normal text-muted-foreground' : '')}>
    <span className="min-w-0 flex-1 truncate">{title}</span>
    {looking && <LookingIcon />}
    {since && shown !== 'Unsent' && !quiet && <span className={cn(META, 'shrink-0 tabular-nums', shown === 'Goal reached' && 'group-focus-within/row:invisible group-hover/row:invisible pointer-coarse:invisible')}>{since}</span>}
    {shown && <MenuState state={shown} words={words} />}
  </Link>;
  if (shown !== 'Goal reached') return row;
  return <div className="group/row relative">
    {row}
    <IconButton label={`Archive ${title}`} icon={<Archive />} onClick={() => requestArchive(workspace.branchName)}
      className="absolute top-1 right-7 opacity-0 focus-visible:opacity-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100" />
  </div>;
});

/**
 * All active workspaces grouped by real AI work (never by visits): Worked on today, Previous 6 days, and folded Other
 * workspaces. It takes plain or stable values so words arriving in the open chat do not redraw the whole list.
 */
export const OtherWorkspaces = memo(function OtherWorkspaces({ workspaces, current, activeIds, places, customTitles, pathname, waits, needs, liveCurrentSummary, looking, openTabs, attentive, now, onSelect }: {
  workspaces: Feature[];
  current: Feature;
  activeIds: string[];
  places: WorkspacePlaces;
  customTitles?: Record<string, WorktreeTitleOverride>;
  pathname: string;
  /** What waits for the person: the text of `waitsText`. */
  waits: string;
  needs?: readonly WorkspaceNeeds[];
  /** The open workspace's live conversation summary, when loaded. */
  liveCurrentSummary?: WorkSummary | null;
  /** The open workspace is only looked at: the person last wrote in another one. */
  looking: boolean;
  openTabs: string[];
  attentive: boolean;
  now: number;
  onSelect: () => void;
}) {
  const { data: summaries, isError: unknown } = useWorkSummaries(activeIds, attentive);
  useTimeFormat();
  const terminals = useRunningTerminals().data;
  const { now: terminalsAt } = useLiveSessions();
  const activity = useSessionActivity();
  const referenceNow = Math.max(now, terminalsAt);
  const entries = useMemo(() => workspaces.filter(entry => !entry.archivedAt), [workspaces]);
  const goalOf = useMemo(() => new Map((needs ?? []).flatMap(({ workspaceId, goal }) => goal ? [[workspaceId, goal]] : [])), [needs]);
  const grouped = useMemo(() => {
    const waitsFor = JSON.parse(waits) as Record<string, WaitsFor>;
    const terminalsOf = new Map<string, RunningTerminal[]>();
    for (const terminal of terminals ?? []) {
      if (terminal.target !== 'shell') terminalsOf.set(terminal.workspace, [...terminalsOf.get(terminal.workspace) ?? [], terminal]);
    }
    const items = entries.map(entry => {
      const polled = summaries?.[entry.branchName];
      const summary = entry === current ? mergeWorkSummary(polled, liveCurrentSummary) : polled;
      const state = workState(
        summary,
        terminalsOf.get(entry.branchName) ?? terminalsOf.get(entry.id) ?? NO_TERMINALS,
        waitsFor[entry.branchName],
        referenceNow,
        goalOf.get(entry.branchName) ?? goalOf.get(entry.id),
      );
      return {
        entry,
        title: workspaceTitle(entry, customTitles?.[entry.branchName]?.title),
        state,
      };
    });
    return groupWorkspaces(items, referenceNow);
  }, [entries, current, summaries, liveCurrentSummary, terminals, referenceNow, waits, customTitles, goalOf]);

  const focusOf = useMemo(() => new Map((needs ?? []).flatMap(({ workspaceId, now: step, current: next }) =>
    step ? [[workspaceId, `Now: ${shorten(step)}`]] : next ? [[workspaceId, `Next up: ${shorten(next.title)}`]] : [])), [needs]);

  const [unfolded, setUnfolded] = useState(false);
  const [limit, setLimit] = useState(FIRST_ROWS);
  const { today, week, other } = grouped;
  const total = today.length + week.length + other.length;
  const waitsInOther = other.filter(item => item.state?.group === 'needs').length;
  const doneInOther = other.filter(item => item.state?.group === 'done').length;

  const renderRow = (item: { entry: Feature; title: string; state: WorkState | undefined }, quiet: boolean) => {
    const { entry, title, state } = item;
    const age = state?.since ? shortAge(state.since, referenceNow) : undefined;
    // The list is ordered by work, so the number is that of the work. Since when it waits is in the tooltip.
    const worked = state?.lastWorkAt && state.group !== 'working' ? shortAge(state.lastWorkAt, referenceNow) : undefined;
    return <OtherWorkLink key={entry.id} workspace={entry} title={title} icon={state?.icon}
      since={worked?.short} sinceLong={age?.long} to={workspaceSwitchPath(entry, pathname, places)}
      asks={state?.asks && shorten(state.asks)} reached={state?.reached && shorten(state.reached)} focus={focusOf.get(entry.branchName) ?? focusOf.get(entry.id)}
      place={workspacePlaceStatus(places.get(entry.branchName), 0, false, now)}
      tab={openTabs.find(tab => tab === entry.branchName || tab === entry.id)}
      activity={activityNotes(activity[entry.branchName]).join(', ')}
      current={entry === current} looking={looking && entry === current} quiet={quiet} onSelect={onSelect} />;
  };

  const rows = (items: typeof other, quiet: boolean) => <>
    {items.slice(0, limit).map(item => renderRow(item, quiet))}
    {items.length > limit && <button type="button" className={cn(MENU_ROW, 'text-primary')} onClick={() => setLimit(limit + FIRST_ROWS)}>
      Show {Math.min(FIRST_ROWS, items.length - limit)} more
    </button>}
  </>;

  // Until it is known when an AI last worked where, all of them are one open list: a group would say something untrue.
  return <div role="region" aria-label="Workspaces" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-pt-8 px-2 pb-2">
    {unknown && <p className={cn(META, 'px-2 pt-2 pb-1')}>{UNKNOWN}</p>}
    {!total && <p className={cn(META, 'px-2 pt-2')}>No active workspaces</p>}
    {!summaries ? rows([...today, ...week, ...other], false) : <>
    {today.length > 0 && <>
      <div className={GROUP_HEADER}>
        <span>Worked on today</span>
        <span className="ml-auto font-normal tabular-nums">{today.length}</span>
      </div>
      {today.map(item => renderRow(item, false))}
    </>}
    {week.length > 0 && <>
      <div className={GROUP_HEADER}>
        <span>Previous 6 days</span>
        <span className="ml-auto font-normal tabular-nums">{week.length}</span>
      </div>
      {week.map(item => renderRow(item, false))}
    </>}
    {!today.length && !week.length && other.length > 0 && (
      <p className={cn(META, 'px-2 pt-2 pb-1')}>No AI work in the last 7 days</p>
    )}
    {other.length > 0 && <>
      <button type="button" aria-expanded={unfolded} aria-label={`Other workspaces, ${other.length}${waitsInOther ? `, ${waitsInOther} waiting for you` : ''}${doneInOther ? `, ${doneInOther} reached the goal` : ''}`} className={cn(GROUP_HEADER, 'hover:text-foreground')}
        onClick={() => setUnfolded(open => !open)}>
        <ChevronRight size={14} aria-hidden="true" className={cn('shrink-0 transition-transform duration-120 motion-reduce:transition-none', unfolded && 'rotate-90')} />
        <span>Other workspaces</span>
        <span className="ml-auto font-normal tabular-nums">{other.length}</span>
        {!unfolded && doneInOther > 0 && <MenuState state="Goal reached" words={`${doneInOther} reached the goal`} />}
        {!unfolded && waitsInOther > 0 && <MenuState state="Question" words={`${waitsInOther} waiting for you`} />}
      </button>
      {unfolded && rows(other, true)}
    </>}
    </>}
  </div>;
});
