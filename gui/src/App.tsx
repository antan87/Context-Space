import { dropConversationDrafts } from './features/chat/conversationDrafts.js';
import { lineNoteDraftStore } from './features/changes/lineNoteDrafts.js';
import { workspaceDraftKeys } from './lib/draftStorage.js';
import { lazy, Suspense, useState, useEffect, useRef, useMemo } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AppSidebar } from './app/AppSidebar.js';
import type { DefaultValues } from './app/SettingsMenu.js';
import { ALL_WORK_PATH, isAllWorkPath } from './app/allWorkPath.js';
import { UpdateNotice } from './app/UpdateNotice.js';
import { defaultWorkspaceTarget } from './app/workspaceList.js';
import { ToastStack, type Toast } from './app/ToastStack.js';
import { VsCodeShell } from './app/VsCodeShell.js';
import { SetupPage } from './features/setup/SetupPage.js';
import { folderErrors, saveConfig as postConfig, type ConfigPathsReport } from './features/setup/setupApi.js';
import { TranscriptDialog } from './features/sessions/TranscriptDialog.js';
import { ChatDock } from './features/chat/ChatDock.js';
import { floatingChatStore } from './features/chat/floatingChatStore.js';
import { RUNNING_TERMINALS_KEY } from './features/chat/useRunningTerminals.js';
import { endWorkspaceSession } from './features/workspace-shell/endWorkspaceSession.js';
import { useDropArchivedTabs } from './app/useDropArchivedTabs.js';
import { ChatHome } from './features/chat/ChatHome.js';
import { ChatAttentionCards } from './features/chat/ChatAttentionCards.js';
import { DeleteWorkspaceDialog } from './components/DeleteWorkspaceDialog.js';
import { ArchiveWorkspaceDialog } from './components/ArchiveWorkspaceDialog.js';
import { Spinner } from './design/index.js';
import { StartupScreen } from './app/StartupScreen.js';
import { loadStartupConfig } from './app/startupConfig.js';
import { safeCopyToClipboard } from './lib/clipboard.js';
import { cn } from './lib/utils.js';
import { toErrorMessage } from './lib/errors.js';
import { perfMark, perfMarkOnce } from './lib/perfMarks.js';
import { changesFromResponse } from './features/changes/utils/changesResponse.js';
import { knowledgeRedirect, parseSection, type WorkspaceSection } from './features/workspace-shell/destinations.js';
import { closeCodeWindow, documentRequests } from './features/workspace-shell/openRequests.js';
import { isActiveReviewEntry, readReviewMarker, retireReviewIfWorkspaceChanged, retireReviewToken } from './features/changes/reviewHistory.js';
import { parseWorkspacePath } from './features/chat/chatRoute.js';
import { useWorkspaceShortcuts } from './features/workspace-shell/useWorkspaceShortcuts.js';
import { HOME_LABEL } from './features/workspace-shell/destinations.js';
import { workspaceTitle } from './features/overview/workspaceTitle.js';
import { useWorktreeNavigationState } from './features/worktrees/worktreeStore.js';
import { useWorkspacePlaces } from './features/workspace-shell/useWorkspacePlaces.js';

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
import { API_BASE } from './lib/apiBase.js';
import { apiFetch } from './lib/api/client.js';
import {
  useAiDetect,
  useEditorDetect,
  useRepos,
  useWorkflowTemplates,
  useWorkspaces,
  useWorkspacesStatus,
  type WorkflowTemplate,
} from './lib/api/queries.js';
import { useQueryClient } from '@tanstack/react-query';
// Types canonicalized in ./types.ts — never redeclare them here.
import type {
  AISession,
  DetectedAI,
  DetectedEditor,
  Feature,
  ContextSpaceConfig,
  RepoInfo,
  StorageAdapterMeta,
  TranscriptMessage,
  WorkspaceStatus,
  RepoChangeListing,
  WorkspaceSyncResult,
  ToolStatus,
} from './types.js';
import {
  BRAND_NAME,
  CLI_NAME,
  GITHUB_RELEASE_URL,
  KNOWLEDGE_FILE,
} from './brand.js';

/** A stable empty list, so a hook that depends on the workspaces does not run again on every render while they load. */
const NO_WORKSPACES: Feature[] = [];
const isVsCode = new URLSearchParams(window.location.search).get('env') === 'vscode';
const nativeUpdateBridge = typeof window !== 'undefined' ? (window.contextspaceBridge?.updates || window.nexusBridge?.updates) : undefined;
let toastIdCounter = 0;

/**
 * Starts a load of one kind of workspace data, aborting the previous load of
 * that kind so a slow response cannot land after a newer one.
 */
function beginWorkspaceLoad(loads: Map<string, AbortController>, kind: string): AbortSignal {
  loads.get(kind)?.abort();
  const controller = new AbortController();
  loads.set(kind, controller);
  return controller.signal;
}

/** The last changes, sessions and plan shown for a workspace. */
interface RecentWorkspaceData { changes?: RepoChangeListing[]; sessions?: AISession[] }
const RECENT_WORKSPACE_DATA_LIMIT = 16;

function rememberWorkspaceData(recent: Map<string, RecentWorkspaceData>, wsId: string, data: RecentWorkspaceData): void {
  const merged = { ...recent.get(wsId), ...data };
  recent.delete(wsId);
  recent.set(wsId, merged);
  if (recent.size > RECENT_WORKSPACE_DATA_LIMIT) recent.delete(recent.keys().next().value!);
}

type UiUpdateStatus = {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  downloadUrl?: string | null;
  releaseUrl?: string | null;
  releaseNotes?: string | null;
  nativeStatus?: ContextSpaceDesktopUpdateState['status'];
  progress?: number;
  error?: string | null;
};

