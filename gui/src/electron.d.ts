import type { DraftKind } from './lib/draftStorage.js';

declare global {
  interface ContextSpaceDesktopUpdateState {
    supported: boolean;
    status: 'unsupported' | 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
    currentVersion: string;
    version?: string | null;
    releaseNotes?: string | null;
    progress?: number;
    error?: string | null;
  }
  type NexusFlowDesktopUpdateState = ContextSpaceDesktopUpdateState;

  interface ContextSpaceDesktopBrowserState {
    workspaceId: string;
    url: string;
    title: string;
    canGoBack: boolean;
    canGoForward: boolean;
    loading: boolean;
    devToolsOpen: boolean;
    error: string | null;
    seq?: number;
  }

  interface ContextSpaceDesktopBrowserBounds {
    x: number;
    y: number;
    width: number;
    height: number;
    viewportWidth?: number | null;
  }

  interface ContextSpaceDesktopBridge {
    getServerPort: () => Promise<number>;
    /** Opens the OS folder chooser; resolves to null when cancelled. Absent in older desktop builds. */
    pickDirectory?: (defaultPath?: string) => Promise<string | null>;
    drafts?: {
      read: (kind: DraftKind, workspace: string) => string | null | false | { unsaved: string };
      write: (kind: DraftKind, workspace: string, changes: Record<string, { text: string } | null>, recoveries?: Record<string, string>) => boolean;
      drop: (kind: DraftKind, workspace: string) => boolean;
    };
    updates?: {
      getStatus: () => Promise<ContextSpaceDesktopUpdateState>;
      check: () => Promise<ContextSpaceDesktopUpdateState>;
      download: () => Promise<ContextSpaceDesktopUpdateState>;
      restart: () => Promise<ContextSpaceDesktopUpdateState>;
      onEvent: (listener: (state: ContextSpaceDesktopUpdateState) => void) => () => void;
    };
    browser?: {
      navigate: (workspaceId: string, url: string) => Promise<{ ok: boolean; aborted?: boolean; error?: string; state?: ContextSpaceDesktopBrowserState }>;
      setBounds: (workspaceId: string, bounds: ContextSpaceDesktopBrowserBounds, visible: boolean) => Promise<boolean>;
      back: (workspaceId: string) => Promise<boolean>;
      forward: (workspaceId: string) => Promise<boolean>;
      reload: (workspaceId: string) => Promise<boolean>;
      stop: (workspaceId: string) => Promise<boolean>;
      toggleDevTools: (workspaceId: string) => Promise<boolean>;
      getState: (workspaceId: string) => Promise<ContextSpaceDesktopBrowserState>;
      destroy: (workspaceId: string) => Promise<boolean>;
      onState: (listener: (state: ContextSpaceDesktopBrowserState) => void) => () => void;
    };
  }
  type NexusFlowDesktopBridge = ContextSpaceDesktopBridge;

  interface Window {
    contextspaceBridge?: ContextSpaceDesktopBridge;
    nexusBridge?: ContextSpaceDesktopBridge;
  }
}

export {};
