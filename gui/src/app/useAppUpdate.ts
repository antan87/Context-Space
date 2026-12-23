import { useEffect, useState } from 'react';
import { BRAND_NAME, GITHUB_RELEASE_URL } from '../brand.js';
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

/** Whether there is a newer version, and installing it. Only the desktop app can install one by itself. */
export function useAppUpdate(showToast: ShowToast) {
  const [updateStatus, setUpdateStatus] = useState<UiUpdateStatus | null>(null);
  const [appVersion, setAppVersion] = useState('');
  const [updateDeferred, setUpdateDeferred] = useState(false);
  const [updateCheckError, setUpdateCheckError] = useState<string | null>(null);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateStep, setUpdateStep] = useState<'idle' | 'checking' | 'downloading' | 'downloaded' | 'error'>('idle');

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
    refresh: fetchUpdateStatus,
    checkNow: handleCheckForUpdates,
    download: handleAutoUpdate,
    restart: handleRestartUpdate,
    putOff: () => setUpdateDeferred(true),
  };
}
