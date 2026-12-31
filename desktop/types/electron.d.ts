// Minimal ambient declarations so `tsc -p desktop/tsconfig.json` type-checks
// desktop/ without requiring desktop/node_modules (Electron binaries) in root CI.

declare namespace NodeJS {
  interface Process {
    resourcesPath?: string;
  }
}

declare module 'electron' {
  export interface App {
    isPackaged: boolean;
    isReady(): boolean;
    getVersion(): string;
    getName(): string;
    getPath(name: string): string;
    setPath(name: string, path: string): void;
    whenReady(): Promise<void>;
    disableHardwareAcceleration(): void;
    commandLine: {
      appendSwitch(switchName: string, value?: string): void;
    };
    quit(): void;
    relaunch(options?: { args?: string[]; execPath?: string }): void;
    exit(exitCode?: number): void;
    requestSingleInstanceLock?(): boolean;
    on(event: string, listener: (...args: any[]) => void): this;
    once(event: string, listener: (...args: any[]) => void): this;
  }

  export interface NativeImage {
    getSize(): { width: number; height: number };
    resize(options: { width?: number; height?: number; quality?: 'good' | 'better' | 'best' }): NativeImage;
    toPNG(): Buffer;
  }

  export const nativeImage: {
    createFromDataURL(dataURL: string): NativeImage;
    createFromBuffer(buffer: Buffer): NativeImage;
    createFromPath(path: string): NativeImage;
  };

  interface NavigationHistory {
    canGoBack(): boolean;
    canGoForward(): boolean;
    goBack(): void;
    goForward(): void;
  }

  export interface WebContents extends NavigationHistory {
    navigationHistory?: NavigationHistory;
    getTitle(): string;
    isLoading(): boolean;
    setZoomFactor(factor: number): void;
    getZoomFactor(): number;
    close(options?: { waitForBeforeUnload?: boolean }): void;
    stop(): void;
    isDevToolsOpened(): boolean;
    closeDevTools(): void;
    id: number;
    session: ElectronSession;
    send(channel: string, ...args: any[]): void;
    getURL(): string;
    loadURL(url: string): Promise<void>;
    loadFile(filePath: string, options?: { query?: Record<string, string>; search?: string; hash?: string }): Promise<void>;
    reload(): void;
    isDestroyed(): boolean;
    executeJavaScript(code: string, userGesture?: boolean): Promise<any>;
    openDevTools(options?: Record<string, unknown>): void;
    copy(): void;
    cut(): void;
    paste(): void;
    selectAll(): void;
    undo(): void;
    redo(): void;
    replaceMisspelling(suggestion: string): void;
    setWindowOpenHandler(handler: (details: { url: string }) => { action: 'allow' | 'deny' }): void;
    on(event: string, listener: (...args: any[]) => void): this;
    once(event: string, listener: (...args: any[]) => void): this;
  }

  export class WebContentsView {
    constructor(options?: { webPreferences?: Record<string, unknown> });
    readonly webContents: WebContents;
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
    setVisible(visible: boolean): void;
  }

  export const session: { fromPartition(partition: string): ElectronSession };

  export interface ElectronSession {
    setPermissionRequestHandler(handler: (contents: WebContents, permission: string, callback: (allowed: boolean) => void) => void): void;
    setSpellCheckerEnabled?(enable: boolean): void;
    setSpellCheckerLanguages?(languages: string[]): void;
    setSpellCheckerDictionaryDownloadURL?(url: string): void;
    addWordToSpellCheckerDictionary?(word: string): boolean;
  }

  export interface View {
    addChildView(view: WebContentsView): void;
    removeChildView(view: WebContentsView): void;
  }

  export class BrowserWindow {
    static getAllWindows(): BrowserWindow[];
    webContents: WebContents;
    contentView: View;
    getContentSize(): [number, number];
    constructor(options?: Record<string, unknown>);
    loadURL(url: string): Promise<void>;
    loadFile(filePath: string, options?: { query?: Record<string, string>; search?: string; hash?: string }): Promise<void>;
    show(): void;
    focus(): void;
    close(): void;
    destroy(): void;
    isDestroyed(): boolean;
    isMinimized(): boolean;
    restore(): void;
    setMenuBarVisibility?(visible: boolean): void;
    on(event: string, listener: (...args: any[]) => void): this;
    once(event: string, listener: (...args: any[]) => void): this;
  }

