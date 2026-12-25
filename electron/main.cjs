// Desktop shell for Creature Auto Rigger (Electron).
// Serves the built app (dist/) from a private app:// origin, so Web Workers, fetch() of the
// bundled samples and localStorage (presets, layouts) work exactly as in a browser.
// Nothing is loaded from the internet, except by the optional photo-to-3D engine (engine.cjs), which
// downloads Python, its packages and the Hunyuan3D models only when the user installs it.
const { app, BrowserWindow, protocol, net, shell, Menu, dialog, ipcMain } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const { pathToFileURL } = require('node:url')
const engine = require('./engine.cjs')

const DIST = path.join(__dirname, '..', 'dist')
const ORIGIN = 'app://studio'

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }
])

function serve () {
  protocol.handle('app', req => {
    const url = new URL(req.url)
    let rel = decodeURIComponent(url.pathname)
    if (rel === '/' || rel === '') rel = '/index.html'
    const file = path.normalize(path.join(DIST, rel))
    // Never serve anything outside the app folder.
    if (file !== DIST && !file.startsWith(DIST + path.sep)) return new Response('Not found', { status: 404 })
    return net.fetch(pathToFileURL(file).toString())
  })
}

// ---- Saving files (only to places the user picked in a native dialog).
let lastFolder = null
/** Folders the user picked in this session; write-files only writes into these. */
const pickedFolders = new Set()

function setupIpc () {
  ipcMain.handle('save-file', async (e, { defaultName, data, filterName, extensions }) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const name = path.basename(String(defaultName))
    const res = await dialog.showSaveDialog(win, {
      title: 'Save rigged character',
      defaultPath: path.join(lastFolder ?? app.getPath('documents'), name),
      filters: [{ name: String(filterName), extensions: extensions.map(String) }, { name: 'All files', extensions: ['*'] }]
    })
    if (res.canceled || !res.filePath) return null
    await fs.writeFile(res.filePath, Buffer.from(data))
    lastFolder = path.dirname(res.filePath)
    return res.filePath
  })
  ipcMain.handle('choose-folder', async e => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose a folder for the rigged characters',
      defaultPath: lastFolder ?? app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || res.filePaths.length === 0) return null
    lastFolder = res.filePaths[0]
    pickedFolders.add(path.resolve(lastFolder))
    return lastFolder
  })
  ipcMain.handle('write-files', async (_e, { folder, files }) => {
    const dir = path.resolve(String(folder))
    if (!pickedFolders.has(dir)) throw new Error('Choose the folder first.')
    const written = []
    for (const f of files) {
      // Plain file names only: nothing can be written outside the chosen folder.
      const target = path.join(dir, path.basename(String(f.name)))
      await fs.writeFile(target, Buffer.from(f.data))
      written.push(target)
    }
    return written
  })
  ipcMain.handle('show-in-folder', (_e, filePath) => { shell.showItemInFolder(path.resolve(String(filePath))) })
}

function createWindow () {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#13111c',
    title: 'Creature Auto Rigger',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, preload: path.join(__dirname, 'preload.cjs') }
  })
  // Links to websites (docs, licenses) open in the normal browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(ORIGIN)) { e.preventDefault(); if (/^https?:/.test(url)) void shell.openExternal(url) }
  })
  // The page blocks closing while there are unsaved changes; ask instead of silently refusing.
  win.webContents.on('will-prevent-unload', e => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Close without saving', 'Stay'],
      defaultId: 1,
      cancelId: 1,
      title: 'Unsaved characters',
      message: 'Some rigged characters have not been saved yet.',
      detail: 'Use Save… or Save all… to keep them.'
    })
    if (choice === 0) e.preventDefault()
  })
  void win.loadURL(`${ORIGIN}/index.html`)
  return win
}

// Chromium's background component updater is the only thing that would go online; turn it off.
app.commandLine.appendSwitch('disable-component-update')
// Tests start the app with a throwaway profile.
if (process.env.CAR_USER_DATA_DIR) app.setPath('userData', process.env.CAR_USER_DATA_DIR)

const single = app.requestSingleInstanceLock()
if (!single) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0]
    if (w !== undefined) { if (w.isMinimized()) w.restore(); w.focus() }
  })
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    serve()
    setupIpc()
    engine.register(ipcMain)
    createWindow()
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
  })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
}
