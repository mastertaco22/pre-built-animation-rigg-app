// Gives the page a small, fixed set of desktop abilities: native Save / Choose folder dialogs,
// writing the files the user chose to save, showing a saved file in Explorer, and the
// photo-to-3D engine's install / generate calls.
// The page never gets general file-system or Node.js access.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  saveFile: (defaultName, data, filterName, extensions) => ipcRenderer.invoke('save-file', { defaultName, data, filterName, extensions }),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  writeFiles: (folder, files) => ipcRenderer.invoke('write-files', { folder, files }),
  showInFolder: filePath => ipcRenderer.invoke('show-in-folder', filePath),
  // Photo-to-3D engine (see engine.cjs). Each call resolves to { ok, value } or { ok: false, code, error }.
  engine: {
    status: () => ipcRenderer.invoke('gen:status'),
    install: () => ipcRenderer.invoke('gen:install'),
    downloadModels: views => ipcRenderer.invoke('gen:download-models', { views }),
    cutout: (data, name, keepBackground, upscale, tidy, view) => ipcRenderer.invoke('gen:cutout', { data, name, keepBackground, upscale, tidy, view }),
    setCutout: (png, view) => ipcRenderer.invoke('gen:set-cutout', { png, view }),
    generate: options => ipcRenderer.invoke('gen:generate', options),
    cancel: () => ipcRenderer.invoke('gen:cancel'),
    openFolder: () => ipcRenderer.invoke('gen:open-folder'),
    log: () => ipcRenderer.invoke('gen:log'),
    uninstall: () => ipcRenderer.invoke('gen:uninstall'),
    onProgress: cb => {
      const h = (_e, data) => cb(data)
      ipcRenderer.on('gen:progress', h)
      return () => ipcRenderer.removeListener('gen:progress', h)
    }
  }
})
