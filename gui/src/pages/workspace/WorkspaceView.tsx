import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../../lib/api/client.js';
import { cleanDocumentCatalog, documentCatalogKey } from '../../features/documents/documentsCatalog.js';
import { GoToFileDialog } from '../../features/go-to-file/index.js';
import { workspaceTitle } from '../../lib/content/workspaceTitle.js';
import type { WorkspaceSection } from '../../features/workspace-shell/destinations.js';
import { HeaderPins } from '../../features/workspace-shell/HeaderPins.js';
import { boardOverviewRequests, openInAppBrowser, openWorkspaceArtifact, useCodeWindowOpen } from '../../features/workspace-shell/openRequests.js';
import { useAddRepo } from '../../features/workspace-shell/useAddRepo.js';
import type { RememberBoardPlace } from '../../features/workspace-shell/useWorkspacePlaces.js';
import { PageLookingIcon } from '../../app/OnlyLooking.js';
import { WorkspaceHeader } from '../../features/workspace-shell/WorkspaceHeader.js';
import { branchDrifts, switchBackCommand } from '../../features/worktrees/branchDrift.js';
import type { WorktreeTitleOverride } from '../../features/worktrees/worktreeStore.js';
import { useConfig } from '../../lib/api/config.js';
import { loadWhenShown } from '../../lib/loadWhenShown.js';
import { perfMark } from '../../lib/perfMarks.js';
import type { Feature, WorkspaceStatus } from '../../types.js';
import { arrangePanes } from './arrangePanes.js';
import { ChatPane } from './ChatPane.js';
import { DockSecondWorkspace } from './DockSecondWorkspace.js';
import { MigrationNotice } from './MigrationNotice.js';
import { OpenInEditor } from './OpenInEditor.js';
import { OverviewSection } from './OverviewSection.js';
import { PaneDivider } from './PaneDivider.js';
import { PanelActions } from './PanelActions.js';
import { ReviewSlot } from './ReviewSlot.js';
import type { ShowToast } from './types.js';
import { useAsk } from './useAsk.js';
import { useChatToggle } from './useChatToggle.js';
import { useGoToFile } from './useGoToFile.js';
import { useMigration } from './useMigration.js';
import { usePanes } from './usePanes.js';
import { useRestore } from './useRestore.js';
import { useWorkspaceChecks } from './useWorkspaceChecks.js';
import { WorkspaceMenuItems } from './WorkspaceMenuItems.js';
import { WorkspacePanel } from './WorkspacePanel.js';

// Only for who turned phones on, so nobody else loads it. Without it the header just has one button less.
const ShowOnPhone = loadWhenShown(() => import('./ShowOnPhone.js').then((module) => module.ShowOnPhone), { failed: null });

export interface WorkspaceViewProps {
  customTitles: Record<string, WorktreeTitleOverride>;
  workspaces: Feature[];
  workspaceStatuses: Record<string, WorkspaceStatus>;
  fetchWorkspaces?: () => Promise<void>;
  rememberBoardPlace?: RememberBoardPlace;
  onSelectTab: (id: string, tab: WorkspaceSection) => void;
  handleDeleteWorkspace: (wsName: string) => void;
  /** Opens the archive dialog for a workspace. */
  handleArchiveWorkspace?: (wsName: string) => void;
  /** Restores an archived workspace as active. */
  handleUnarchiveWorkspace?: (wsName: string) => Promise<void>;
  deleteWsLoading: string | null;
  showToast?: ShowToast;
}

/**
 * One workspace: its header, and under it the chat with the open part beside it. Another workspace takes its place without
 * starting over, so what belongs to one workspace carries its id or is keyed by it.
 */
