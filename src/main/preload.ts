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
  assetModelMesh: (p, skin, body) => ipcRenderer.invoke('assets:model-mesh', p, skin, body),
  assetMaterialMeta: (p) => ipcRenderer.invoke('assets:mat-meta', p),
  assetVtfThumb: (p, maxDim) => ipcRenderer.invoke('assets:vtf-thumb', p, maxDim),
  assetSound: (p) => ipcRenderer.invoke('assets:sound', p),
  // v1.0.0 Live HL2 Bridge (-netconport)
  netconConnect: (port) => ipcRenderer.invoke('netcon:connect', port),
  netconDisconnect: () => ipcRenderer.invoke('netcon:disconnect'),
  netconStatus: () => ipcRenderer.invoke('netcon:status'),
  netconCmd: (cmd) => ipcRenderer.invoke('netcon:cmd', cmd),
  netconGetPos: () => ipcRenderer.invoke('netcon:getpos'),
  netconSetPos: (pos, yaw, pitch) => ipcRenderer.invoke('netcon:setpos', pos, yaw, pitch),
  onNetconLog: (cb) => {
    ipcRenderer.on('netcon-log', (_e, text: string) => cb(text));
  },
  // v1.0.0 Local MCP Server (127.0.0.1)
  mcpStart: (port) => ipcRenderer.invoke('mcp:start', port),
  mcpStop: () => ipcRenderer.invoke('mcp:stop'),
  mcpStatus: () => ipcRenderer.invoke('mcp:status'),
  onMcpRequest: (cb) => {
    ipcRenderer.on('mcp:request', (_e, req: { reqId: string; tool: string; args: Record<string, unknown> }) => cb(req));
  },
  sendMcpResponse: (reqId, result, error) => ipcRenderer.send('mcp:response', { reqId, result, error }),
  // v1.0.0 BSP / PRT Inspector & EntSpy
  bspInspect: (mapName) => ipcRenderer.invoke('bsp:inspect', mapName),
  bspPatchEntities: (filePath, newEntities) => ipcRenderer.invoke('bsp:patch-entities', filePath, newEntities),
  prtLoad: (filePath) => ipcRenderer.invoke('prt:load', filePath),
  // v1.0.0 Asset & Mod Studio
  importTexture: (req) => ipcRenderer.invoke('project:import-texture', req),
  importModel: (req) => ipcRenderer.invoke('project:import-model', req),
  importSound: (req) => ipcRenderer.invoke('project:import-sound', req),
  saveSoundscapes: (fileName, entries) => ipcRenderer.invoke('project:save-soundscapes', fileName, entries),
  saveColorCorrectionLut: (cfg) => ipcRenderer.invoke('project:save-lut', cfg),
  saveWeaponScript: (cfg) => ipcRenderer.invoke('project:save-weapon', cfg),
  saveSkillCfg: (cfg) => ipcRenderer.invoke('project:save-skill', cfg),
  saveCloseCaptions: (language, entries) => ipcRenderer.invoke('project:save-captions', language, entries),
  getCampaignGraph: () => ipcRenderer.invoke('project:campaign-graph'),
  batchCompile: () => ipcRenderer.invoke('project:batch-compile'),
  hostAdmin: (action, targetPeerId, role) => ipcRenderer.invoke('host:admin', action, targetPeerId, role),
  readModFileRaw: (relPath) => ipcRenderer.invoke('project:read-raw', relPath),
  writeModFileRaw: (relPath, data) => ipcRenderer.invoke('project:write-raw', relPath, data)
};

contextBridge.exposeInMainWorld('api', api);
