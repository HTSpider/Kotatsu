// Kotatsu's main process: opens the window and runs the local server everything else talks to.
import { app, BrowserWindow, dialog, ipcMain, shell, Tray, Menu, Notification } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import * as mainDisplay from './main-display.js'

const here = path.dirname(fileURLToPath(import.meta.url))
// Test runs (KOTATSU_SHOTS / KOTATSU_NO_WINDOW) get their own copy of the data, so they never touch the Kotatsu you have open.
const testing = Boolean(process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW)
// Everything Kotatsu saves (settings, progress, downloads list) lives next to the app, like Anki Card Miner's user-data.
// Installed from Kotatsu's installer (for friends): the code sits in Kotatsu\resources\app, where nothing can be saved,
// so their own data goes in AppData\Roaming\Kotatsu instead. (Your own Kotatsu.exe runs the code from this folder.)
const installed = path.basename(path.dirname(here)).toLowerCase() === 'resources'
const userData = installed && !testing ? path.join(app.getPath('appData'), 'Kotatsu') : path.join(here, testing ? 'user-data-test' : 'user-data')
if (testing) {
  fs.mkdirSync(userData, { recursive: true })
  for (const name of ['settings.json', 'progress.json', 'anime-library.json']) {
    try { fs.copyFileSync(path.join(here, 'user-data', name), path.join(userData, name)) } catch { /* not there yet */ }
  }
  // Test copies never download into your real folders: theirs are inside user-data-test. (The Movies & Shows folder is
  // still read for the folder scan, which only looks.)
  try {
    const file = path.join(userData, 'settings.json')
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'))
    const scratch = path.join(userData, 'downloads')
    settings.realMoviesFolder = settings.folders?.movies
    // Test copies play your real files; they must never move them to the Recycle Bin. (KOTATSU_TEST_DELETE turns
    // deleting on to test it: a test copy only ever deletes its own test files, see recycle() in server.js.)
    settings.afterFinish = process.env.KOTATSU_TEST_DELETE ? 'delete' : 'keep'
    settings.folders = { anime: path.join(scratch, 'Anime'), movies: path.join(scratch, 'Movies and Shows'), manga: path.join(scratch, 'Manga') }
    // A phone linked to a test copy must never reach your real PC or your real cloud mailbox: the test copy gets a phone
    // key of its own (your real PC refuses it) and no cloud details to hand on (2026-11-24: a test phone got both).
    if (settings.phone?.token) settings.phone.token = crypto.createHash('sha256').update(`test:${settings.phone.token}`).digest('hex').slice(0, 48)
    if (!process.env.KOTATSU_CLOUD_TEST) delete settings.cloud
    fs.writeFileSync(file, JSON.stringify(settings, null, 2))
  } catch { /* no settings yet */ }
}
app.setPath('userData', userData)

