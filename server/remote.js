// The phone as a remote for Kotatsu on the PC (same Wi-Fi, phone linked, Settings › Phone switched on).
//  - On the PC: the window reports what it's playing (POST /api/remote/state) and hears commands as they come
//    (GET /api/remote/events, a stream kept open). A linked phone reads the state and sends commands
//    (GET /api/remote/state, POST /api/remote/command), through the phone door (server/phone.js).
//  - In the phone app: /api/pc/remote/... are passed on to the PC over the link (pcsync), so the phone's pages
//    never need the PC's address or key. In the phone's browser (a page from the PC itself) they're answered here.
import * as pcsync from './pcsync.js'
import { note } from './log.js'
import { progress, saveProgress } from './store.js'
let phoneAsked = 0

let state = { at: 0, playing: null }
const listeners = new Set()
const COMMANDS = new Set(['toggle', 'play', 'pause', 'seek', 'jump', 'volume', 'mute', 'next', 'skip', 'fullscreen', 'stop', 'open', 'subs', 'subshift', 'sleep'])

// What's playing on the PC: what the window last said, if it said it lately (it reports every second while playing).
function current() {
  const fresh = Date.now() - state.at < 6000
  return { reachable: true, playing: fresh ? state.playing : null }
}

function command(body) {
  const c = { action: String(body?.action || '') }
  if (!COMMANDS.has(c.action)) return { error: 'Unknown command.' }
  if (body.value !== undefined) c.value = Number(body.value)
  if (body.mode !== undefined) c.mode = String(body.mode).slice(0, 10)
  if (c.action === 'open') {
    // Open a page and press its play button there: the same page and button the phone shows.
    c.hash = String(body.hash || '').slice(0, 400)
    c.press = Object.fromEntries(Object.entries(body.press || {}).filter(([k, v]) => /^[a-z]+$/i.test(k) && typeof v === 'string').map(([k, v]) => [k, v.slice(0, 200)]))
    if (!c.hash.startsWith('#/') || !c.press.action) return { error: 'Nothing to open.' }
  }
  if (!listeners.size) return { error: 'Kotatsu’s window on your PC is closed.' }
  for (const res of listeners) res.write(`data: ${JSON.stringify(c)}\n\n`)
  return { ok: true }
}

