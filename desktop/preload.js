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
};

contextBridge.exposeInMainWorld('contextspaceBridge', bridgeApi);
contextBridge.exposeInMainWorld('nexusBridge', bridgeApi);
