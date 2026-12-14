// Breathbeat preload. Bundled by esbuild (sandboxed preloads cannot require
// npm modules at runtime). Loads the SmartSpectra bridge and exposes a small,
// fixed API for our own page.

'use strict';

require('@smartspectra/node-sdk/preload');

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('breathbeat', {
    getApiKey: () => ipcRenderer.invoke('breathbeat:get-api-key'),
    hasApiKey: () => ipcRenderer.invoke('breathbeat:has-api-key'),
    quit: () => ipcRenderer.invoke('breathbeat:quit'),
    openPrivacy: () => ipcRenderer.invoke('breathbeat:open-privacy'),
    saveCheck: (name, data) => ipcRenderer.invoke('breathbeat:save-check', name, data),
    // Development only (simulated mode); refused by the main process otherwise.
    screenshot: (name) => ipcRenderer.invoke('breathbeat:screenshot', name),
    saveSelftest: (data) => ipcRenderer.invoke('breathbeat:save-selftest', data),
});
