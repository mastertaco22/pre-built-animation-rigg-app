// Gives the page a small, fixed set of desktop abilities: native Save / Choose folder dialogs,
// writing the files the user chose to save, and showing a saved file in Explorer.
// The page never gets general file-system or Node.js access.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  saveFile: (defaultName, data, filterName, extensions) => ipcRenderer.invoke('save-file', { defaultName, data, filterName, extensions }),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  writeFiles: (folder, files) => ipcRenderer.invoke('write-files', { folder, files }),
  showInFolder: filePath => ipcRenderer.invoke('show-in-folder', filePath)
})
