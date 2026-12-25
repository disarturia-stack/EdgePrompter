'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('edgeNotes', {
  getState: () => ipcRenderer.invoke('note:get-state'),
  applyAll: (scope) => ipcRenderer.invoke('note:apply-all', scope),
  update: (patch) => ipcRenderer.send('note:update', patch),
  saveContent: (content, title) => ipcRenderer.send('note:content', { content, title }),
  setMode: (mode) => ipcRenderer.send('note:mode', mode),
  dock: (edge) => ipcRenderer.send('note:dock', edge),
  undock: () => ipcRenderer.send('note:undock'),
  expand: () => ipcRenderer.send('note:expand'),
  collapse: () => ipcRenderer.send('note:collapse'),
  remove: () => ipcRenderer.send('note:delete'),
  newNote: () => ipcRenderer.send('note:new'),
  importMd: () => ipcRenderer.send('note:import'),
  exportMd: (text, title) => ipcRenderer.send('note:export', { text, title }),
  openDataDir: () => ipcRenderer.send('app:open-data-dir'),
  openExternal: (url) => ipcRenderer.send('app:open-external', url),
  quit: () => ipcRenderer.send('app:quit'),
  moveStart: () => ipcRenderer.send('window:move-start'),
  moveEnd: () => ipcRenderer.send('window:move-end'),
  resizeStart: (dir) => ipcRenderer.send('window:resize-start', dir),
  resizeEnd: () => ipcRenderer.send('window:resize-end'),
  setEditing: (v) => ipcRenderer.send('note:editing', !!v),
  setUiLock: (v) => ipcRenderer.send('note:uilock', !!v),
  contextMenu: () => ipcRenderer.send('app:context-menu'),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onExternal: (cb) => ipcRenderer.on('external', (_e, data) => cb(data)),
  onCommand: (cb) => ipcRenderer.on('command', (_e, cmd) => cb(cmd)),
  copyAiPrompt: () => ipcRenderer.send('app:copy-ai-prompt'),
  setApiEnabled: (v) => ipcRenderer.send('api:set-enabled', !!v),
});
