// Desktop shell for Creature Animation Studio (Electron).
// Serves the built app (dist/) from a private app:// origin, so Web Workers, fetch() of the
// bundled samples and localStorage (presets, layouts) work exactly as in a browser.
// Nothing is loaded from the internet.
const { app, BrowserWindow, protocol, net, shell, Menu, dialog } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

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

function createWindow () {
  const win = new BrowserWindow({
    width: 1600,
    height: 950,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#13111c',
    title: 'Creature Animation Studio',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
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
      buttons: ['Leave without saving', 'Stay'],
      defaultId: 1,
      cancelId: 1,
      title: 'Unsaved changes',
      message: 'This creature has unsaved changes.',
      detail: 'Use Project → Save project (Ctrl+S) to keep your work.'
    })
    if (choice === 0) e.preventDefault()
  })
  void win.loadURL(`${ORIGIN}/index.html`)
  return win
}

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
    createWindow()
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
  })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
}
