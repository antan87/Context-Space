import { Suspense, useEffect, type ComponentType } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ALL_WORK_PATH, isAllWorkPath } from './lib/places/allWorkPath.js';
import { AppSidebar } from './app/AppSidebar.js';
import { StartupScreen } from './app/StartupScreen.js';
import { StartArtifactsNotice } from './features/workspace-launch/StartArtifactsNotice.js';
import { ToastStack } from './app/ToastStack.js';
import { UpdateNotice } from './app/UpdateNotice.js';
import { useAppConfig } from './app/useAppConfig.js';
import { useAppEventBus } from './lib/api/useAppEventBus.js';
import { useAppUpdate } from './app/useAppUpdate.js';
import { useDropArchivedTabs } from './app/useDropArchivedTabs.js';
import { useReviewExit } from './app/useReviewExit.js';
import { useToasts } from './app/useToasts.js';
import { useWorkspaceList } from './app/useWorkspaceList.js';
import { useWorkspaceRemoval } from './app/useWorkspaceRemoval.js';
import { useWorkspaceRoute } from './app/useWorkspaceRoute.js';
import { defaultWorkspaceTarget } from './app/workspaceList.js';
import { BRAND_NAME, GITHUB_RELEASE_URL } from './lib/brand.js';
import { Spinner } from './design/index.js';
import { ChatAttentionCards } from './features/chat/ChatAttentionCards.js';
import { ChatDock } from './features/chat/ChatDock.js';
import { LoadFailed } from './components/LoadFailed.js';
import { ChatHome } from './features/chat/ChatHome.js';
import { parseWorkspacePath } from './lib/places/chatRoute.js';
import { floatingChatStore } from './lib/places/floatingChatStore.js';
import { workspaceTitle } from './lib/content/workspaceTitle.js';
import { HOME_LABEL } from './features/workspace-shell/destinations.js';
import { useWorkspacePlaces } from './features/workspace-shell/useWorkspacePlaces.js';
import { useWorkspaceShortcuts } from './features/workspace-shell/useWorkspaceShortcuts.js';
import { useWorktreeNavigationState } from './features/worktrees/worktreeStore.js';
import { loadWhenShown } from './lib/loadWhenShown.js';
import { perfMarkOnce } from './lib/perfMarks.js';
import { useTellHere } from './app/useTellHere.js';
import { useTimeFormat } from './lib/time.js';
import { cn } from './lib/utils.js';

const pageSpinner = (
  <div className="flex justify-center py-20">
    <Spinner className="size-6" />
  </div>
);
/** Set once the app is on screen. From then on the page you leave stays until the next one has arrived. */
let appShown = false;
const page = <P extends object>(load: () => Promise<ComponentType<P>>) => loadWhenShown(load, { loading: pageSpinner, keepScreen: () => appShown });

// Route-level code splitting: each page (and its dependency subtree, e.g. the
// markdown pipeline under WorkspacesPage) loads on first navigation instead of
// inflating the initial bundle.
const DashboardPage = page(() => import('./pages/DashboardPage.js').then((m) => m.DashboardPage));
const BoardsPage = page(() => import('./features/dashboard/BoardsPage.js').then((m) => m.BoardsPage));
const ProjectsPage = page(() => import('./pages/ProjectsPage.js').then((m) => m.ProjectsPage));
const SettingsPage = page(() => import('./pages/SettingsPage.js').then((m) => m.SettingsPage));
const SkillsPage = page(() => import('./pages/SkillsPage.js').then((m) => m.SkillsPage));
const AgentsPage = page(() => import('./pages/AgentsPage.js').then((m) => m.AgentsPage));
const WorkroomsPage = page(() => import('./pages/WorkroomsPage.js').then((m) => m.WorkroomsPage));
const UsagePage = page(() => import('./pages/UsagePage.js').then((m) => m.UsagePage));
// Seen once, on a new computer. It takes the whole window, outside the pages' Suspense.
const SetupPage = loadWhenShown(() => import('./features/setup/SetupPage.js').then((m) => m.SetupPage), {
  loading: pageSpinner, failed: <div className="mx-auto max-w-sm py-20"><LoadFailed /></div>,
});
const StartWorkPage = page(() => import('./pages/StartWorkPage.js').then((m) => m.StartWorkPage));
// The design page: every piece and card in each state. Hidden: nothing links to it.
const DesignPage = page(() => import('./pages/DesignPage.js').then((m) => m.DesignPage));

