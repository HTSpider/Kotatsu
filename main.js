// Kotatsu's main process: opens the window and runs the local server everything else talks to.
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import fs from 'node:fs'

const here = path.dirname(fileURLToPath(import.meta.url))
// Test runs (KOTATSU_SHOTS / KOTATSU_NO_WINDOW) get their own copy of the data, so they never touch the Kotatsu you have open.
const testing = Boolean(process.env.KOTATSU_SHOTS || process.env.KOTATSU_NO_WINDOW)
// Everything Kotatsu saves (settings, progress, downloads list) lives next to the app, like Anki Card Miner's user-data.
const userData = path.join(here, testing ? 'user-data-test' : 'user-data')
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
    fs.writeFileSync(file, JSON.stringify(settings, null, 2))
  } catch { /* no settings yet */ }
}
app.setPath('userData', userData)

// Kotatsu's identity in Windows, so the taskbar groups its window with the pinned icon.
const APP_ID = 'Kotatsu.App'
app.setName('Kotatsu')
app.setAppUserModelId(APP_ID)

// Already open: the open one comes to the front (see 'second-instance') and this copy stops before starting anything.
const first = testing || app.requestSingleInstanceLock()
if (!first) app.exit(0)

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

async function start() {
  const { startServer } = await import('./server/server.js')
  const port = await startServer()
  // For testing the server without opening a window.
  if (process.env.KOTATSU_NO_WINDOW) {
    console.log(`KOTATSU_PORT=${port}`)
    return
  }

  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0C0C0E',
    title: 'Kotatsu',
    show: !process.env.KOTATSU_SHOTS, // test runs stay off your screen
    icon: path.join(here, 'renderer', 'app-icon.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0C0C0E', symbolColor: '#F4F4F5', height: 36 },
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win.setMenuBarVisibility(false)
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
  win.loadURL(`http://127.0.0.1:${port}/`)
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
ipcMain.handle('toggle-fullscreen', () => {
  win.setFullScreen(!win.isFullScreen())
  return win.isFullScreen()
})

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})
app.whenReady().then(() => {
  if (!first) return
  if (!testing) addToStartMenu()
  return start()
})
app.on('window-all-closed', async () => {
  const { stopServer } = await import('./server/server.js')
  await stopServer()
  app.quit()
})