function AppInner() {
  const navigate = useNavigate();
  const location = useLocation();
  const onAllWorkRoute = isAllWorkPath(location.pathname);
  const currentWorkspace = parseWorkspacePath(location.pathname)?.workspace ?? null;
  const coveredReview = useRef<ReturnType<typeof readReviewMarker>>(null);
  useEffect(() => {
    if (onAllWorkRoute) {
      const marker = readReviewMarker(location.state);
      coveredReview.current = marker && isActiveReviewEntry(location.state, marker.workspace) ? marker : null;
      return;
    }
    const previousReview = coveredReview.current;
    coveredReview.current = null;
    const leftWorkspace = retireReviewIfWorkspaceChanged(currentWorkspace);
    if (leftWorkspace) closeCodeWindow(leftWorkspace, null);
    // Review's slot is unmounted on All work. Keep its entry for Back and retire it on a workspace exit.
    if (previousReview && previousReview.workspace !== currentWorkspace) {
      retireReviewToken(previousReview.token);
      if (previousReview.workspace !== leftWorkspace) closeCodeWindow(previousReview.workspace, null);
    }
  }, [currentWorkspace, location.state, onAllWorkRoute]);

  // Toast State
  const [toasts, setToasts] = useState<Toast[]>([]);
  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'info', duration = 5000) => {
    const id = `toast-${++toastIdCounter}`;
    setToasts((prev) => [...prev, { id, message, type, duration }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, duration);
  };
  
  // App Config
  const [config, setConfig] = useState<ContextSpaceConfig | null>(null);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [configLoading, setConfigLoading] = useState(true);
  const startupLoad = useRef<AbortController | null>(null);
  const [configExists, setConfigExists] = useState<boolean>(true);
  const [saveStatus, setSaveStatus] = useState<'success' | 'error' | null>(null);
  const [saveError, setSaveError] = useState<{ message: string; fields: ConfigPathsReport | null } | null>(null);
  const [adapters, setAdapters] = useState<StorageAdapterMeta[]>([]);

  // Update Check State
  const [updateStatus, setUpdateStatus] = useState<UiUpdateStatus | null>(null);
  const [appVersion, setAppVersion] = useState('');
  const [defaultPaths, setDefaultPaths] = useState<{ devDir: string; workspacesDir: string } | null>(null);
  const [serverPlatform, setServerPlatform] = useState<string | undefined>(undefined);
  const [updateDeferred, setUpdateDeferred] = useState(false);
  const [updateCheckError, setUpdateCheckError] = useState<string | null>(null);

  // Repos & tool detection come from the shared react-query cache (same data
  // the Projects/Start-work pages read) — one fetch, one source of truth.
  const reposQuery = useRepos();
  // Detection starts about 17 programs (each tool's and editor's --version). Only the strategies page (the inspect
  // assistant) and Settings (the editors) use it here, so the overview and workspaces start without it.
  const detectionShown = /^\/(workflows|strategies|settings)/.test(location.pathname);
  const aiDetectQuery = useAiDetect({ enabled: detectionShown });
  const editorsQuery = useEditorDetect({ enabled: detectionShown });
  const templatesQuery = useWorkflowTemplates();
  const repos: RepoInfo[] = reposQuery.data ?? [];
  const aiAssistants: DetectedAI[] = aiDetectQuery.data ?? [];
  const editors: DetectedEditor[] = editorsQuery.data ?? [];
  const workflowTemplates: WorkflowTemplate[] = templatesQuery.data ?? [];

  // App Autoupdate State
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateStep, setUpdateStep] = useState<'idle' | 'checking' | 'downloading' | 'downloaded' | 'error'>('idle');
  const [workspaceToDelete, setWorkspaceToDelete] = useState<string | null>(null);
  const [workspaceToArchive, setWorkspaceToArchive] = useState<string | null>(null);


  // Workflow Strategy Management State
  const [selectedMgtTemplateId, setSelectedMgtTemplateId] = useState<string | null>(null);
  const [isEditingTemplate, setIsEditingTemplate] = useState(false);
  const [mgtTemplateName, setMgtTemplateName] = useState('');
  const [mgtTemplateContent, setMgtTemplateContent] = useState('');
  const [analysisResult, setAnalysisResult] = useState<string | null>(null);
  const [analyzingTemplate, setAnalyzingTemplate] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [deletingTemplate, setDeletingTemplate] = useState(false);
  const [selectedInspectAssistant, setSelectedInspectAssistant] = useState<string>('antigravity');

  // Default the inspect-assistant to the first launchable detected one —
  // exactly ONCE. A background refetch must never clobber a manual selection.
  const inspectAssistantSeededRef = useRef(false);
  useEffect(() => {
    if (inspectAssistantSeededRef.current || !aiDetectQuery.data) return;
    const firstHarness = aiDetectQuery.data.find((ai) => ai.detected && ai.command);
    if (firstHarness) {
      inspectAssistantSeededRef.current = true;
      setSelectedInspectAssistant(firstHarness.name);
    }
  }, [aiDetectQuery.data]);
  const [suggestedImprovement, setSuggestedImprovement] = useState<string | null>(null);
  const [mgtAnalysisComment, setMgtAnalysisComment] = useState('');

  // Workspaces list + at-a-glance statuses live in the shared react-query
  // cache — the same one the StartWorkPage/ProjectsPage mutations invalidate,
  // so a created or deleted workspace shows up here without manual syncing.
  // Status checks are expensive server-side, so fetch bounded pages only on
  // routes that display them. The overview shows progress until totals settle.
  const onHomeRoute = ['/', '/overview', '/dashboard'].includes(location.pathname);
  const onStatusRoute = onAllWorkRoute || onHomeRoute || location.pathname.startsWith('/workspaces');
  const queryClient = useQueryClient();
  const workspacesQuery = useWorkspaces();
  useEffect(() => { if (config) perfMarkOnce('cs:shell'); }, [config]);
  const statusesQuery = useWorkspacesStatus({
    enabled: Boolean(config) && configExists && !configLoading && onStatusRoute,
    intervalMs: onStatusRoute && (workspacesQuery.data?.length ?? 0) <= 24 ? 15_000 : false,
  });
  const { hasNextPage, isFetching: isFetchingStatuses, isError: statusesError, fetchNextPage } = statusesQuery;
  useEffect(() => {
    if (onStatusRoute && hasNextPage && !isFetchingStatuses && !statusesError) {
      void fetchNextPage();
    }
  }, [onStatusRoute, hasNextPage, isFetchingStatuses, statusesError, fetchNextPage]);
  const workspaces: Feature[] = workspacesQuery.data ?? NO_WORKSPACES;
  const { customTitles } = useWorktreeNavigationState();
  const namedWorkspace = workspaces.find((workspace) => workspace.branchName === currentWorkspace);
  const title = namedWorkspace
    ? `${workspaceTitle(namedWorkspace, customTitles[namedWorkspace.branchName]?.title)} · ${BRAND_NAME}`
    : onAllWorkRoute ? `All work · ${BRAND_NAME}` : onHomeRoute ? `${HOME_LABEL} · ${BRAND_NAME}` : `${BRAND_NAME} Dashboard`;
  const { places, rememberBoardPlace } = useWorkspacePlaces();
  useWorkspaceShortcuts(workspaces, places);
  useDropArchivedTabs(workspacesQuery.data ?? NO_WORKSPACES);
  // Archived workspaces are records: pages that start work only offer active ones.
  const activeWorkspaces = useMemo(() => (workspacesQuery.data ?? []).filter((w) => !w.archivedAt), [workspacesQuery.data]);
  const workspacesLoading = workspacesQuery.isLoading;
  const workspaceStatuses: Record<string, WorkspaceStatus> = Object.assign({},
    ...(statusesQuery.data?.pages.map((page) => page.statuses) ?? []));
  const lastStatusPage = statusesQuery.data?.pages.at(-1);
  const checkedWorkspaceCount = lastStatusPage?.nextOffset ?? lastStatusPage?.total ?? 0;
  const statusesComplete = !statusesQuery.isLoading && !statusesQuery.hasNextPage && !statusesQuery.isError;

  const [activeWsId, setActiveWsId] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<WorkspaceSection>('chat');
  const [sessions, setSessions] = useState<AISession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [activeSession, setActiveSession] = useState<AISession | null>(null);
  const [transcript, setTranscript] = useState<TranscriptMessage[]>([]);
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [gitChanges, setGitChanges] = useState<RepoChangeListing[]>([]);
  const activeWorkspaceRef = useRef<string | null>(null);
  // One in-flight load per kind of workspace data; see beginWorkspaceLoad.
  const workspaceLoadsRef = useRef(new Map<string, AbortController>());
  // Switching back to a recent workspace shows its last data at once while a
  // fresh load runs, instead of an empty view until every request returns.
  const recentWorkspaceDataRef = useRef(new Map<string, RecentWorkspaceData>());
  const [syncLoading, setSyncLoading] = useState<boolean>(false);
  const [syncResults, setSyncResults] = useState<WorkspaceSyncResult[] | null>(null);
  const [deleteWsLoading, setDeleteWsLoading] = useState<string | null>(null);
  const [addRepoLoading, setAddRepoLoading] = useState<boolean>(false);

  // AI toolchain update states
  const [toolsStatus, setToolsStatus] = useState<ToolStatus[]>([]);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [updatingToolId, setUpdatingToolId] = useState<string | null>(null);


  const isSettingsFormValid = (() => {
    if (!config) return false;
    if (!config.devDir || config.devDir.trim() === '' || !config.workspacesDir || config.workspacesDir.trim() === '') return false;
    return true;
  })();

  // Effects moved below helper functions to resolve lexical declaration order

  // ─── API Fetches ────────────────────────────────────────────────────────

  const applyNativeUpdateState = (state: ContextSpaceDesktopUpdateState) => {
    const isAvailable = ['available', 'downloading', 'downloaded', 'error'].includes(state.status)
      && Boolean(state.version);
    setUpdateStatus({
      currentVersion: state.currentVersion,
      latestVersion: state.version || state.currentVersion,
      updateAvailable: isAvailable,
      releaseNotes: state.releaseNotes,
      nativeStatus: state.status,
      progress: state.progress,
      error: state.error,
      releaseUrl: GITHUB_RELEASE_URL,
    });
    setAppVersion(state.currentVersion);
    if (state.status === 'error') {
      setUpdateCheckError(state.error || `${BRAND_NAME} could not check or download the update.`);
    } else if (state.status !== 'checking') {
      setUpdateCheckError(null);
    }
    setUpdatingApp(state.status === 'checking' || state.status === 'downloading');
    setUpdateStep(
      state.status === 'checking' ? 'checking'
        : state.status === 'downloading' ? 'downloading'
          : state.status === 'downloaded' ? 'downloaded'
            : state.status === 'error' ? 'error' : 'idle',
    );
    if (state.status === 'available') setUpdateDeferred(false);
  };

  const fetchUpdateStatus = async (checkNative = true) => {
    try {
      if (nativeUpdateBridge) {
        const initial = await nativeUpdateBridge.getStatus();
        applyNativeUpdateState(initial);
        if (checkNative && initial.status !== 'unsupported') {
          applyNativeUpdateState(await nativeUpdateBridge.check());
        }
        return;
      }
      const res = await fetch(`${API_BASE}/api/update-status`);
      if (res.ok) {
        const data = await res.json();
        setUpdateStatus(data);
        setUpdateCheckError(null);
        if (data.currentVersion) {
          setAppVersion(data.currentVersion);
        }
      } else {
        throw new Error(`Update check failed with HTTP ${res.status}.`);
      }
    } catch (e) {
      setUpdateCheckError(e instanceof Error ? e.message : `${BRAND_NAME} could not check for updates.`);
      console.error('Failed to fetch update status:', e);
    }
  };

  const handleCheckForUpdates = async () => {
    setUpdateCheckError(null);
    // A downloaded update is intentionally protected from another metadata
    // check in the main process. Let the manual check button reopen the
    // optional banner without losing the pending Restart & Install action.
    if (updateStatus?.nativeStatus === 'downloaded') setUpdateDeferred(false);
    await fetchUpdateStatus(true);
  };

  const handleAutoUpdate = async () => {
    if (!nativeUpdateBridge) {
      showToast(`Native installation is available in the ${BRAND_NAME} desktop app. Open the release page to install it.`, 'info');
      return;
    }

    setUpdatingApp(true);
    setUpdateStep('downloading');

    try {
      const nextState = await nativeUpdateBridge.download();
      applyNativeUpdateState(nextState);
      if (nextState.status === 'downloaded') {
        showToast(`Update downloaded. Restart ${BRAND_NAME} when you are ready to install it.`, 'success');
      } else {
        showToast(`Update failed: ${nextState.error || 'The download did not complete.'}`, 'error');
      }
    } catch (err) {
      console.error('Update failed:', err);
      setUpdateStep('error');
      setUpdatingApp(false);
      showToast(`Update failed: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error');
    }
  };

  const handleRestartUpdate = async () => {
    if (!nativeUpdateBridge) return;
    try {
      applyNativeUpdateState(await nativeUpdateBridge.restart());
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      setUpdateStatus((previous) => previous ? {
        ...previous,
        nativeStatus: 'error',
        error: message,
        updateAvailable: Boolean(previous.latestVersion),
      } : previous);
      setUpdateCheckError(message);
      setUpdateStep('error');
      showToast(`Could not restart for update: ${message}`, 'error');
      setUpdatingApp(false);
    }
  };


  const fetchAdapters = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/adapters`);
      const data = await res.json();
      if (data.adapters) {
        setAdapters(data.adapters);
      }
    } catch (e) {
      console.error('Failed to fetch adapters:', e);
    }
  };

  const fetchConfig = async () => {
    startupLoad.current?.abort();
    const controller = new AbortController();
    startupLoad.current = controller;
    setConfigLoading(true);
    try {
      const data = await loadStartupConfig(controller.signal);
      if (controller.signal.aborted) return;
      void fetchAdapters();
      void fetchUpdateStatus();
      // Queries started alongside config may have exhausted their own retries.
      void queryClient.invalidateQueries({ predicate: (query) => query.state.status === 'error' });
      setSettingsDirty(false);
      setConfig(data.config);
      setConfigExists(data.exists);
      setServerPlatform(typeof data.platform === 'string' ? data.platform : undefined);

      if (!(data.exists && data.config.devDir)) {
        setDefaultPaths({
          devDir: data.suggested?.devDir || data.config.devDir || '',
          workspacesDir: data.suggested?.workspacesDir || data.config.workspacesDir || '',
        });
        setConfig({
          version: '1.0.0',
          devDir: '',
          workspacesDir: '',
          defaultAssistant: null,
          scanDepth: 2,
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) console.error(error);
    } finally {
      if (!controller.signal.aborted) setConfigLoading(false);
    }
  };

  const submitConfig = async (patch: Partial<ContextSpaceConfig>, apply: (saved: ContextSpaceConfig) => void) => {
    setSaveError(null);
    try {
      const result = await postConfig(patch);
      setSaveStatus('success');
      apply(result.config);
      setConfigExists(true);
      queryClient.invalidateQueries({ queryKey: ['repos'] });
      // The workspace page stays open under the menu: its "Open in" editor reads this query.
      queryClient.invalidateQueries({ queryKey: ['config'] });
      fetchWorkspaces();
      setTimeout(() => setSaveStatus((status) => status === 'success' ? null : status), 3000);
    } catch (error) {
      // Keep the error until the next save: the user needs it to fix the entry.
      setSaveStatus('error');
      setSaveError({ message: error instanceof Error ? error.message : 'Could not save settings.', fields: folderErrors(error) });
    }
  };

  const saveAppConfig = (newConfig: ContextSpaceConfig) => submitConfig(newConfig, (saved) => {
    setSettingsDirty(false);
    setConfig({ ...newConfig, ...saved });
  });

  // The menu sends only the two settings it shows, so it cannot undo a folder or storage change made elsewhere.
  // Edits made in app settings while it saves are newer: they stay, and stay unsaved.
  const saveDefaults = (defaults: DefaultValues) => {
    const before = config;
    return submitConfig(defaults, (saved) => setConfig((current) => {
      if (!before || !current || current === before) return { ...before, ...saved };
      return {
        ...current,
        ...(current.defaultAssistant === before.defaultAssistant && { defaultAssistant: saved.defaultAssistant }),
        ...(current.defaultEditor === before.defaultEditor && { defaultEditor: saved.defaultEditor }),
      };
    }));
  };

  // Kept as the single "refresh workspaces" entry point for the handlers and
  // pages that call it — it now refreshes the shared react-query cache.
  const fetchWorkspaces = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['workspaces'] }),
      queryClient.invalidateQueries({ queryKey: ['workspaces-status'] }),
    ]);
  };

  const handleSaveTemplate = async () => {
    if (!mgtTemplateName.trim() || !mgtTemplateContent.trim()) {
      showToast('Name and content are required.', 'error');
      return;
    }
    setSavingTemplate(true);
    try {
      const res = await fetch(`${API_BASE}/api/workflows/templates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedMgtTemplateId,
          name: mgtTemplateName,
          content: mgtTemplateContent,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        showToast('Strategy template saved successfully!', 'success');
        await queryClient.invalidateQueries({ queryKey: ['workflow-templates'] });
        setSelectedMgtTemplateId(data.template.id);
        setIsEditingTemplate(false);
        setAnalysisResult(null);
      } else {
        const err = await res.json();
        showToast(err.error || 'Failed to save template', 'error');
      }
    } catch (e) {
      showToast(toErrorMessage(e, 'Error saving template'), 'error');
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    if (!window.confirm('Are you sure you want to delete this custom strategy template?')) {
      return;
    }
    setDeletingTemplate(true);
    try {
      const res = await fetch(`${API_BASE}/api/workflows/templates/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        showToast('Strategy template deleted successfully!', 'success');
        await queryClient.invalidateQueries({ queryKey: ['workflow-templates'] });
        setSelectedMgtTemplateId(null);
        setAnalysisResult(null);
      } else {
        const err = await res.json();
        showToast(err.error || 'Failed to delete template', 'error');
      }
    } catch (e) {
      showToast(toErrorMessage(e, 'Error deleting template'), 'error');
    } finally {
      setDeletingTemplate(false);
    }
  };

  const handleAnalyzeTemplate = async (id: string, content: string, assistant: string) => {
    setAnalyzingTemplate(true);
    setAnalysisResult(null);
    setSuggestedImprovement(null);
    try {
      const res = await fetch(`${API_BASE}/api/workflows/templates/${encodeURIComponent(id)}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, assistant, comment: mgtAnalysisComment }),
      });
      if (res.ok) {
        const data = await res.json();
        setAnalysisResult(data.analysis);
        setSuggestedImprovement(data.suggestedImprovement || null);
        showToast('Strategy analysis completed successfully!', 'success');
      } else {
        const err = await res.json();
        showToast(err.error || 'Failed to analyze template using the selected assistant harness.', 'error');
      }
    } catch (e) {
      showToast(toErrorMessage(e, 'Error analyzing template'), 'error');
    } finally {
      setAnalyzingTemplate(false);
    }
  };

  const fetchGitChanges = async (wsId: string) => {
    const signal = beginWorkspaceLoad(workspaceLoadsRef.current, 'changes');
    const isCurrent = () => !signal.aborted && activeWorkspaceRef.current === wsId;
    try {
      const encodedId = encodeURIComponent(wsId);
      const res = await fetch(`${API_BASE}/api/workspace/${encodedId}/changes`, { signal });
      const data = await res.json();
      perfMark('cs:ws-data', { id: wsId, kind: 'changes', applied: isCurrent() });
      if (!isCurrent()) return;
      // A failed reply keeps the list on screen; it must not read as "no changes".
      const changes = changesFromResponse<RepoChangeListing>(res, data);
      setGitChanges(changes);
      rememberWorkspaceData(recentWorkspaceDataRef.current, wsId, { changes });
    } catch (e) {
      if (isCurrent()) console.error(e);
    }
  };

  const fetchWorkspaceSessions = async (wsId: string) => {
    const signal = beginWorkspaceLoad(workspaceLoadsRef.current, 'sessions');
    const isCurrent = () => !signal.aborted && activeWorkspaceRef.current === wsId;
    setSessionsLoading(true);
    try {
      const encodedId = encodeURIComponent(wsId);
      const res = await fetch(`${API_BASE}/api/workspace/${encodedId}/sessions`, { signal });
      const data = await res.json();
      perfMark('cs:ws-data', { id: wsId, kind: 'sessions', applied: isCurrent() });
      if (!isCurrent()) return;
      setSessions(data.sessions || []);
      rememberWorkspaceData(recentWorkspaceDataRef.current, wsId, { sessions: data.sessions || [] });
    } catch (e) {
      if (isCurrent()) console.error(e);
    } finally {
      if (isCurrent()) setSessionsLoading(false);
    }
  };

  const fetchSessionTranscript = async (assistant: string, sessionId: string) => {
    setTranscriptLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/session/${assistant}/${sessionId}/transcript`);
      const data = await res.json();
      setTranscript(data.messages || []);
    } catch (e) {
      console.error(e);
    } finally {
      setTranscriptLoading(false);
    }
  };

  const handleSyncAll = async (wsId: string) => {
    setSyncLoading(true);
    setSyncResults(null);
    try {
      const encodedId = encodeURIComponent(wsId);
      const res = await fetch(`${API_BASE}/api/workspace/${encodedId}/sync`, { method: 'POST' });
      const data = await res.json();
      setSyncResults(data.results || []);
      fetchGitChanges(wsId);
    } catch (e) {
      console.error(e);
    } finally {
      setSyncLoading(false);
    }
  };

  // ─── Actions ────────────────────────────────────────────────────────────

  const handleOpenDesktopSession = async (
    ws: Feature,
    sessionId: string,
    assistant: string,
  ): Promise<boolean> => {
    if (assistant !== 'codex') {
      const cmd = assistant === 'claude'
        ? `claude --resume ${sessionId}`
        : assistant === 'copilot'
          ? `copilot --resume ${sessionId}`
          : assistant === 'cursor'
            ? `cursor-agent --resume ${sessionId}`
            : assistant === 'pi'
              ? `pi --session ${sessionId}`
              : `agy --conversation ${sessionId}`;
      await safeCopyToClipboard(cmd);
      showToast(`Copied ${assistant} resume command to clipboard:\n\n${cmd}`, 'info');
      return true;
    }

    try {
      await apiFetch(`/api/workspace/${encodeURIComponent(ws.branchName)}/launch`, {
        method: 'POST',
        body: JSON.stringify({
          targetId: 'codex-desktop',
          action: 'resume',
          sessionId,
        }),
      });
      showToast('Sent the existing session to Codex Desktop.', 'success');
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
      return false;
    }
  };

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



  // Initial loads (list/detection data loads itself via the query hooks)
  useEffect(() => {
    void fetchConfig();

    // Support auto-loading workspace from VS Code or URL params
    const queryParams = new URLSearchParams(window.location.search);
    const queryWsId = queryParams.get('workspaceId');
    if (queryWsId) {
      navigate(`/workspaces/${encodeURIComponent(queryWsId)}`);
    }
    return () => startupLoad.current?.abort();
  }, []);

  // Native update events originate in Electron's main process. Browser mode
  // has no bridge, but the rest of the dashboard remains fully functional;
  // only native update installation is unavailable there.
  useEffect(() => {
    if (!nativeUpdateBridge) return;
    return nativeUpdateBridge.onEvent(applyNativeUpdateState);
  }, []);

  // Keep workspace selection (and its data-loading effects) in sync with the
  // route. Clearing the selection off-route matters: the services/log polling
  // intervals below are keyed on activeWsId and would otherwise keep firing
  // forever while the user sits on Settings or the Dashboard.
  useEffect(() => {
    const p = location.pathname;
    if (p.startsWith('/workspaces')) {
      const parts = p.split('/').filter(Boolean); // ['workspaces', id?, tab?]
      // Choosing which chat a route opens is the chat slot's job: it tells a user's own navigation from a stale one
      // and does not reopen a chat that was closed. Revealing it here as well would undo both.
      setActiveWsId(parts[1] ? decodeURIComponent(parts[1]) : null);
      // One list of sections, shared with the workspace navigation: no section opens the chat.
      setSubTab(parseSection(parts[2]));
    } else {
      setActiveWsId(null);
    }
  }, [location.pathname]);

  // The old Knowledge address opens the Board with Knowledge in its reader: the same request a link to the knowledge file
  // makes. The address is replaced, so Back does not return to a screen that no longer exists.
  useEffect(() => {
    const toKnowledge = knowledgeRedirect(location.pathname);
    if (!toKnowledge) return;
    documentRequests.open(toKnowledge.workspaceId, { name: KNOWLEDGE_FILE });
    navigate(toKnowledge.to, { replace: true });
  }, [location.pathname, navigate]);

  const fetchToolsStatus = async (force = false) => {
    setToolsLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/updates/tools${force ? '?force=true' : ''}`);
      if (res.ok) {
        setToolsStatus(await res.json());
      }
    } catch (e) {
      console.error('Failed to fetch tools status:', e);
    } finally {
      setToolsLoading(false);
    }
  };

  const handleUpdateTool = async (toolId: string) => {
    setUpdatingToolId(toolId);
    try {
      const res = await fetch(`${API_BASE}/api/updates/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toolId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        showToast(`${toolId} updated successfully!\n\nOutput:\n${data.output}`, 'success');
        fetchToolsStatus(true);
        fetchUpdateStatus();
      } else {
        showToast(`Error: ${data.error || 'Failed to update tool'}`, 'error');
      }
    } catch (e) {
      console.error(e);
      showToast('Network error when updating tool.', 'error');
    } finally {
      setUpdatingToolId(null);
    }
  };

  // Tool registry requests are explicit (Settings → Check Now), so opening
  // the data guide does not initiate a toolchain update check.

  // Reset workspace-scoped state whenever the active workspace changes to prevent stale data leaks
  useEffect(() => {
    activeWorkspaceRef.current = activeWsId;
    // Invalidate every in-flight operation before clearing the old workspace's
    // view. Late responses then fail their identity check and cannot repopulate
    // this state with another workspace's document or draft.
    for (const controller of workspaceLoadsRef.current.values()) controller.abort();
    workspaceLoadsRef.current.clear();
    const recent = activeWsId ? recentWorkspaceDataRef.current.get(activeWsId) : undefined;
    setSessions(recent?.sessions ?? []);
    setSessionsLoading(false);
    setGitChanges(recent?.changes ?? []);
    if (activeWsId && recent) {
      for (const kind of ['changes', 'sessions'] as const) {
        if (recent[kind] !== undefined) perfMark('cs:ws-data', { id: activeWsId, kind, applied: true, cached: true });
      }
    }
  }, [activeWsId]);

  // Load git changes for the Changes tab and the Overview (per-repo topology panel)
  useEffect(() => {
    if (activeWsId && (subTab === 'changes' || subTab === 'overview')) {
      fetchGitChanges(activeWsId);
    }
  }, [activeWsId, subTab]);

  // Load sessions when active workspace changes or subTab switches to 'sessions' or 'overview'
  useEffect(() => {
    if (activeWsId && (subTab === 'sessions' || subTab === 'overview')) {
      fetchWorkspaceSessions(activeWsId);
    }
  }, [activeWsId, subTab]);

  const handleCopyPrompt = async (ws: Feature) => {
    const repoNames = ws.repos.map((r) => r.split(/[\\/]/).pop()).join(', ');
    const prompt = `You are an AI assistant helping with feature development.
We are working in a multi-repository workspace.

Workspace Metadata:
- Feature Branch: ${ws.branchName}
- Purpose & Context: ${ws.description?.trim() || ws.name || ws.branchName}
- Mapped Repositories: ${repoNames}

Core Instructions:
1. Read "AGENTS.md" at the workspace root first — it names the repos, how they depend on each other, which to change first, and how to verify each.
2. Search "${KNOWLEDGE_FILE}" for decisions and gotchas from earlier sessions rather than reading it whole, and record new ones with \`${CLI_NAME} knowledge add\`. "PLAN.md" is the plan: keep it true as you work.
3. Follow all project-specific rules in "CLAUDE.md", ".cursorrules", or "AGENTS.md" inside sub-repositories.
`;
    const copied = await safeCopyToClipboard(prompt);
    if (copied) {
      showToast('AI context prompt copied to clipboard!', 'success');
    } else {
      showToast('Could not copy prompt to clipboard. Please check browser permissions.', 'error');
    }
  };

  const handleDeleteWorkspace = async (wsName: string) => {
    setWorkspaceToDelete(wsName);
  };

  const handleArchiveWorkspace = (wsName: string) => {
    setWorkspaceToArchive(wsName);
  };

  const handleArchived = async (wsName: string) => {
    // A record has no session: its terminals stop and its tab closes, without moving the person to another chat.
    const ended = await endWorkspaceSession(wsName);
    void queryClient.invalidateQueries({ queryKey: RUNNING_TERMINALS_KEY });
    await fetchWorkspaces();
    if (ended.failed > 0) {
      showToast(`Archived ${wsName}, but ${ended.failed === 1 ? 'a running session' : `${ended.failed} running sessions`} could not be stopped and may still be running.`, 'error');
      return;
    }
    showToast(`Archived ${wsName}.${ended.stopped > 0 ? ' Its running session was stopped.' : ''} Its record stays readable under Archived workspaces.`, 'success');
  };

  const handleUnarchiveWorkspace = async (wsName: string) => {
    try {
      await apiFetch(`/api/workspace/${encodeURIComponent(wsName)}/unarchive`, { method: 'POST' });
      await fetchWorkspaces();
      showToast(`Restored ${wsName}. Prepare a repository for editing to work in it again.`, 'success');
    } catch (error) {
      showToast(`Could not restore ${wsName}: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  };

  const confirmDeleteWorkspace = async (wsName: string) => {
    setDeleteWsLoading(wsName);
    try {
      const encodedId = encodeURIComponent(wsName);
      const res = await fetch(`${API_BASE}/api/workspace/${encodedId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (data.deletedWorkspace) {
          const keys = workspaceDraftKeys(data.deletedWorkspace);
          const removed = [keys.current, keys.legacy].flatMap((key) => [
            dropConversationDrafts(key), lineNoteDraftStore.drop(key),
          ]);
          if (removed.some((ok) => !ok)) showToast('The workspace was deleted, but its saved drafts could not be removed.', 'error');
        }
        // Its session tab goes with it, or the sidebar keeps a row that leads to a workspace that is not there.
        floatingChatStore.removeTab(wsName);
        // The list is read again before leaving, or the address that leads to "a workspace" still finds this one.
        await fetchWorkspaces();
        if (activeWsId === wsName) {
          // Leave the deleted workspace's URL too — otherwise a reload would
          // re-select the dead id and poll its services endpoint forever.
          navigate('/workspaces');
        }
        showToast(`Workspace ${wsName} successfully deleted.`, 'success');
        setWorkspaceToDelete(null);
      } else {
        showToast(`Failed to delete workspace: ${data.error || 'Unknown error'}`, 'error');
      }
    } catch (e) {
      console.error(e);
      showToast('Network error while deleting workspace.', 'error');
    } finally {
      setDeleteWsLoading(null);
    }
  };

  const handleAddRepo = async (wsName: string, repoPath: string) => {
    setAddRepoLoading(true);
    try {
      const encodedId = encodeURIComponent(wsName);
      const res = await fetch(`${API_BASE}/api/workspace/${encodedId}/repo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoPath }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        await fetchWorkspaces();
        // The Services tab (react-query) refreshes itself; nudge the caches the
        // added repo affects.
        queryClient.invalidateQueries({ queryKey: ['workspace-services', wsName] });
        if (activeWsId === wsName) {
          fetchGitChanges(wsName);
          fetchWorkspaceSessions(wsName);
        }
        showToast('Repository successfully added and configurations updated.', 'success');
      } else {
        showToast(`Failed to add repository: ${data.error || 'Unknown error'}`, 'error');
      }
    } catch (e) {
      console.error(e);
      showToast('Network error while adding repository.', 'error');
    } finally {
      setAddRepoLoading(false);
    }
  };

  if (!configExists && config) {
    return (
      <SetupPage
        initialConfig={config}
        suggested={defaultPaths}
        platform={serverPlatform}
        adapters={adapters}
        onComplete={(saved) => {
          setConfig(saved);
          setConfigExists(true);
          void fetchWorkspaces();
        }}
      />
    );
  }

  if (isVsCode) {
    return (
      <VsCodeShell
        activeWsId={activeWsId}
        setActiveWsId={setActiveWsId}
        appVersion={appVersion}
        workspaces={activeWorkspaces}
        executeTerminal={executeTerminal}
      />
    );
  }

  if (configLoading || !config) {
    return <StartupScreen onRetry={configLoading ? undefined : () => { void fetchConfig(); }} />;
  }

  const dashboardPage = config ? (
    <DashboardPage
      customTitles={customTitles}
      workspaces={activeWorkspaces}
      totalWorkspaceCount={workspaces.length}
      workspaceStatuses={workspaceStatuses}
      workspacesLoading={workspacesLoading}
      checkedWorkspaceCount={checkedWorkspaceCount}
      statusesComplete={statusesComplete}
      statusesError={statusesQuery.isError}
      onRetryStatuses={() => { void statusesQuery.refetch(); }}
      places={places}
      onNewWorkspace={() => navigate('/new')}
    />
  ) : null;

  const guidePage = config ? (
    <GettingStartedPage
      config={config}
      onCreateWorkspace={() => navigate('/new')}
      onModifySettings={() => navigate('/settings')}
    />
  ) : null;

  const startWorkPage = config ? <StartWorkPage /> : null;
  const projectsPage = config ? <ProjectsPage /> : null;

  const workspacesPage = (
    <WorkspacesPage
      customTitles={customTitles}
      workspaces={workspaces}
      workspaceStatuses={workspaceStatuses}
      workspacesLoading={workspacesLoading}
      fetchWorkspaces={fetchWorkspaces}
      selectedId={activeWsId}
      rememberBoardPlace={rememberBoardPlace}
      subTab={subTab}
      onSelect={(id) => navigate(`/workspaces/${encodeURIComponent(id)}`)}
      onSelectTab={(id, tab) => navigate(`/workspaces/${encodeURIComponent(id)}/${tab}`)}
      handleCopyPrompt={handleCopyPrompt}
      handleDeleteWorkspace={handleDeleteWorkspace}
      handleArchiveWorkspace={handleArchiveWorkspace}
      handleUnarchiveWorkspace={handleUnarchiveWorkspace}
      deleteWsLoading={deleteWsLoading}
      repos={repos}
      addRepoLoading={addRepoLoading}
      handleAddRepo={handleAddRepo}
      sessionProps={{ sessions, sessionsLoading, setActiveSession, setTranscript, fetchSessionTranscript, handleOpenDesktopSession, showToast }}
      changesProps={{ gitChanges, syncLoading, syncResults, setSyncResults, fetchGitChanges, handleSyncAll }}
      showToast={showToast}
    />
  );

  const workflowsPage = (
    <StrategiesPage
      workflowTemplates={workflowTemplates} isEditingTemplate={isEditingTemplate} setIsEditingTemplate={setIsEditingTemplate}
      mgtTemplateName={mgtTemplateName} setMgtTemplateName={setMgtTemplateName} mgtTemplateContent={mgtTemplateContent} setMgtTemplateContent={setMgtTemplateContent}
      selectedMgtTemplateId={selectedMgtTemplateId} setSelectedMgtTemplateId={setSelectedMgtTemplateId}
      analysisResult={analysisResult} setAnalysisResult={setAnalysisResult} showToast={showToast}
      handleAnalyzeTemplate={handleAnalyzeTemplate} handleSaveTemplate={handleSaveTemplate} handleDeleteTemplate={handleDeleteTemplate}
      aiAssistants={aiAssistants} analyzingTemplate={analyzingTemplate} mgtAnalysisComment={mgtAnalysisComment} setMgtAnalysisComment={setMgtAnalysisComment}
      suggestedImprovement={suggestedImprovement} setSuggestedImprovement={setSuggestedImprovement} savingTemplate={savingTemplate} deletingTemplate={deletingTemplate}
      selectedInspectAssistant={selectedInspectAssistant} setSelectedInspectAssistant={setSelectedInspectAssistant}
    />
  );

  const skillsPage = <SkillsPage showToast={showToast} />;
  const agentsPage = <AgentsPage showToast={showToast} />;
  const workroomsPage = <WorkroomsPage workspaces={activeWorkspaces} showToast={showToast} />;

  const settingsPage = config ? (
    <SettingsPage
      workspaces={workspaces}
      config={config} setConfig={next => { setSettingsDirty(true); setConfig(next); }} saveStatus={saveStatus} saveError={saveError} editors={editors} adapters={adapters}
      saveAppConfig={saveAppConfig} isSettingsFormValid={isSettingsFormValid}
      toolsStatus={toolsStatus} toolsLoading={toolsLoading} updatingToolId={updatingToolId}
      fetchToolsStatus={fetchToolsStatus} handleUpdateTool={handleUpdateTool}
    />
  ) : null;

  const { openTabs: sessionTabs, activeTab: lastChat } = floatingChatStore.getState();
  const defaultWorkspaceBranch = defaultWorkspaceTarget(activeWorkspaces.map((workspace) => workspace.branchName), activeWsId, lastChat, sessionTabs);
  const isWorkspaceRoute = location.pathname.startsWith('/workspaces');

  return (
    <AppSidebar
        defaults={{ config, hasDraft: settingsDirty, save: saveDefaults, saveStatus, saveError }}
        customTitles={customTitles}
        places={places}
        appVersion={appVersion}
        workspaces={workspaces}
        workspaceStatuses={workspaceStatuses}
        workspacesLoading={workspacesLoading}
        onRestore={handleUnarchiveWorkspace}
        onCheckForUpdates={() => { void handleCheckForUpdates(); }}
        checkingForUpdates={['checking', 'downloading'].includes(updateStatus?.nativeStatus ?? '')}
        updateFailed={updateStep === 'error'}
        updateNotice={updateStatus && updateStatus.updateAvailable && !updateDeferred ? (
          <UpdateNotice
            currentVersion={updateStatus.currentVersion}
            latestVersion={updateStatus.latestVersion}
            step={updateStep}
            progress={updateStatus.progress}
            error={updateStatus.error}
            releaseNotes={updateStatus.releaseNotes}
            releaseUrl={updateStatus.releaseUrl || GITHUB_RELEASE_URL}
            canInstall={Boolean(nativeUpdateBridge)}
            busy={updatingApp}
            onDownload={() => { void handleAutoUpdate(); }}
            onRestart={() => { void handleRestartUpdate(); }}
            onLater={() => setUpdateDeferred(true)}
          />
        ) : undefined}
      >

      {allWorkPage => <>
      {/* Main Content Area */}
      <main aria-label={onAllWorkRoute ? 'All work' : undefined}
        className={cn('flex-1 min-h-0 min-w-0', isWorkspaceRoute ? 'overflow-hidden flex flex-col' : 'overflow-y-auto', onAllWorkRoute && 'not-dark:bg-card', !isWorkspaceRoute && !onAllWorkRoute && 'p-3 sm:p-5 lg:p-6')}>
        {/* Checking for updates lives beside the version in the sidebar. This bar appears only when a check failed. */}
        {updateCheckError && (
          <div className="mb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-border bg-card/50 px-3 py-2.5 text-xs">
            <p className="min-w-0 truncate text-destructive-foreground" role="alert">Could not check for updates: {updateCheckError}</p>
            <button
              onClick={handleCheckForUpdates}
              disabled={['checking', 'downloading'].includes(updateStatus?.nativeStatus ?? '')}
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
            <Route path="/workflows" element={workflowsPage} />
            <Route path="/strategies" element={workflowsPage} />
            <Route path="*" element={<Navigate to="/overview" replace />} />
          </Routes>
        </Suspense>
      </main>

      {activeSession && (
        <TranscriptDialog
          activeSession={activeSession}
          transcript={transcript}
          transcriptLoading={transcriptLoading}
          setActiveSession={setActiveSession}
          workspaces={workspaces}
          workspace={workspaces.find((w) => w.branchName === activeWsId)}
          handleOpenDesktopSession={handleOpenDesktopSession}
          showToast={showToast}
        />
      )}

      <DeleteWorkspaceDialog
        workspaceName={workspaceToDelete}
        open={workspaceToDelete !== null}
        onClose={() => setWorkspaceToDelete(null)}
        onConfirm={confirmDeleteWorkspace}
        onArchiveInstead={handleArchiveWorkspace}
        archived={Boolean(workspaces.find((w) => w.branchName === workspaceToDelete)?.archivedAt)}
        loading={deleteWsLoading !== null}
      />

      <ArchiveWorkspaceDialog
        workspaceName={workspaceToArchive}
        open={workspaceToArchive !== null}
        onClose={() => setWorkspaceToArchive(null)}
        onArchived={handleArchived}
      />

      <ChatDock workspaces={activeWorkspaces} />
      <div hidden={onAllWorkRoute}>
        <ChatAttentionCards workspaces={activeWorkspaces} customTitles={customTitles} title={title} />
      </div>

      <ToastStack
        toasts={toasts}
        onDismiss={(toastId) => setToasts((prev) => prev.filter((t) => t.id !== toastId))}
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