  export const app: App;
  export const clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
  };
  export const dialog: {
    showOpenDialog(window: BrowserWindow | undefined, options: Record<string, unknown>): Promise<{ canceled: boolean; filePaths: string[] }>;
    showOpenDialog(options: Record<string, unknown>): Promise<{ canceled: boolean; filePaths: string[] }>;
    showMessageBox(window: BrowserWindow | undefined, options: Record<string, unknown>): Promise<{ response: number }>;
    showErrorBox(title: string, content: string): void;
  };
  export const ipcMain: {
    handle(channel: string, listener: (event: any, ...args: any[]) => any): void;
    on(channel: string, listener: (event: any, ...args: any[]) => void): void;
    removeHandler(channel: string): void;
  };
  export const ipcRenderer: {
    invoke(channel: string, ...args: any[]): Promise<any>;
    sendSync(channel: string, ...args: any[]): any;
    send(channel: string, ...args: any[]): void;
    on(channel: string, listener: (event: any, ...args: any[]) => void): void;
    removeListener(channel: string, listener: (...args: any[]) => void): void;
  };
  export const contextBridge: {
    exposeInMainWorld(apiKey: string, api: unknown): void;
  };
  export interface MenuItemConstructorOptions {
    label?: string;
    role?: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'pasteAndMatchStyle' | 'delete' | 'selectAll' | 'reload' | 'forceReload' | 'toggleDevTools' | 'resetZoom' | 'zoomIn' | 'zoomOut' | 'togglefullscreen' | 'window' | 'minimize' | 'close' | 'help' | 'about' | 'services' | 'hide' | 'hideOthers' | 'unhide' | 'quit' | 'showSubstitutions' | 'toggleSmartQuotes' | 'toggleSmartDashes' | 'toggleTextReplacement' | 'startSpeaking' | 'stopSpeaking' | 'front' | 'zoom' | 'toggleTabBar' | 'selectNextTab' | 'selectPreviousTab' | 'showAllTabs' | 'mergeAllWindows' | 'moveTabToNewWindow' | 'windowMenu' | 'appMenu' | 'fileMenu' | 'editMenu' | 'viewMenu' | 'shareMenu' | 'recentDocuments' | 'toggleSpellChecker' | 'clearRecentDocuments';
    type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';
    enabled?: boolean;
    click?: (...args: any[]) => void;
    submenu?: MenuItemConstructorOptions[];
  }
  export const Menu: {
    buildFromTemplate(template: MenuItemConstructorOptions[]): { popup(options?: Record<string, unknown>): void };
    setApplicationMenu(menu: unknown): void;
  };
  export const shell: {
    openExternal(url: string): Promise<void>;
    openPath(fullPath: string): Promise<string>;
    showItemInFolder(fullPath: string): void;
  };
}

declare module 'electron-updater' {
  export interface AutoUpdater {
    autoDownload: boolean;
    autoInstallOnAppQuit: boolean;
    allowPrerelease?: boolean;
    logger?: unknown;
    checkForUpdates(): Promise<{ updateInfo?: Record<string, unknown> } | null>;
    downloadUpdate(): Promise<string[]>;
    quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
    on(event: string, listener: (...args: any[]) => void): this;
  }
  const updaterPackage: { autoUpdater: AutoUpdater };
  export default updaterPackage;
}

declare module '@playwright/test' {
  export interface PlaywrightPage {
    url(): string;
    waitForURL(url: string | RegExp, options?: { timeout?: number }): Promise<void>;
    evaluate<T, A = unknown>(pageFunction: (arg?: A) => T | Promise<T>, arg?: A): Promise<T>;
  }
  export interface ElectronApplication {
    firstWindow(): Promise<PlaywrightPage>;
    evaluate<T, A = unknown>(pageFunction: (electron: any, arg?: A) => T | Promise<T>, arg?: A): Promise<T>;
    process(): { pid?: number };
    close(): Promise<void>;
  }
  export const _electron: {
    launch(options?: Record<string, unknown>): Promise<ElectronApplication>;
  };
}
