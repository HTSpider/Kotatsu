// Smooth video on a second screen (a TV) with a different refresh rate.
// Chromium times every frame for the Windows main display: with a 144Hz main monitor, a 60Hz TV got frames timed
// for 144Hz and juddered (measured: 144 ticks/s on the TV; with the TV as main, 60/s and no dropped frames).
// No Chromium switch changes that, so while the full-screen player is on another screen with a different refresh
// rate, that screen becomes the main display, and the old main display is put back afterwards.
// Games in full screen follow the main display, so Settings › Watching on a second screen can turn this off.
import { screen } from 'electron'
import { execFile } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'

let win = null
let helper = ''
let saved = ''          // user-data/main-display.json: the screen to put back (survives a crash)
let allowed = () => true // the setting (Settings › Watching on a second screen)
let watching = false    // the full-screen player is open (not the mini player)
let original = null     // Windows name of the screen that was main before Kotatsu switched, e.g. \\.\DISPLAY1
let busy = Promise.resolve()

const run = (...args) => new Promise((resolve, reject) => {
  execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, ...args], { windowsHide: true, timeout: 15000 },
    (error, stdout, stderr) => (error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout.trim())))
})

const remember = (name) => {
  original = name
  try {
    if (name) fs.writeFileSync(saved, JSON.stringify({ original: name }))
    else fs.rmSync(saved, { force: true })
  } catch { /* only matters after a crash */ }
}

// Windows' name for the screen Electron calls `display` (matched by its top-left corner in real pixels).
async function nameOf(display) {
  const corner = screen.dipToScreenPoint({ x: display.bounds.x, y: display.bounds.y })
  const list = (await run('list')).split(/\r?\n/).map((line) => line.split('|'))
  return list.find(([, x, y]) => Math.abs(Number(x) - corner.x) <= 2 && Math.abs(Number(y) - corner.y) <= 2)?.[0] || null
}

async function check() {
  // The window may already be gone (Kotatsu quitting): then the old main display still has to go back.
  const open = win && !win.isDestroyed()
  if (open && allowed() && watching && win.isVisible() && !win.isMinimized()) {
    const here = screen.getDisplayMatching(win.getBounds())
    const main = screen.getPrimaryDisplay()
    if (here.id === main.id) return
    // Only when the refresh rates differ; same rate means the timing already fits.
    if (!original && Math.round(here.displayFrequency) === Math.round(main.displayFrequency)) return
    const target = await nameOf(here)
    if (!target) return
    // Moved back to the screen that was main to begin with: simply put it back.
    if (target === original) { remember(null); await run('name', target); return }
    const before = await run('name', target)
    if (!original) remember(before)
  } else if (original) {
    const name = original
    remember(null)
    await run('name', name)
  }
}

// Changes one at a time, settling on whatever is true by the end.
export function update() {
  busy = busy.then(check).catch((error) => console.error('main display:', error.message))
  return busy
}

export function setUp(window, { here, userData, isAllowed }) {
  win = window
  if (isAllowed) allowed = isAllowed
  helper = path.join(here, 'tools', 'primary-display.ps1')
  saved = path.join(userData, 'main-display.json')
  // Kotatsu closed (or crashed) while the TV was main last time: put the old main display back.
  try {
    const left = JSON.parse(fs.readFileSync(saved, 'utf8')).original
    if (left) { original = left; update() }
  } catch { /* nothing to put back */ }
  let moveTimer = null
  win.on('moved', () => { clearTimeout(moveTimer); moveTimer = setTimeout(update, 400) })
  win.on('hide', update)
  win.on('minimize', update)
  win.on('show', update)
  win.on('restore', update)
}

export function setWatching(on) {
  if (watching === Boolean(on)) return
  watching = Boolean(on)
  update()
}

// Before quitting: the old main display must be back.
export async function restore() {
  watching = false
  await update()
}