// ----- The log: what went wrong and when, so problems on a friend's PC can be found and fixed -----
// AppData\Roaming\Kotatsu\kotatsu-log.txt on an installed copy (Settings › Problems › Copy the log puts it on the
// clipboard to send). Start-up, crashes of the window or a helper, page errors, server errors and updates go in it.
const LOG = path.join(userData, 'kotatsu-log.txt')
function log(...parts) {
  const text = parts.map((p) => (p instanceof Error ? p.stack || p.message : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')
  try {
    fs.mkdirSync(userData, { recursive: true })
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 1000000) {
      const keep = fs.readFileSync(LOG, 'utf8').slice(-500000)
      fs.writeFileSync(LOG, keep.slice(keep.indexOf('\n') + 1))
    }
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${text}\n`)
  } catch { /* nowhere to write: carry on */ }
}
process.kotatsuLog = log // for the server and updates (same process)
process.kotatsuLogFile = LOG
log(`Kotatsu ${app.getVersion()} starting (${installed ? 'installed' : 'folder copy'}${testing ? ', test run' : ''}; Windows ${os.release()}, ${os.arch()}, ${Math.round(os.totalmem() / 1e9)} GB)`)
process.on('uncaughtException', (error) => log('Error in the main process:', error))
process.on('unhandledRejection', (error) => log('Unhandled error in the main process:', error instanceof Error ? error : String(error)))
app.on('render-process-gone', (event, contents, details) => log('The window crashed:', details))
app.on('child-process-gone', (event, details) => { if (details.reason !== 'clean-exit') log('A helper process stopped:', details) })

// Kotatsu's identity in Windows, so the taskbar groups its window with the pinned icon.
const APP_ID = 'Kotatsu.App'
app.setName('Kotatsu')
app.setAppUserModelId(APP_ID)

// Already open: the open one comes to the front (see 'second-instance') and this copy stops before starting anything.
const first = testing || app.requestSingleInstanceLock()
if (!first) { log('Already open: handed over to the Kotatsu that is running'); app.exit(0) }

// When opened as Kotatsu.exe, keep a Kotatsu entry in the Start Menu (search "Kotatsu", then pin it).
function addToStartMenu() {
  if (path.basename(process.execPath).toLowerCase() !== 'kotatsu.exe') return
  const link = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Kotatsu.lnk')
  const details = {
    target: process.execPath,
    cwd: path.dirname(process.execPath),
    icon: path.join(here, 'renderer', 'app-icon.ico'),
    iconIndex: 0,
    appUserModelId: APP_ID,
    description: 'Watch anime, movies and shows, and read manga',
  }
  try {
    const current = shell.readShortcutLink(link)
    if (current.target === details.target && current.appUserModelId === APP_ID) return
    shell.writeShortcutLink(link, 'replace', details)
  } catch {
    shell.writeShortcutLink(link, 'create', details)
  }
}

let win = null
let tray = null
let quitting = false
let settings = {}
// Started by Windows at sign-in: stays in the tray until you open it.
const startHidden = process.argv.includes('--background')

// Settings › When you close Kotatsu: keep running in the tray (so the phone and downloads keep working), and start
// with Windows. Called at start and whenever those settings change.
function applyRunning() {
  if (testing) return
  const background = Boolean(settings.background)
  if (background && !tray) {
    tray = new Tray(path.join(here, 'renderer', 'app-icon.ico'))
    tray.setToolTip('Kotatsu')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Kotatsu', click: showWindow },
      { type: 'separator' },
      { label: 'Quit Kotatsu', click: () => quitProperly() },
    ]))
    tray.on('click', showWindow)
  } else if (!background && tray) {
    tray.destroy()
    tray = null
  }
  // Only the real app (Kotatsu.exe) is put in Windows' start-up list; a development copy would start Electron itself.
  const isApp = path.basename(process.execPath).toLowerCase() === 'kotatsu.exe'
  const login = { openAtLogin: Boolean(settings.startWithWindows && background), path: process.execPath, args: isApp ? ['--background'] : [here, '--background'] }
  if (isApp || !login.openAtLogin) app.setLoginItemSettings(login)
}

function showWindow() {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

async function start() {
  const { startServer, watchSettings } = await import('./server/server.js')
  settings = (await import('./server/store.js')).settings
  const port = await startServer()
  log(`Server started on port ${port}`)
  // Installed copies keep themselves up to date from GitHub releases (server/updates.js).
  import('./server/updates.js').then((u) => u.setUp({ installed: installed && !testing })).catch(() => {})
  watchSettings(applyRunning)
  applyRunning()
  // For testing the server without opening a window.
  if (testing) console.log(`KOTATSU_PORT=${port}`)
  if (process.env.KOTATSU_NO_WINDOW) {
    return
  }

  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: process.env.KOTATSU_PHONE_VIEW ? 320 : 900,
    minHeight: 600,
    backgroundColor: '#0C0C0E',
    title: 'Kotatsu',
    show: !process.env.KOTATSU_SHOTS && !(startHidden && settings.background), // test runs stay off your screen
    icon: path.join(here, 'renderer', 'app-icon.ico'),
    titleBarStyle: 'hidden',
    // See-through, so pages run under the window buttons (a soft shade behind them is in style.css).
    titleBarOverlay: { color: '#00000000', symbolColor: '#F4F4F5', height: 36 },
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win.setMenuBarVisibility(false)
  // Problems in the page go in the log too.
  win.webContents.on('console-message', (event, level, message, line, source) => {
    const lvl = event.level ?? level
    if (lvl === 'error' || lvl === 3) log('Page error:', String(event.message ?? message).slice(0, 2000), `(${event.sourceId ?? source}:${event.lineNumber ?? line})`)
  })
  win.webContents.on('did-fail-load', (event, code, description, url) => log('The page did not load:', code, description, url))
  win.on('unresponsive', () => log('The window stopped responding'))
  win.webContents.once('did-finish-load', () => log('Window ready'))
  // Video on a TV with a different refresh rate: that screen is made main while the player is open there.
  if (!testing) {
    mainDisplay.setUp(win, { here, userData, isAllowed: () => settings.switchMainScreen !== false })
    watchSettings(() => mainDisplay.update()) // switched off while watching: the old main display comes back at once
  }
  // Kept running: closing the window only hides it. What's playing or open stops first, so nothing carries on unseen.
  win.on('close', (event) => {
    if (quitting || !settings.background || testing) return
    event.preventDefault()
    win.webContents.executeJavaScript("window.kotatsuPlayer?.close?.(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))").catch(() => {})
    win.setFullScreen(false)
    win.hide()
    if (!settings.trayTold) {
      settings.trayTold = true
      import('./server/store.js').then((m) => m.saveSettings()).catch(() => {})
      new Notification({ title: 'Kotatsu is still running', body: 'It stays in the tray by the clock. Right-click its icon to quit.', icon: path.join(here, 'renderer', 'icon.png') }).show()
    }
  })
  // Full screen hides the window's own buttons (close, minimise), so there must always be a way out:
  // Escape leaves full screen first (a second Escape then closes the video or the reader), and F11 switches it.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (input.key === 'F11') {
      event.preventDefault()
      win.setFullScreen(!win.isFullScreen())
    } else if (input.key === 'Escape' && win.isFullScreen()) {
      event.preventDefault()
      win.setFullScreen(false)
    }
  })
  // Links to other sites open in the normal browser, never inside Kotatsu.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  // KOTATSU_PHONE_VIEW shows a test run the way a phone does (for checking the phone layout).
  if (process.env.KOTATSU_PHONE_VIEW) win.setContentSize(412, 892)
  win.loadURL(`http://127.0.0.1:${port}/${process.env.KOTATSU_PHONE_VIEW ? '?phone=1' : ''}`)
  if (process.env.KOTATSU_SHOTS) takeShots(process.env.KOTATSU_SHOTS)
}

// For checking the pages during development: KOTATSU_SHOTS="folder|#/home,#/discover" saves a picture of each page.
async function takeShots(spec) {
  const [folder, routes] = spec.split('|')
  const fs = await import('node:fs')
  win.webContents.on('console-message', (event) => console.log('page:', event.message))
  win.webContents.setAudioMuted(true) // test runs make no sound
  await new Promise((resolve) => win.webContents.once('did-finish-load', resolve))
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  for (const [n, entry] of routes.split(',').entries()) {
    // "#/page!selector" clicks that button once the page is up, then waits longer (for the player).
    const [route, click] = entry.split('!')
    await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(route)}`)
    await wait(5000)
    if (click) {
      await win.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(click)})?.click()`)
      await wait(Number(process.env.KOTATSU_WAIT || 40000))
    }
    if (click && process.env.KOTATSU_AFTER) {
      await win.webContents.executeJavaScript(process.env.KOTATSU_AFTER)
      await wait(1500)
    }
    // What the page shows, for tools/check-opens.cjs.
    console.log(`KOTATSU_PAGE=${JSON.stringify([route, await win.webContents.executeJavaScript("document.getElementById('page').innerText.trim().slice(0, 300)")])}`)
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(folder, `shot${n}.png`), image.toPNG())
  }
  win.close() // closes the normal way, so the torrent engine shuts down first
}

