import type { CSSProperties, ReactNode, Ref } from 'react';
import { useLocation } from 'react-router-dom';
import { Spinner } from '../../design/index.js';
import { StepsView } from '../../features/chat/StepsView.js';
import { floatingChatStore } from '../../features/chat/floatingChatStore.js';
import { GoalPage } from '../../features/goal/GoalPage.js';
import { PullRequestsView } from '../../features/pulls/PullRequestsView.js';
import { SavedSessions } from '../../features/sessions/SavedSessions.js';
import { WorkspaceSkillsTab } from '../../features/skills/WorkspaceSkillsTab.js';
import { ArchivedNotice, ArchivedWorkspaceView } from '../../features/workspace-shell/ArchivedWorkspaceView.js';
import { ARCHIVED_RECORD_LABEL, SECTION_LABELS, type WorkspaceSection } from '../../features/workspace-shell/destinations.js';
import type { RememberBoardPlace } from '../../features/workspace-shell/useWorkspacePlaces.js';
import { loadWhenShown } from '../../lib/loadWhenShown.js';
import { cn } from '../../lib/utils.js';
import type { Feature } from '../../types.js';
import type { ShowToast } from './types.js';
import type { Ask } from './useAsk.js';
import type { GoToFile } from './useGoToFile.js';
import type { Restore } from './useRestore.js';

// React Flow is only needed once the Board is opened, so it loads then, in a chunk of its own.
const loadingNotice = (text: string) => (
  <div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
    <Spinner role="presentation" aria-hidden="true" className="size-4" />{text}
  </div>
);
const BoardSection = loadWhenShown(() => import('../../features/board/BoardSection.js').then((module) => module.BoardSection), { loading: loadingNotice('Loading the board') });
const Insights = loadWhenShown(() => import('../../features/dashboard/DashboardPage.js').then((module) => module.default), { loading: loadingNotice('Loading insights') });
const DocumentsPage = loadWhenShown(() => import('../../features/documents/DocumentsPage.js').then((module) => module.DocumentsPage), { loading: loadingNotice('Loading artifacts') });
const BrowserView = loadWhenShown(() => import('../../features/browser/BrowserView.js').then((module) => module.BrowserView), { loading: loadingNotice('Loading browser') });

// Per workspace, the sections already opened. Module scope keeps them across route changes in a session.
const openedByWorkspace = new Map<string, Set<WorkspaceSection>>();
function sectionsOpened(workspaceId: string, section: WorkspaceSection): Set<WorkspaceSection> {
  let opened = openedByWorkspace.get(workspaceId);
  if (!opened) { opened = new Set(); openedByWorkspace.set(workspaceId, opened); }
  return opened.add(section);
}

/** The open part of the workspace: the Board, the Artifacts, or one of the pages that scroll. */
export function WorkspacePanel({ ref, style, workspace, section, actions, overview, migration, ask, goToFile, restore, rememberBoardPlace, showToast }: {
  ref: Ref<HTMLDivElement>;
  style: CSSProperties;
  workspace: Feature;
  section: WorkspaceSection;
  /** The buttons that widen and close the part. */
  actions: ReactNode;
  /** The Overview of an active workspace. */
  overview: ReactNode;
  /** The offer to upgrade a workspace from an earlier version. The Overview shows it itself, in its settings. */
  migration: ReactNode;
  ask: Ask;
  goToFile: GoToFile;
  restore: Restore;
  rememberBoardPlace?: RememberBoardPlace;
  showToast?: ShowToast;
}) {
  const { search } = useLocation();
  const id = workspace.branchName;
  const archived = Boolean(workspace.archivedAt);
  const opened = sectionsOpened(id, section);
  const label = archived && section === 'overview' ? ARCHIVED_RECORD_LABEL : SECTION_LABELS[section];
  const Title = section === 'overview' ? 'h2' : 'p';
  // The Board, Artifacts, and Browser fill the panel and carry the buttons in their own toolbar, so no row is spent on a title.
  const fills = section === 'board' || section === 'documents' || section === 'browser';
  const filling = {
    workspaceId: id, workspacePath: workspace.workspacePath, workspaceName: workspace.name,
    panelActions: actions, readOnly: archived, askInCLI: archived ? undefined : ask.askAbout,
  };
  return (
    <div ref={ref} className="relative flex min-w-0 flex-1 flex-col" style={style}>
      {!fills && section !== 'chat' && (
        <div className="z-10 flex shrink-0 items-center gap-0.5 border-b border-border/60 bg-background/95 px-6 py-1.5 backdrop-blur">
          {/* The overview is named here. Other panels have headings in their content, with the same region name. */}
          <Title className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">{label}</Title>
          {actions}
        </div>
      )}
      {archived && (
        <div className="px-6 pt-3 shrink-0">
          <ArchivedNotice workspace={workspace} onRestore={() => void restore.restore?.()} restoring={restore.restoring} />
        </div>
      )}
      {/* The canvas pans and zooms on its own, so it is not inside the page's scroll. It stays mounted once opened, so coming back
          keeps where it was looking. */}
      {opened.has('board') && (
        <div role="region" aria-label={SECTION_LABELS.board} hidden={section !== 'board'} className="min-h-0 flex-1">
          <BoardSection key={id} {...filling} active={section === 'board'} rememberPlace={rememberBoardPlace} />
        </div>
      )}
      {opened.has('documents') && (
        <div role="region" aria-label={SECTION_LABELS.documents} hidden={section !== 'documents'}
          className={cn('min-h-0 flex-1', section === 'documents' && 'flex flex-col')}>
          <DocumentsPage key={id} {...filling} active={section === 'documents'} />
        </div>
      )}
      {opened.has('browser') && (
        <div role="region" aria-label={SECTION_LABELS.browser} hidden={section !== 'browser'}
          className={cn('min-h-0 flex-1', section === 'browser' && 'flex flex-col')}>
          <BrowserView key={id} workspaceId={id} active={section === 'browser'} panelActions={actions} askInCLI={filling.askInCLI} />
        </div>
      )}
      <div hidden={fills} className="min-h-0 flex-1 overflow-y-auto">
        <div className={section === 'overview' && !archived ? 'min-h-full bg-muted/40' : 'px-6 pb-12 pt-5'}>
          {section !== 'overview' && migration}
          <div role="region" aria-label={label} className="pb-6">
            {section === 'overview' && (archived ? <ArchivedWorkspaceView workspace={workspace} /> : overview)}
            {section === 'sessions' && <SavedSessions ws={workspace} showToast={showToast} onOpenChat={() => floatingChatStore.openCli(id)} />}
            {section === 'skills' && <WorkspaceSkillsTab ws={workspace} showToast={showToast} />}
            {section === 'goal' && <GoalPage key={id} workspaceId={id} />}
            {section === 'steps' && <StepsView key={id} workspaceId={id} turnKey={new URLSearchParams(search).get('turn')} helperId={new URLSearchParams(search).get('helper')} />}
            {section === 'insights' && !archived && <Insights key={id} workspaceId={id} onAsk={(text) => void ask.askInChat(text)} />}
            {section === 'pulls' && (
              <PullRequestsView
                key={id}
                workspaceId={id}
                active
                onAsk={archived ? undefined : (text) => void ask.askInChat(text)}
                canMerge={!archived}
                onOpenGoToFile={archived ? undefined : goToFile.open}
                onShownPrChange={goToFile.onShownPull}
                jump={goToFile.jump}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
