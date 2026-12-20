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
  pickGameFolder: () => ipcRenderer.invoke('game:pick'),
  createGame: (req) => ipcRenderer.invoke('game:create', req),
  getProjectInfo: () => ipcRenderer.invoke('project:info'),
  openProjectMap: (name) => ipcRenderer.invoke('project:open-map', name),
  saveProjectMap: (name, content) => ipcRenderer.invoke('project:save-map', name, content),
  setProjectStartMap: (name, alsoMenuBg) => ipcRenderer.invoke('project:set-start', name, alsoMenuBg),
  setProjectChapter: (name, chapterNum, chapterTitle, alsoMenuBg) =>
    ipcRenderer.invoke('project:set-chapter', name, chapterNum, chapterTitle, alsoMenuBg),
  prepareWorkshopPackage: () => ipcRenderer.invoke('project:workshop-pack'),
  saveWorkshopPreview: (pngDataUrl) => ipcRenderer.invoke('project:save-preview', pngDataUrl),
  saveChapterThumb: (chapterNum, width, height, rgba) => ipcRenderer.invoke('project:save-chapter-thumb', chapterNum, width, height, rgba),
  guiLoad: () => ipcRenderer.invoke('gui:load'),
  guiSave: (payload) => ipcRenderer.invoke('gui:save', payload),
  checkChangelevels: () => ipcRenderer.invoke('project:check-changelevels'),
  addReturnLandmark: (targetMap, landmarkName, pos) => ipcRenderer.invoke('project:add-landmark', targetMap, landmarkName, pos),
  createCustomMaterial: (req) => ipcRenderer.invoke('project:create-mat', req),
  launchModMenu: () => ipcRenderer.invoke('project:launch-menu'),
  compile: (req) => ipcRenderer.invoke('compile', req),
  buildCubemaps: (mapName) => ipcRenderer.invoke('compile:cubemaps', mapName),
  cancelCompile: () => ipcRenderer.invoke('compile:cancel'),
  onLog: (cb) => {
    ipcRenderer.on('compile-log', (_e, text: string) => cb(text));
  },
  autosaveWrite: (content) => ipcRenderer.invoke('autosave:write', content),
  autosaveRead: () => ipcRenderer.invoke('autosave:read'),
  autosaveClear: () => ipcRenderer.invoke('autosave:clear'),
  hostStart: (port, password, initialUpdate) => ipcRenderer.invoke('host:start', port, password, initialUpdate),
  hostStop: () => ipcRenderer.invoke('host:stop'),
  focusWindow: () => ipcRenderer.invoke('win:focus'),
  loadGameFgds: () => ipcRenderer.invoke('fgd:load'),
  assetsIndex: () => ipcRenderer.invoke('assets:index'),
  assetThumb: (p, maxDim) => ipcRenderer.invoke('assets:thumb', p, maxDim),
  assetSkybox: (skyname) => ipcRenderer.invoke('assets:skybox', skyname),
  assetModelBounds: (p) => ipcRenderer.invoke('assets:model', p),
  assetModelMesh: (p) => ipcRenderer.invoke('assets:model-mesh', p),
  assetSound: (p) => ipcRenderer.invoke('assets:sound', p)
};

contextBridge.exposeInMainWorld('api', api);
