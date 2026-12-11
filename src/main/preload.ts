import { contextBridge, ipcRenderer } from 'electron';
import type { ElectronApi } from '../shared/types';

const api: ElectronApi = {
  platform: process.platform,
  saveFile: (o) => ipcRenderer.invoke('file:save', o),
  openFile: (o) => ipcRenderer.invoke('file:open', o),
  pickPath: (kind) => ipcRenderer.invoke('path:pick', kind),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (s) => ipcRenderer.invoke('settings:set', s),
  detectSteam: () => ipcRenderer.invoke('steam:detect'),
  compile: (req) => ipcRenderer.invoke('compile', req),
  cancelCompile: () => ipcRenderer.invoke('compile:cancel'),
  onLog: (cb) => {
    ipcRenderer.on('compile-log', (_e, text: string) => cb(text));
  },
  autosaveWrite: (content) => ipcRenderer.invoke('autosave:write', content),
  autosaveRead: () => ipcRenderer.invoke('autosave:read'),
  autosaveClear: () => ipcRenderer.invoke('autosave:clear'),
  hostStart: (port, password) => ipcRenderer.invoke('host:start', port, password),
  hostStop: () => ipcRenderer.invoke('host:stop')
};

contextBridge.exposeInMainWorld('api', api);