const StrategiesPage = page(() => import('./pages/StrategiesPage.js').then((m) => m.StrategiesPage));
const WorkspacesPage = page(() => import('./pages/WorkspacesPage.js').then((m) => m.WorkspacesPage));
const GettingStartedPage = page(() => import('./features/guide/GettingStartedPage.js').then((m) => m.GettingStartedPage));

function AppInner() {
  useEffect(() => { appShown = true; }, []);
  useTimeFormat();
  const navigate = useNavigate();
  const location = useLocation();
  const onAllWorkRoute = isAllWorkPath(location.pathname);
  const onHomeRoute = ['/', '/overview', '/dashboard'].includes(location.pathname);
  const onStatusRoute = onAllWorkRoute || onHomeRoute || location.pathname.startsWith('/workspaces');
  const currentWorkspace = parseWorkspacePath(location.pathname)?.workspace ?? null;
  useReviewExit(currentWorkspace, onAllWorkRoute);

  const { toasts, showToast, dismissToast } = useToasts();
  const update = useAppUpdate(showToast);
  const settings = useAppConfig({ onLoaded: () => void update.refresh(), onSaved: () => void refresh() });
  const { config, configExists, configLoading } = settings;
  useTellHere(config?.phonePreview?.on === true);
  const appReady = Boolean(config) && configExists && !configLoading;
  useAppEventBus(appReady);
  useEffect(() => { if (config) perfMarkOnce('cs:shell'); }, [config]);

  const {
    workspaces, activeWorkspaces, workspacesLoading, workspaceStatuses, checkedWorkspaceCount, statusesComplete, statusesError, retryStatuses, refresh,
  } = useWorkspaceList({ ready: appReady, statusShown: onStatusRoute });
  const { customTitles } = useWorktreeNavigationState();
  const namedWorkspace = workspaces.find((workspace) => workspace.branchName === currentWorkspace);
  const title = namedWorkspace
    ? `${workspaceTitle(namedWorkspace, customTitles[namedWorkspace.branchName]?.title)} · ${BRAND_NAME}`
    : onAllWorkRoute ? `All work · ${BRAND_NAME}` : onHomeRoute ? `${HOME_LABEL} · ${BRAND_NAME}` : location.pathname.startsWith('/dashboards') ? `Dashboards · ${BRAND_NAME}` : location.pathname === '/usage' ? `AI accounts & usage · ${BRAND_NAME}` : `${BRAND_NAME} Dashboard`;
  const { places, rememberBoardPlace } = useWorkspacePlaces();
  useWorkspaceShortcuts(workspaces, places);
  useDropArchivedTabs(workspaces);
  const { activeWsId, subTab } = useWorkspaceRoute();
  const removal = useWorkspaceRemoval({ workspaces, activeWsId, refresh, showToast });

  if (!configExists && config) {
    return (
      <SetupPage
        initialConfig={config}
        suggested={settings.defaultPaths}
        platform={settings.serverPlatform}
        adapters={settings.adapters}
        onComplete={(saved) => {
          settings.completeSetup(saved);
          void refresh();
        }}
      />
    );
  }

  if (configLoading || !config) {
    return <StartupScreen onRetry={configLoading ? undefined : () => { void settings.reload(); }} />;
  }

  const dashboardPage = (
    <DashboardPage
      customTitles={customTitles}
      workspaces={activeWorkspaces}
      totalWorkspaceCount={workspaces.length}
      workspaceStatuses={workspaceStatuses}
      workspacesLoading={workspacesLoading}
      checkedWorkspaceCount={checkedWorkspaceCount}
      statusesComplete={statusesComplete}
      statusesError={statusesError}
      onRetryStatuses={retryStatuses}
      places={places}
      onNewWorkspace={() => navigate('/new')}
    />
  );

  const guidePage = (
    <GettingStartedPage
      config={config}
      onCreateWorkspace={() => navigate('/new')}
      onModifySettings={() => navigate('/settings')}
    />
  );

  const startWorkPage = <StartWorkPage />;
  const projectsPage = <ProjectsPage />;
  const boardsPage = <BoardsPage workspaces={activeWorkspaces} customTitles={customTitles} />;

  const workspacesPage = (
    <WorkspacesPage
      customTitles={customTitles}
      workspaces={workspaces}
      workspaceStatuses={workspaceStatuses}
      fetchWorkspaces={refresh}
      selectedId={activeWsId}
      rememberBoardPlace={rememberBoardPlace}
      subTab={subTab}
      onSelectTab={(id, tab) => navigate(`/workspaces/${encodeURIComponent(id)}/${tab}`)}
      handleDeleteWorkspace={removal.askToDelete}
      handleArchiveWorkspace={removal.askToArchive}
      handleUnarchiveWorkspace={removal.restore}
      deleteWsLoading={removal.deleteWsLoading}
      showToast={showToast}
    />
  );

  const strategiesPage = <StrategiesPage showToast={showToast} />;
  const skillsPage = <SkillsPage showToast={showToast} />;
  const agentsPage = <AgentsPage showToast={showToast} />;
  const workroomsPage = <WorkroomsPage workspaces={activeWorkspaces} showToast={showToast} />;

  const settingsPage = (
    <SettingsPage
      workspaces={workspaces}
      config={config} setConfig={settings.edit} saveStatus={settings.saveStatus} saveError={settings.saveError} adapters={settings.adapters}
      saveAppConfig={settings.saveAppConfig}
      showToast={showToast}
      onToolUpdated={() => { void update.refresh(); }}
    />
  );

  const { openTabs: sessionTabs, activeTab: lastChat } = floatingChatStore.getState();
  const defaultWorkspaceBranch = defaultWorkspaceTarget(activeWorkspaces.map((workspace) => workspace.branchName), activeWsId, lastChat, sessionTabs);
  const isWorkspaceRoute = location.pathname.startsWith('/workspaces');

  return (
    <AppSidebar
        defaults={{ config, hasDraft: settings.settingsDirty, save: settings.saveDefaults, saveStatus: settings.saveStatus, saveError: settings.saveError }}
        customTitles={customTitles}
        places={places}
        appVersion={update.appVersion}
        workspaces={workspaces}
        workspaceStatuses={workspaceStatuses}
        workspacesLoading={workspacesLoading}
        onRestore={removal.restore}
        onCheckForUpdates={() => { void update.checkNow(); }}
        checkingForUpdates={update.checking}
        updateFailed={update.updateStep === 'error'}
        updateNotice={update.offered ? (
          <UpdateNotice
            currentVersion={update.offered.currentVersion}
            latestVersion={update.offered.latestVersion}
            step={update.updateStep}
            progress={update.offered.progress}
            error={update.offered.error}
            releaseNotes={update.offered.releaseNotes}
            releaseUrl={update.offered.releaseUrl || GITHUB_RELEASE_URL}
            canInstall={update.canInstall}
            busy={update.updatingApp}
            activeWork={update.activeWork}
            activeWorkCheckError={update.activeWorkCheckError}
            confirmingBusyRestart={update.confirmingBusyRestart}
            waitingToRestart={update.waitingToRestart}
            onDownload={() => { void update.download(); }}
            onRestart={() => { void update.restart(); }}
            onRestartWhenIdle={update.restartWhenIdle}
            onRestartAnyway={() => { void update.restartAnyway(); }}
            onRetryActiveWorkCheck={() => { void update.retryActiveWorkCheck(); }}
            onCancelRestartWait={update.cancelRestartWait}
            onLater={update.putOff}
          />
        ) : undefined}
      >

      {allWorkPage => <>
      {/* Main Content Area */}
      <main aria-label={onAllWorkRoute ? 'All work' : undefined}
        className={cn('flex-1 min-h-0 min-w-0', isWorkspaceRoute ? 'overflow-hidden flex flex-col' : 'overflow-y-auto', onAllWorkRoute && 'not-dark:bg-card', !isWorkspaceRoute && !onAllWorkRoute && 'p-3 sm:p-5 lg:p-6')}>
        {/* Checking for updates lives beside the version in the sidebar. This bar appears only when a check failed. */}
        {update.checkError && (
          <div className="mb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-border bg-card/50 px-3 py-2.5 text-xs">
            <p className="min-w-0 truncate text-destructive-foreground" role="alert">Could not check for updates: {update.checkError}</p>
            <button
              onClick={() => { void update.checkNow(); }}
              disabled={update.checking}
              className="shrink-0 rounded-md border border-border px-3 py-1.5 font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              Check again
            </button>
          </div>
        )}
        <StartArtifactsNotice card={!isWorkspaceRoute} workspace={currentWorkspace} titleOf={(id) => {
          const created = workspaces.find((workspace) => workspace.id === id || workspace.branchName === id);
          return created ? workspaceTitle(created, customTitles[created.branchName]?.title) : id;
        }} />
        <Suspense fallback={pageSpinner}>
          <Routes>
            <Route path="/" element={<ChatHome workspaces={activeWorkspaces} loading={workspacesLoading} ready={Boolean(config)} fallback={dashboardPage} />} />
            <Route path={ALL_WORK_PATH} element={allWorkPage} />
            <Route path="/overview" element={dashboardPage} />
            <Route path="/dashboard" element={dashboardPage} />
            <Route path="/dashboards" element={boardsPage} />
            <Route path="/dashboards/:boardId" element={boardsPage} />
            <Route path="/guide" element={guidePage} />
            <Route path="/create" element={startWorkPage} />
            <Route path="/new" element={startWorkPage} />
            <Route path="/projects" element={projectsPage} />
            <Route
              path="/workspaces"
              element={
                defaultWorkspaceBranch ? (
                  <Navigate to={`/workspaces/${encodeURIComponent(defaultWorkspaceBranch)}`} replace />
                ) : (
                  <Navigate to="/new" replace />
                )
              }
            />
            <Route path="/workspaces/:workspaceId" element={workspacesPage} />
            <Route path="/workspaces/:workspaceId/:tab" element={workspacesPage} />
            <Route path="/skills" element={skillsPage} />
            <Route path="/agents" element={agentsPage} />
            <Route path="/workrooms" element={workroomsPage} />
            <Route path="/settings" element={settingsPage} />
            <Route path="/usage" element={<UsagePage />} />
            <Route path="/design" element={<DesignPage />} />
            <Route path="/workflows" element={strategiesPage} />
            <Route path="/strategies" element={strategiesPage} />
            <Route path="*" element={<Navigate to="/overview" replace />} />
          </Routes>
        </Suspense>
      </main>

      {removal.dialogs}

      <ChatDock workspaces={activeWorkspaces} />
      <div hidden={onAllWorkRoute}>
        <ChatAttentionCards workspaces={activeWorkspaces} customTitles={customTitles} title={title} />
      </div>

      <ToastStack
        toasts={toasts}
        onDismiss={dismissToast}
      />
      </>}
    </AppSidebar>
  );
}

export default function App() {
  return (
    <HashRouter>
      <AppInner />
    </HashRouter>
  );
}

