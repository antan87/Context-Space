import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { folderErrors, saveConfig as postConfig, type ConfigPathsReport } from '../features/setup/setupApi.js';
import { API_BASE } from '../lib/apiBase.js';
import type { ContextSpaceConfig, StorageAdapterMeta } from '../types.js';
import type { DefaultValues } from './SettingsMenu.js';
import { loadStartupConfig } from './startupConfig.js';

/** The user's settings: read once at the start, edited on the settings page and in the menu, and saved. */
export function useAppConfig({ onLoaded, onSaved }: { onLoaded: () => void; onSaved: () => void }) {
  const queryClient = useQueryClient();
  const [config, setConfig] = useState<ContextSpaceConfig | null>(null);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [configLoading, setConfigLoading] = useState(true);
  const startupLoad = useRef<AbortController | null>(null);
  const [configExists, setConfigExists] = useState<boolean>(true);
  const [saveStatus, setSaveStatus] = useState<'success' | 'error' | null>(null);
  const [saveError, setSaveError] = useState<{ message: string; fields: ConfigPathsReport | null } | null>(null);
  const [adapters, setAdapters] = useState<StorageAdapterMeta[]>([]);
  const [defaultPaths, setDefaultPaths] = useState<{ devDir: string; workspacesDir: string } | null>(null);
  const [serverPlatform, setServerPlatform] = useState<string | undefined>(undefined);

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
      void onLoaded();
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
      onSaved();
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

  useEffect(() => {
    void fetchConfig();
    return () => startupLoad.current?.abort();
  }, []);

  return {
    config, configExists, configLoading, settingsDirty, saveStatus, saveError, adapters, defaultPaths, serverPlatform,
    reload: fetchConfig,
    saveAppConfig,
    saveDefaults,
    /** An edit on the settings page: shown at once, kept until it is saved. */
    edit: (next: ContextSpaceConfig) => { setSettingsDirty(true); setConfig(next); },
    /** The first setup is done, and saved its own answers. */
    completeSetup: (saved: ContextSpaceConfig) => { setConfig(saved); setConfigExists(true); },
  };
}