ipcMain.handle('pick-folder', async (_event, current) => {
  const result = await dialog.showOpenDialog(win, { defaultPath: current, properties: ['openDirectory', 'createDirectory'] })
  return result.canceled ? null : result.filePaths[0]
})
// AniList's own login page in a small window. AniList sends the login back in the address it opens next.
ipcMain.handle('anilist-login', (_event, clientId) => new Promise((resolve) => {
  const login = new BrowserWindow({
    width: 520, height: 760, parent: win, modal: true, title: 'Log in to AniList', backgroundColor: '#0C0C0E', autoHideMenuBar: true,
    webPreferences: { partition: 'persist:anilist' },
  })
  let done = false
  const check = (url) => {
    const token = /[#&]access_token=([^&]+)/.exec(url || '')?.[1]
    if (!token || done) return
    done = true
    resolve(decodeURIComponent(token))
    login.close()
  }
  login.webContents.on('will-redirect', (_e, url) => check(url))
  login.webContents.on('will-navigate', (_e, url) => check(url))
  login.webContents.on('did-navigate', (_e, url) => check(url))
  login.webContents.on('did-navigate-in-page', (_e, url) => check(url))
  login.on('closed', () => { if (!done) resolve(null) })
  login.loadURL(`https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(clientId)}&response_type=token`)
}))
ipcMain.handle('open-external', (_event, url) => {
  if (/^https:\/\//.test(url)) shell.openExternal(url)
})
ipcMain.handle('show-in-folder', (_event, target) => shell.showItemInFolder(target))
ipcMain.handle('leave-fullscreen', () => { if (win?.isFullScreen()) win.setFullScreen(false) })
ipcMain.handle('watching', (_event, on) => mainDisplay.setWatching(on))
ipcMain.handle('show-window', () => showWindow()) // the phone remote started something while the window was hidden
ipcMain.handle('toggle-fullscreen', () => {
  win.setFullScreen(!win.isFullScreen())
  return win.isFullScreen()
})

// Quitting the right way (the tray's Quit, and the phone remote's Close Kotatsu / Turn off PC): app.quit() alone skips
// window-all-closed, so the old main display wouldn't come back. With shutdown, Windows turns off once Kotatsu is closed.
let quittingProperly = false
async function quitProperly({ shutdown = false } = {}) {
  if (quittingProperly) return
  quittingProperly = true
  quitting = true
  try { win?.hide() } catch { /* already gone */ }
  await mainDisplay.restore().catch(() => {})
  try { const { stopServer } = await import('./server/server.js'); await stopServer() } catch { /* closing anyway */ }
  if (shutdown && !testing) {
    const { spawn } = await import('node:child_process')
    spawn('shutdown', ['/s', '/t', '5'], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
  }
  app.quit()
}
process.on('kotatsu-quit', (options) => quitProperly(options))

// Opened again while running: the open one comes forward. With no window at all (it never finished starting), that
// copy is stuck, so it closes and a fresh one starts in its place instead of Kotatsu silently never opening.
app.on('second-instance', () => {
  if (win) return showWindow()
  log('Opened again but no window had been made: starting afresh')
  app.relaunch()
  app.exit(0)
})
app.on('before-quit', () => { quitting = true })
app.whenReady().then(() => {
  if (!first) return
  if (!testing && !installed) addToStartMenu() // the installer makes its own Start Menu and desktop shortcuts
  return start()
}).catch((error) => {
  // Never left running without a window: say what went wrong (and where the details are), then close.
  log('Kotatsu could not start:', error)
  if (testing) { console.error('KOTATSU_FAILED', error?.stack || error); return app.exit(1) } // test runs show nothing
  dialog.showErrorBox('Kotatsu could not start', `${error?.message || error}

The details are in:
${LOG}

Send that file to whoever gave you Kotatsu.`)
  app.exit(1)
})
app.on('window-all-closed', async () => {
  await mainDisplay.restore().catch(() => {})
  const { stopServer } = await import('./server/server.js')
  await stopServer()
  app.quit()
})