export function addRoutes({ route, send, readBody }) {
  // ----- On the PC -----
  route('POST', '/api/remote/state', async (req, res) => {
    if (req.fromPhone) return send(res, 403, { error: 'Only Kotatsu’s window reports this.' })
    const b = await readBody(req)
    state = { at: Date.now(), playing: b.playing || null }
    send(res, 200, { ok: true })
  })
  route('GET', '/api/remote/events', async (req, res) => {
    if (req.fromPhone) return send(res, 403, { error: 'Only Kotatsu’s window listens here.' })
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
    res.write(': listening\n\n')
    listeners.add(res)
    const alive = setInterval(() => res.write(': still here\n\n'), 25000)
    req.on('close', () => { clearInterval(alive); listeners.delete(res) })
  })
  route('GET', '/api/remote/state', async (req, res) => {
    // Noted in the log the first time in a while, so it's clear the phone's remote can reach this PC.
    if (req.fromPhone && Date.now() - phoneAsked > 600000) note(`remote: the phone is connected${listeners.size ? '' : ' (but Kotatsu’s window isn’t listening)'}`)
    if (req.fromPhone) phoneAsked = Date.now()
    send(res, 200, current())
  })
  route('POST', '/api/remote/command', async (req, res) => {
    const r = command(await readBody(req))
    send(res, r.error ? 409 : 200, r)
  })

  // Close Kotatsu, or turn the PC off (from the phone, say from bed): main.js closes Kotatsu properly first, so the
  // main display goes back to how it was.
  route('POST', '/api/remote/power', async (req, res) => {
    const b = await readBody(req)
    const shutdown = b.what === 'shutdown'
    note(shutdown ? 'remote: turning the PC off' : 'remote: closing Kotatsu')
    send(res, 200, { ok: true })
    setTimeout(() => process.emit('kotatsu-quit', { shutdown }), 300)
  })

  // ----- What the phone's pages call -----
  route('GET', '/api/pc/remote/state', async (req, res) => {
    if (!pcsync.enabled) return send(res, 200, current())
    if (!pcsync.status().linked) return send(res, 200, { reachable: false })
    try { send(res, 200, await (await pcsync.ask('/api/remote/state', { wait: 2500 })).json()) } catch { send(res, 200, { reachable: false }) }
  })
  // Continue on this phone: the PC pauses, and the phone takes over at the same second (the phone's pages then press
  // Resume on it). Read from the PC's player, not the cloud, so it's where you are right now.
  route('POST', '/api/pc/handoff', async (req, res) => {
    if (!pcsync.enabled) return send(res, 409, { error: 'Only in the phone app.' })
    // Each step goes into the PC's log too, so if it goes wrong it can be found.
    const tell = (what) => { note(`handoff: ${what}`); pcsync.ask('/api/phone/problem', { body: { line: `handoff (built ${process.env.KOTATSU_BUILT || '?'}): ${what}` } }).catch(() => {}) }
    let playing = null
    try { ({ playing } = await (await pcsync.ask('/api/remote/state', { wait: 3000 })).json()) } catch (error) {
      return send(res, 502, { error: error.unlinked ? error.message : 'Your PC isn’t answering. Is Kotatsu open there, on the same Wi-Fi?' })
    }
    let info = playing?.info
    if (playing && !info) {
      // A PC window from before this was added: its own saved place (the player saves every few seconds), fetched now.
      await pcsync.syncFresh()
      const recent = Object.values(progress).filter((p) => /^(tt|al)/.test(p.id) && p.name === playing.name && Date.now() - (p.updated || 0) < 120000)
      info = recent.sort((a, b) => b.updated - a.updated)[0] || null
    }
    tell(`PC playing ${playing ? `${playing.name} at ${Math.round(playing.position)} s` : 'nothing'}; found ${info?.videoId || 'no title'}`)
    if (!info?.id || !info.videoId || !/^(tt\d+|al\d+)$/.test(info.id)) return send(res, 409, { error: 'Nothing playing on your PC to carry on with.' })
    pcsync.ask('/api/remote/command', { body: { action: 'pause' }, wait: 4000, allow: [409] })
      .then(async (r) => { if (!r.ok) tell(`PC didn't pause: ${(await r.json().catch(() => ({}))).error || r.status}`) })
      .catch((error) => tell(`PC didn't pause: ${error.message}`))
    const before = progress[info.id]
    const same = before?.videoId === info.videoId
    progress[info.id] = {
      id: info.id, type: info.type, name: info.name, poster: info.poster, background: info.background, logo: info.logo,
      anilistId: info.anilistId ?? null, episodes: info.episodes ?? null,
      videoId: info.videoId, season: info.season ?? null, episode: info.episode ?? null, episodeName: info.episodeName || '',
      // Exactly the PC's spot, so neither device counts as further ahead.
      position: Number(playing.position) || 0, duration: Number(playing.duration) || 0, finished: false,
      // The phone picks a source it can play itself (the PC's may be a file on the PC, or a format the phone can't decode).
      stream: same ? before.stream : null, updated: Date.now(),
      synced: same ? before.synced : false, started: same ? before.started : false, next: null,
    }
    saveProgress()
    tell(`carrying on from ${Math.round(progress[info.id].position)} s`)
    send(res, 200, { id: info.id })
  })
  // Watch on PC (from the phone's player): your PC takes this phone's spot, then plays it (Resume on that title).
  route('POST', '/api/pc/continue', async (req, res) => {
    const b = await readBody(req)
    if (!pcsync.enabled) return send(res, 409, { error: 'Only in the phone app.' })
    const info = b.info || {}
    if (!/^(tt\d+|al\d+)$/.test(info.id || '')) return send(res, 409, { error: 'This can’t be played on your PC.' })
    try {
      await pcsync.ask('/api/progress', { body: { ...info, position: Number(b.position) || 0, duration: Number(b.duration) || 0, stream: null }, wait: 6000 })
      const r = await pcsync.ask('/api/remote/command', { body: { action: 'open', hash: '#/home', press: { action: 'resume', id: info.id } }, wait: 6000, allow: [409] })
      const reply = await r.json()
      send(res, 200, reply.error ? { error: reply.error } : { ok: true })
    } catch (error) {
      send(res, 200, { error: error.unlinked ? error.message : 'Your PC isn’t answering. Is Kotatsu open there, on the same Wi-Fi?' })
    }
  })
  route('POST', '/api/pc/power', async (req, res) => {
    const body = await readBody(req)
    if (!pcsync.enabled) return send(res, 409, { error: 'Only in the phone app.' })
    try {
      const r = await pcsync.ask('/api/remote/power', { body: { what: body.what === 'shutdown' ? 'shutdown' : 'quit' }, wait: 5000, allow: [404] })
      if (r.status === 404) return send(res, 409, { error: 'Kotatsu on your PC needs restarting once before it can do this.' })
      send(res, 200, { ok: true })
    } catch (error) {
      send(res, 502, { error: error.unlinked ? error.message : 'Your PC isn’t answering. Is Kotatsu open there, on the same Wi-Fi?' })
    }
  })
  route('POST', '/api/pc/remote', async (req, res) => {
    const body = await readBody(req)
    if (!pcsync.enabled) { const r = command(body); return send(res, r.error ? 409 : 200, r) }
    try {
      const r = await pcsync.ask('/api/remote/command', { body, wait: 4000, allow: [409] })
      send(res, r.status, await r.json())
    } catch (error) {
      send(res, 502, { error: error.unlinked ? error.message : 'Your PC isn’t answering. Is Kotatsu open there, on the same Wi-Fi?' })
    }
  })
}
