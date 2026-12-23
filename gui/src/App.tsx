import { lazy, Suspense, useEffect } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ALL_WORK_PATH, isAllWorkPath } from './app/allWorkPath.js';
import { AppSidebar } from './app/AppSidebar.js';
import { StartupScreen } from './app/StartupScreen.js';
import { ToastStack } from './app/ToastStack.js';
import { UpdateNotice } from './app/UpdateNotice.js';
import { useAppConfig } from './app/useAppConfig.js';
import { useAppUpdate } from './app/useAppUpdate.js';
import { useDropArchivedTabs } from './app/useDropArchivedTabs.js';
import { useReviewExit } from './app/useReviewExit.js';
import { useToasts } from './app/useToasts.js';
import { useWorkspaceList } from './app/useWorkspaceList.js';
import { useWorkspaceRemoval } from './app/useWorkspaceRemoval.js';
import { useWorkspaceRoute } from './app/useWorkspaceRoute.js';
import { VsCodeShell } from './app/VsCodeShell.js';
import { defaultWorkspaceTarget } from './app/workspaceList.js';
import { BRAND_NAME, GITHUB_RELEASE_URL } from './brand.js';
import { Spinner } from './design/index.js';
import { ChatAttentionCards } from './features/chat/ChatAttentionCards.js';
import { ChatDock } from './features/chat/ChatDock.js';
import { ChatHome } from './features/chat/ChatHome.js';
import { parseWorkspacePath } from './features/chat/chatRoute.js';
import { floatingChatStore } from './features/chat/floatingChatStore.js';
import { workspaceTitle } from './features/overview/workspaceTitle.js';
import { SetupPage } from './features/setup/SetupPage.js';
import { HOME_LABEL } from './features/workspace-shell/destinations.js';
import { useWorkspacePlaces } from './features/workspace-shell/useWorkspacePlaces.js';
import { useWorkspaceShortcuts } from './features/workspace-shell/useWorkspaceShortcuts.js';
import { useWorktreeNavigationState } from './features/worktrees/worktreeStore.js';
import { apiFetch } from './lib/api/client.js';
import { perfMarkOnce } from './lib/perfMarks.js';
import { cn } from './lib/utils.js';

// Route-level code splitting: each page (and its dependency subtree, e.g. the
// markdown pipeline under WorkspacesPage) loads on first navigation instead of
// inflating the initial bundle.
const DashboardPage = lazy(() => import('./pages/DashboardPage.js').then((m) => ({ default: m.DashboardPage })));
const ProjectsPage = lazy(() => import('./pages/ProjectsPage.js').then((m) => ({ default: m.ProjectsPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage.js').then((m) => ({ default: m.SettingsPage })));
const SkillsPage = lazy(() => import('./pages/SkillsPage.js').then((m) => ({ default: m.SkillsPage })));
const AgentsPage = lazy(() => import('./pages/AgentsPage.js').then((m) => ({ default: m.AgentsPage })));
const WorkroomsPage = lazy(() => import('./pages/WorkroomsPage.js').then((m) => ({ default: m.WorkroomsPage })));
const StartWorkPage = lazy(() => import('./pages/StartWorkPage.js').then((m) => ({ default: m.StartWorkPage })));
// The design page: every piece and card in each state. Hidden: nothing links to it.
const DesignPage = lazy(() => import('./pages/DesignPage.js').then((m) => ({ default: m.DesignPage })));

const StrategiesPage = lazy(() => import('./pages/StrategiesPage.js').then((m) => ({ default: m.StrategiesPage })));
const WorkspacesPage = lazy(() => import('./pages/WorkspacesPage.js').then((m) => ({ default: m.WorkspacesPage })));
const GettingStartedPage = lazy(() =>
  import('./features/guide/GettingStartedPage.js').then((m) => ({ default: m.GettingStartedPage })),
);

const isVsCode = new URLSearchParams(window.location.search).get('env') === 'vscode';

function AppInner() {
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
  useEffect(() => { if (config) perfMarkOnce('cs:shell'); }, [config]);

  const {
    workspaces, activeWorkspaces, workspacesLoading, workspaceStatuses, checkedWorkspaceCount, statusesComplete, statusesError, retryStatuses, refresh,
  } = useWorkspaceList({ ready: Boolean(config) && configExists && !configLoading, statusShown: onStatusRoute });
  const { customTitles } = useWorktreeNavigationState();
  const namedWorkspace = workspaces.find((workspace) => workspace.branchName === currentWorkspace);
  const title = namedWorkspace
    ? `${workspaceTitle(namedWorkspace, customTitles[namedWorkspace.branchName]?.title)} · ${BRAND_NAME}`
    : onAllWorkRoute ? `All work · ${BRAND_NAME}` : onHomeRoute ? `${HOME_LABEL} · ${BRAND_NAME}` : `${BRAND_NAME} Dashboard`;
  const { places, rememberBoardPlace } = useWorkspacePlaces();
  useWorkspaceShortcuts(workspaces, places);
  useDropArchivedTabs(workspaces);
  const { activeWsId, setActiveWsId, subTab } = useWorkspaceRoute();
  const removal = useWorkspaceRemoval({ workspaces, activeWsId, refresh, showToast });

  const executeTerminal = async (command: string) => {
    if (!activeWsId) return;
    const ws = workspaces.find(w => w.branchName === activeWsId);
    if (!ws) return;
    if (isVsCode) {
      window.parent.postMessage({
        type: 'executeTerminalCommand',
        command,
        cwd: ws.workspacePath
      }, '*');
      return;
    }
    try {
      await apiFetch(`/api/workspace/${encodeURIComponent(ws.branchName)}/terminal`, {
        method: 'POST',
        body: JSON.stringify({ command }),
      });
    } catch (e) {
      showToast(`Terminal error: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };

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

  if (isVsCode) {
    return (
      <VsCodeShell
        activeWsId={activeWsId}
        setActiveWsId={setActiveWsId}
        appVersion={update.appVersion}
        workspaces={activeWorkspaces}
        executeTerminal={executeTerminal}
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

  const workspacesPage = (
    <WorkspacesPage
      customTitles={customTitles}
      workspaces={workspaces}
      workspaceStatuses={workspaceStatuses}
      workspacesLoading={workspacesLoading}
      fetchWorkspaces={refresh}
      selectedId={activeWsId}
      rememberBoardPlace={rememberBoardPlace}
      subTab={subTab}
      onSelect={(id) => navigate(`/workspaces/${encodeURIComponent(id)}`)}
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
            onDownload={() => { void update.download(); }}
            onRestart={() => { void update.restart(); }}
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
        <Suspense
          fallback={
            <div className="flex justify-center py-20">
              <Spinner className="size-6" />
            </div>
          }
        >
          <Routes>
            <Route path="/" element={<ChatHome workspaces={activeWorkspaces} loading={workspacesLoading} ready={Boolean(config)} fallback={dashboardPage} />} />
            <Route path={ALL_WORK_PATH} element={allWorkPage} />
            <Route path="/overview" element={dashboardPage} />
            <Route path="/dashboard" element={dashboardPage} />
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

