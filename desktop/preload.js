const { contextBridge, ipcRenderer } = require('electron');

const bridgeApi = {
  drafts: {
    read: (kind, workspace) => ipcRenderer.sendSync('workspace:drafts', kind, workspace),
    write: (kind, workspace, changes, recoveries) => ipcRenderer.sendSync('workspace:drafts', kind, workspace, changes, recoveries) === true,
    drop: (kind, workspace) => ipcRenderer.sendSync('workspace:drafts', kind, workspace, null) === true,
  },
  getServerPort: () => ipcRenderer.invoke('get-server-port'),
  pickDirectory: (defaultPath) => ipcRenderer.invoke('dialog:pick-directory', typeof defaultPath === 'string' ? defaultPath : undefined),
  updates: {
    getStatus: () => ipcRenderer.invoke('update:get-status'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    restart: () => ipcRenderer.invoke('update:restart'),
    onEvent: (listener) => {
      if (typeof listener !== 'function') return () => {};
      const handler = (_event, state) => listener(state);
      ipcRenderer.on('update:event', handler);
      return () => ipcRenderer.removeListener('update:event', handler);
    },
  },
  browser: {
    navigate: (workspaceId, url) => ipcRenderer.invoke('browser:navigate', workspaceId, url),
    setBounds: (workspaceId, bounds, visible) => ipcRenderer.invoke('browser:set-bounds', workspaceId, bounds, visible),
    back: (workspaceId) => ipcRenderer.invoke('browser:back', workspaceId),
    forward: (workspaceId) => ipcRenderer.invoke('browser:forward', workspaceId),
    reload: (workspaceId) => ipcRenderer.invoke('browser:reload', workspaceId),
    stop: (workspaceId) => ipcRenderer.invoke('browser:stop', workspaceId),
    toggleDevTools: (workspaceId) => ipcRenderer.invoke('browser:toggle-devtools', workspaceId),
    getState: (workspaceId) => ipcRenderer.invoke('browser:get-state', workspaceId),
    destroy: (workspaceId) => ipcRenderer.invoke('browser:destroy', workspaceId),
    onState: (listener) => {
      if (typeof listener !== 'function') return () => {};
      const handler = (_event, state) => listener(state);
      ipcRenderer.on('browser:state', handler);
      return () => ipcRenderer.removeListener('browser:state', handler);
    },
  },
};

contextBridge.exposeInMainWorld('contextspaceBridge', bridgeApi);
contextBridge.exposeInMainWorld('nexusBridge', bridgeApi);
