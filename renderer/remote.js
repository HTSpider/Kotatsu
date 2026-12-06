// Kotatsu on the PC, steered from the phone app (server/remote.js): this window says what it's playing every second,
// and does what the phone asks (pause, volume, jump, next episode, skip, full screen, stop, or open a title and play).
// Only in the PC window; the phone's own pages have the remote screen (renderer/phone.js).
import { api } from './app.js'
import { isPhone } from './phone.js'

if (!isPhone) start()

// Turn off PC after this episode (set from the phone): when the video ends, Kotatsu closes properly (main display
// back) and the PC turns off. Called off if the player is closed first.
let sleepAfter = false
function sleepCheck() {
  const p = window.kotatsuPlayer
  if (!sleepAfter) return
  if (!p?.remote || !document.querySelector('#player-root .player')) { sleepAfter = false; return }
  const d = p.remote.duration()
  if (p.video.ended || (d && p.position() >= d - 1.5)) {
    sleepAfter = false
    api('/api/remote/power', { what: 'shutdown' }).catch(() => {})
  }
}

function snapshot() {
  const p = window.kotatsuPlayer
  const el = document.querySelector('#player-root .player')
  if (!p?.remote || !el) return null
  const v = p.video
  return {
    name: p.remote.name, sub: p.remote.sub, art: p.remote.art,
    position: Math.round(p.position() * 10) / 10, duration: Math.round(p.remote.duration()),
    paused: v.paused, volume: Math.round(v.volume * 100) / 100, muted: v.muted,
    next: p.remote.next?.label || '', skip: p.remote.skip(), mini: el.classList.contains('mini'),
    // What it is, so the phone can carry on from here ("Continue on this phone"). Never for the local add-on.
    key: p.key || '',
    subs: p.remote.subs?.() || null,
    sleep: sleepAfter,
    info: p.info?.id && p.info.videoId && !p.info.private ? p.info : null,
  }
}

let sent = ''
let sentAt = 0
function report(force = false) {
  const body = JSON.stringify({ playing: snapshot() })
  // Sent when something changed, and at least every few seconds (so the phone knows the PC is still there).
  if (!force && body === sent && Date.now() - sentAt < 3000) return
  sent = body
  sentAt = Date.now()
  api('/api/remote/state', JSON.parse(body)).catch(() => {})
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const kebab = (k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

// Open the page the phone is on and press the same button there (Play, an episode, a Continue watching card).
async function openAndPress(hash, press) {
  await window.kotatsuPlayer?.close?.()
  window.kotatsu?.showWindow?.()
  const page = document.getElementById('page')
  const before = page.firstElementChild
  if (location.hash !== hash) {
    location.hash = hash
    // Wait for the new page to be drawn (its first element changes), so its buttons belong to the right title.
    for (let i = 0; i < 150 && page.firstElementChild === before; i++) await wait(100)
  }
  const selector = Object.entries(press).map(([k, v]) => `[data-${kebab(k)}="${CSS.escape(v)}"]`).join('')
  let button = null
  for (let i = 0; i < 150 && !(button = page.querySelector(selector)) && !page.querySelector(`[data-action="${CSS.escape(press.action)}"]`); i++) await wait(100)
  if (!button) {
    // The page is up but doesn't show that exact button (a card further along the row, say): the same button, made here.
    button = document.createElement('button')
    button.hidden = true
    for (const [k, v] of Object.entries(press)) button.dataset[k] = v
    page.append(button)
    setTimeout(() => button.remove(), 1000)
  }
  button.click()
}

async function run(c) {
  const p = window.kotatsuPlayer
  const v = p?.video
  if (c.action === 'open') return openAndPress(c.hash, c.press)
  if (!p?.remote) return
  if (c.action === 'toggle') v.paused ? v.play() : v.pause()
  else if (c.action === 'play') v.play()
  else if (c.action === 'pause') v.pause()
  else if (c.action === 'seek') p.seek(Math.max(0, c.value))
  else if (c.action === 'jump') p.seek(Math.max(0, p.position() + c.value))
  else if (c.action === 'volume') p.remote.setVolume(Math.min(Math.max(c.value, 0), 1))
  else if (c.action === 'mute') p.remote.toggleMute()
  else if (c.action === 'next') await p.remote.next?.play()
  else if (c.action === 'skip') p.remote.doSkip()
  else if (c.action === 'subs') p.remote.setSubMode?.(c.mode)
  else if (c.action === 'subshift') p.remote.setShift?.(c.mode === 'reset' ? 'reset' : c.value)
  else if (c.action === 'fullscreen') window.kotatsu?.toggleFullscreen?.()
  else if (c.action === 'stop') await p.close()
  else if (c.action === 'sleep') sleepAfter = Boolean(c.value)
}

function start() {
  setInterval(() => { sleepCheck(); report() }, 1000)
  const events = new EventSource('/api/remote/events') // reconnects by itself
  events.onmessage = (e) => {
    let c
    try { c = JSON.parse(e.data) } catch { return }
    run(c).catch(() => {}).finally(() => setTimeout(() => report(true), 250))
  }
}
