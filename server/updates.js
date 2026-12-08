// Updates for installed copies (the installer friends use): new versions come from Kotatsu's GitHub releases. With
// "Update automatically" on (the default) a new version downloads in the background and goes in the next time
// Kotatsu closes; off, Settings only says one is out (and can still get it). Your own copy runs from its folder, so it
// has nothing to update: what you change is there at once.
import { app } from 'electron'
import { createRequire } from 'node:module'
import { settings, saveSettings } from './store.js'
import { note } from './log.js'

const require = createRequire(import.meta.url)
let updater = null
const state = { enabled: false, checking: false, available: null, progress: 0, ready: null, error: null, checked: 0 }
const EVERY = 6 * 3600 * 1000

export const automatic = () => settings.autoUpdate !== false

// Only an installed copy (not a test run, not your own folder copy) looks for updates.
export function setUp({ installed }) {
  if (!installed) return
  try {
    updater = require('electron-updater').autoUpdater
  } catch (error) {
    note(`updates: ${error.message}`)
    return
  }
  state.enabled = true
  updater.autoDownload = automatic()
  updater.autoInstallOnAppQuit = true
  updater.logger = null
  updater.on('checking-for-update', () => { state.checking = true; state.error = null })
  updater.on('update-not-available', () => { state.checking = false; state.available = null; state.checked = Date.now() })
  updater.on('update-available', (info) => { state.checking = false; state.available = info.version; state.checked = Date.now(); note(`update ${info.version} is out`); process.kotatsuLog?.(`Update ${info.version} is out`) })
  updater.on('download-progress', (p) => { state.progress = Math.round(p.percent || 0) })
  updater.on('update-downloaded', (info) => { state.ready = info.version; note(`update ${info.version} downloaded: goes in when Kotatsu closes`); process.kotatsuLog?.(`Update ${info.version} downloaded: goes in when Kotatsu closes`) })
  updater.on('error', (error) => { state.checking = false; state.error = String(error?.message || error).split('\n')[0].slice(0, 200); process.kotatsuLog?.('Update problem:', error) })
  setTimeout(check, 20000) // a little after starting, so it doesn't slow the start down
  setInterval(check, EVERY)
}

export function check() {
  if (!updater) return
  updater.autoDownload = automatic()
  updater.checkForUpdates().catch((error) => { state.checking = false; state.error = String(error?.message || error).slice(0, 200) })
}

// Get the version that's out now (with automatic updates off), or put a downloaded one in at once.
export function download() { if (updater && state.available && !state.ready) updater.downloadUpdate().catch(() => {}) }
export function installNow() {
  if (!updater || !state.ready) return
  process.kotatsuLog?.(`Installing update ${state.ready} now`)
  updater.quitAndInstall(true, true)
}

export function setAutomatic(on) {
  settings.autoUpdate = Boolean(on)
  saveSettings()
  if (updater) updater.autoDownload = Boolean(on)
  if (on && state.available && !state.ready) download()
}

export const status = () => ({ ...state, version: app.getVersion(), automatic: automatic() })