export function WorkspaceView({ workspace, section, customTitles, workspaces, workspaceStatuses, onSelectTab, showToast, ...page }: WorkspaceViewProps & {
  workspace: Feature;
  section: WorkspaceSection;
}) {
  const id = workspace.branchName;
  const phones = useConfig().data?.config.phonePreview?.on === true;
  const archived = Boolean(workspace.archivedAt);
  const status = workspaceStatuses[id];
  const reviewOpen = useCodeWindowOpen(id);
  const onSection = useCallback((next: WorkspaceSection) => onSelectTab(id, next), [onSelectTab, id]);
  useEffect(() => { perfMark('cs:ws-header', { id, tab: section }); }, [id, section]);
  // A press of "Open the Board" that the Board has not taken yet (it may still be loading) is dropped when the person goes
  // anywhere but the Board, so a later visit is not met with it.
  useEffect(() => {
    if (section !== 'board') boardOverviewRequests.discard(id);
  }, [id, section]);

  const { body, setBody, roomBeside, chatHidden, chatPercent, maxChatPercent } = usePanes();
  const shown = arrangePanes({ section, archived, reviewOpen, roomBeside, chatHidden });
  // The open part, right of the chat: Review lies over it, so the two stay side by side.
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  useChatToggle({ section, enabled: !archived, roomBeside, reviewOpen, onSection });

  const checks = useWorkspaceChecks({ workspace, status, onOverview: section === 'overview', paused: reviewOpen });
  const goToFile = useGoToFile({ workspace, repositories: checks.repositories.data, onPulls: section === 'pulls', reviewOpen });
  const ask = useAsk(workspace, roomBeside);
  const addRepo = useAddRepo(showToast);
  const restore = useRestore(id, page.handleUnarchiveWorkspace);
  const migration = useMigration(id, page.fetchWorkspaces, showToast);

  const titleOf = (one: Feature) => workspaceTitle(one, customTitles[one.branchName]?.title);
  const title = titleOf(workspace);
  const headerBranchDrifts = useMemo(
    () => archived ? [] : branchDrifts(checks.repositories.data).map((drift) => ({
      repoName: drift.repoName,
      expected: drift.expected,
      actual: drift.actual,
      switchBackCommand: switchBackCommand(drift),
    })),
    [archived, checks.repositories.data],
  );
  const headerArtifactCatalog = useMemo(() => ({
    queryKey: documentCatalogKey(id),
    fetch: async (signal?: AbortSignal) => cleanDocumentCatalog(
      await apiFetch<unknown>(`/api/workspace/${encodeURIComponent(id)}/documents/catalog`, { signal }),
    ),
  }), [id]);
  return (
    <div className="flex-1 min-h-0 min-w-0 h-full overflow-hidden flex flex-col">
      <WorkspaceHeader
        className={section === 'documents' ? 'hidden md:block' : undefined}
        compact={shown.chat}
        nowLine={section === 'board'}
        workspaceId={id}
        title={title}
        titleMark={!archived && <PageLookingIcon workspace={workspace} workspaces={workspaces} />}
        branchName={title !== id ? id : undefined}
        mode={workspace.mode ?? 'worktree'}
        repoCount={workspace.repos.length}
        changedFiles={status ? status.changedFiles ?? 0 : null}
        warns={!archived}
        branchDrifts={headerBranchDrifts}
        verification={checks.header}
        showProgressInCompact={section === 'overview'}
        showVerificationLabel={section === 'overview'}
        middle={!archived && (
          <HeaderPins
            workspaceId={id}
            activeSection={section}
            artifactCatalog={headerArtifactCatalog}
            onOpenSession={(url, label) => {
              openInAppBrowser(id, { url, title: label });
              onSection('browser');
            }}
            onOpenArtifact={(path, repo) => {
              openWorkspaceArtifact(id, { path, repo });
              onSection('documents');
            }}
            onCiteInChat={(citation) => void ask.askInChat(citation)}
          />
        )}
        actions={!archived && <>
          <OpenInEditor workspaceId={id} showToast={showToast} />
          {phones && <ShowOnPhone key={workspace.id} workspaceId={workspace.id} showToast={showToast} />}
          <DockSecondWorkspace workspaceId={id} workspaces={workspaces} titleOf={titleOf} />
        </>}
        menuItems={<WorkspaceMenuItems workspace={workspace} restore={restore} onArchive={page.handleArchiveWorkspace}
          onDelete={page.handleDeleteWorkspace} deleting={page.deleteWsLoading === id} showToast={showToast} />}
      />
      <div ref={setBody} className="flex min-h-0 flex-1 flex-col md:flex-row">
        {!archived && <ReviewSlot key={id} workspace={workspace} section={section} cover={shown.reviewBeside && panel ? panel : body}
          placement={shown.reviewPlacement} roomBeside={roomBeside} ask={ask} onSection={onSection} showToast={showToast} />}
        {shown.chat && <ChatPane workspaceId={id} beside={shown.panel} noRoomForReview={section === 'chat' && !roomBeside && !reviewOpen} />}
        {shown.chat && shown.panel && <PaneDivider body={body} percent={chatPercent} maxPercent={maxChatPercent} />}
        {shown.panel && (
          <WorkspacePanel
            ref={setPanel}
            style={{ flex: shown.chat ? `0 0 ${100 - chatPercent}%` : '1 1 100%' }}
            workspace={workspace}
            section={section}
            actions={<PanelActions workspaceId={id} section={section} archived={archived} roomBeside={roomBeside} chatHidden={chatHidden} onSection={onSection} />}
            overview={<OverviewSection key={id} workspace={workspace} checks={checks} addRepo={addRepo} migration={migration}
              onSection={onSection} onChanged={page.fetchWorkspaces} showToast={showToast} />}
            migration={<MigrationNotice migration={migration} />}
            ask={ask}
            goToFile={goToFile}
            restore={restore}
            rememberBoardPlace={page.rememberBoardPlace}
            showToast={showToast}
          />
        )}
      </div>
      {/* Archived work has returned its worktrees: there are no files to go to. */}
      {!archived && <GoToFileDialog key={id} workspaceId={id} openRequestSeq={goToFile.openSeq} openFileTarget={goToFile.startAt} onChoose={goToFile.choose} />}
    </div>
  );
}
