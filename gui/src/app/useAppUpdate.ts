import { useEffect, useState } from 'react';
import { BRAND_NAME, GITHUB_RELEASE_URL } from '../lib/brand.js';
import { API_BASE } from '../lib/apiBase.js';
import type { ShowToast } from './useToasts.js';

const nativeUpdateBridge = typeof window !== 'undefined' ? (window.contextspaceBridge?.updates || window.nexusBridge?.updates) : undefined;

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

export type UpdateActiveWork = {
  busy: boolean;
  count: number;
  workspaces: string[];
  agents: Array<{ agent: string; alias: string; workspace: string; status: string }>;
};

type ActiveWorkCheck = { ok: true; work: UpdateActiveWork } | { ok: false; error: string };

const ACTIVE_WORK_ERROR = 'Could not verify whether agents are still working. Check again or restart anyway.';

/** Whether there is a newer version, and installing it. Only the desktop app can install one by itself. */
export function useAppUpdate(showToast: ShowToast) {
  const [updateStatus, setUpdateStatus] = useState<UiUpdateStatus | null>(null);
  const [appVersion, setAppVersion] = useState('');
  const [updateDeferred, setUpdateDeferred] = useState(false);
  const [updateCheckError, setUpdateCheckError] = useState<string | null>(null);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateStep, setUpdateStep] = useState<'idle' | 'checking' | 'downloading' | 'downloaded' | 'error'>('idle');
  const [activeWork, setActiveWork] = useState<UpdateActiveWork | null>(null);
  const [activeWorkCheckError, setActiveWorkCheckError] = useState<string | null>(null);
  const [confirmingBusyRestart, setConfirmingBusyRestart] = useState(false);
  const [waitingToRestart, setWaitingToRestart] = useState(false);

  const fetchActiveWork = async (): Promise<ActiveWorkCheck> => {
    try {
      const res = await fetch(`${API_BASE}/api/updates/active-work`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return { ok: false, error: ACTIVE_WORK_ERROR };
      const data = await res.json() as Partial<UpdateActiveWork>;
      if (typeof data.busy !== 'boolean') return { ok: false, error: ACTIVE_WORK_ERROR };
      return {
        ok: true,
        work: {
          busy: data.busy,
          count: typeof data.count === 'number' ? data.count : 0,
          workspaces: Array.isArray(data.workspaces) ? data.workspaces : [],
          agents: Array.isArray(data.agents) ? data.agents : [],
        },
      };
    } catch {
      return { ok: false, error: ACTIVE_WORK_ERROR };
    }
  };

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

  const handleRestartUpdate = async (force = false) => {
    if (!nativeUpdateBridge) return;
    if (!force) {
      const check = await fetchActiveWork();
      if (!check.ok) {
        setActiveWork(null);
        setActiveWorkCheckError(check.error);
        setConfirmingBusyRestart(true);
        return;
      }
      if (check.work.busy) {
        setActiveWorkCheckError(null);
        setActiveWork(check.work);
        setConfirmingBusyRestart(true);
        return;
      }
    }
    setConfirmingBusyRestart(false);
    setWaitingToRestart(false);
    setActiveWork(null);
    setActiveWorkCheckError(null);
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

  const restartWhenIdle = () => {
    setConfirmingBusyRestart(false);
    setActiveWorkCheckError(null);
    setWaitingToRestart(true);
  };

  const cancelRestartWait = () => {
    setWaitingToRestart(false);
    setConfirmingBusyRestart(false);
    setActiveWorkCheckError(null);
  };

  const checkActiveWorkNow = async () => {
    if (!waitingToRestart) {
      await handleRestartUpdate(false);
      return;
    }
    const first = await fetchActiveWork();
    if (!first.ok) {
      setActiveWork(null);
      setActiveWorkCheckError(first.error);
      return;
    }
    if (first.work.busy) {
      setActiveWorkCheckError(null);
      setActiveWork(first.work);
      return;
    }
    const recheck = await fetchActiveWork();
    if (!recheck.ok) {
      setActiveWork(null);
      setActiveWorkCheckError(recheck.error);
      return;
    }
    if (recheck.work.busy) {
      setActiveWorkCheckError(null);
      setActiveWork(recheck.work);
      return;
    }
    await handleRestartUpdate(true);
  };

  useEffect(() => {
    if (!waitingToRestart) return;
    let cancelled = false;
    const poll = async () => {
      const first = await fetchActiveWork();
      if (cancelled) return;
      if (!first.ok) {
        setActiveWork(null);
        setActiveWorkCheckError(first.error);
        return;
      }
      setActiveWorkCheckError(null);
      setActiveWork(first.work.busy ? first.work : null);
      if (!first.work.busy) {
        const recheck = await fetchActiveWork();
        if (cancelled) return;
        if (!recheck.ok) {
          setActiveWork(null);
          setActiveWorkCheckError(recheck.error);
          return;
        }
        if (!recheck.work.busy) {
          void handleRestartUpdate(true);
        } else {
          setActiveWorkCheckError(null);
          setActiveWork(recheck.work);
        }
      }
    };
    const timer = window.setInterval(() => { void poll(); }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingToRestart]);

  // Native update events originate in Electron's main process. Browser mode
  // has no bridge, but the rest of the dashboard remains fully functional;
  // only native update installation is unavailable there.
  useEffect(() => {
    if (!nativeUpdateBridge) return;
    return nativeUpdateBridge.onEvent(applyNativeUpdateState);
  }, []);

  return {
    appVersion,
    updateStatus,
    updateStep,
    updatingApp,
    checkError: updateCheckError,
    checking: ['checking', 'downloading'].includes(updateStatus?.nativeStatus ?? ''),
    /** A newer version that the person has not put off. */
    offered: updateStatus?.updateAvailable && !updateDeferred ? updateStatus : null,
    canInstall: Boolean(nativeUpdateBridge),
    activeWork,
    activeWorkCheckError,
    confirmingBusyRestart,
    waitingToRestart,
    refresh: fetchUpdateStatus,
    checkNow: handleCheckForUpdates,
    download: handleAutoUpdate,
    restart: () => handleRestartUpdate(false),
    restartAnyway: () => handleRestartUpdate(true),
    retryActiveWorkCheck: checkActiveWorkNow,
    restartWhenIdle,
    cancelRestartWait,
    putOff: () => setUpdateDeferred(true),
  };
}
