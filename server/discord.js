// Discord status ("Watching Frieren · Episode 5"), when switched on in Settings. Talks to the Discord app on this PC
// through its local pipe (Discord's Rich Presence). Discord needs an Application ID for this (made once at
// discord.com/developers), saved in settings.discord.appId.
import net from 'node:net'
import { settings } from './store.js'

let socket = null
let connecting = null
let readyFor = null // the app ID the open connection was made with
let last = '' // the last status sent, so the same one isn't sent again
let clearTimer = null

function frame(op, data) {
  const body = Buffer.from(JSON.stringify(data))
  const head = Buffer.alloc(8)
  head.writeInt32LE(op, 0)
  head.writeInt32LE(body.length, 4)
  return Buffer.concat([head, body])
}

function close() {
  try { socket?.destroy() } catch { /* already gone */ }
  socket = null
  readyFor = null
  last = ''
}

// Discord listens on discord-ipc-0 (or -1, -2… when several Discord apps are open).
function connect(appId) {
  if (socket && readyFor === appId) return Promise.resolve(socket)
  if (connecting) return connecting
  close()
  connecting = (async () => {
    for (let i = 0; i < 10; i++) {
      const s = await new Promise((resolve) => {
        const c = net.createConnection(`\\\\?\\pipe\\discord-ipc-${i}`)
        c.once('connect', () => resolve(c))
        c.once('error', () => resolve(null))
      })
      if (!s) continue
      const ready = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 4000)
        s.once('data', (data) => {
          clearTimeout(timer)
          resolve(data.length > 8 && data.readInt32LE(0) === 1 && /"READY"/.test(data.subarray(8).toString()))
        })
        s.once('error', () => resolve(false))
        s.write(frame(0, { v: 1, client_id: appId }))
      })
      if (!ready) {
        s.destroy()
        continue
      }
      s.on('error', close)
      s.on('close', close)
      s.on('data', () => {}) // replies aren't needed
      socket = s
      readyFor = appId
      return s
    }
    return null
  })().finally(() => { connecting = null })
  return connecting
}

const on = () => Boolean(settings.discord?.on && settings.discord?.appId)

async function send(activity) {
  const key = JSON.stringify(activity)
  if (key === last) return
  const s = await connect(String(settings.discord.appId)).catch(() => null)
  if (!s) return
  last = key
  s.write(frame(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: String(Date.now()) }))
}

// While something plays: the title, the episode, and the time left (Discord counts it down itself).
export function watching({ name, episode, season, kind, poster, position, duration, paused }) {
  if (!on()) return
  clearTimeout(clearTimer)
  const part = kind === 'series' && season ? `Season ${season} · Episode ${episode}` : episode ? `Episode ${episode}` : kind === 'movie' ? 'Movie' : ''
  const activity = {
    type: 3, // Watching
    details: String(name || 'Something').slice(0, 120),
    state: (paused ? `${part ? `${part} · ` : ''}Paused` : part || undefined)?.slice(0, 120),
    assets: { large_image: /^https:\/\//.test(poster || '') ? poster : undefined, large_text: String(name || '').slice(0, 120) || undefined },
  }
  // Rounded so the countdown doesn't make a new status every second.
  if (!paused && duration) activity.timestamps = { end: Math.round((Date.now() + (duration - position) * 1000) / 15000) * 15000 }
  send(activity).catch(() => {})
}

export function reading({ name, chapter, page, pages, poster, japanese }) {
  if (!on()) return
  clearTimeout(clearTimer)
  // The reader has no "closed" message; a few minutes without turning a page counts as stopped.
  clearTimer = setTimeout(stopped, 3 * 60 * 1000)
  send({
    type: 0,
    details: `Reading ${String(name || 'manga').slice(0, 110)}`,
    state: `${japanese ? 'Japanese · ' : ''}Chapter ${chapter}${pages ? ` · Page ${page} of ${pages}` : ''}`.slice(0, 120),
    assets: { large_image: /^https:\/\//.test(poster || '') ? poster : undefined, large_text: String(name || '').slice(0, 120) || undefined },
  }).catch(() => {})
}

// Nothing playing or open any more: take the status down (after a moment, so moving to the next episode doesn't flicker).
export function stopped() {
  clearTimeout(clearTimer)
  clearTimer = setTimeout(() => {
    if (socket) socket.write(frame(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid }, nonce: String(Date.now()) }))
    last = ''
  }, 8000)
}

export function turnedOff() {
  close()
}

// For Settings: whether the Discord app answered.
export async function test() {
  if (!settings.discord?.appId) return { connected: false }
  const s = await connect(String(settings.discord.appId)).catch(() => null)
  return { connected: Boolean(s) }
}
