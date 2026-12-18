// Makes WebTorrent connect to people much faster, without flooding the home router. Runs after every `npm install`
// (see package.json "postinstall").
//   1. A uTP connection attempt gives up after 1.5 seconds instead of 5.
//   2. A failed uTP attempt goes straight to TCP, instead of retrying uTP three times (1 + 5 + 15 seconds) first.
//   3. Connection attempts are capped across all torrents (see KOTATSU_DIALING below).
// Without 1 and 2, a torrent with 200 people sharing it often connected to only 2-5 of them in the first 30 seconds.
// Without 3, WebTorrent dialled everyone it heard of at once: its maxConns only counts people already connected, not
// attempts still going. 815 attempts at the same moment filled the router's connection table, and the router then
// dropped everyone else's new connections (Discord streams, web pages).
const fs = require('fs')
const path = require('path')
const lib = path.join(__dirname, '..', 'node_modules', 'webtorrent', 'lib')

function patch(file, from, to, label) {
  const full = path.join(lib, file)
  let text = fs.readFileSync(full, 'utf8')
  if (text.includes(to)) return console.log(`webtorrent patch already in: ${label}`)
  if (Array.isArray(from)) from = [...from].reverse().find((f) => text.includes(f)) || from[0] // the newest older version first
  if (!text.includes(from)) throw new Error(`webtorrent patch "${label}" no longer fits ${file}; WebTorrent may have changed`)
  text = text.replace(from, to)
  fs.writeFileSync(full, text)
  console.log(`webtorrent patched: ${label}`)
}

patch('peer.js', 'const CONNECT_TIMEOUT_UTP = 5_000', 'const CONNECT_TIMEOUT_UTP = 1_500 // Kotatsu: was 5_000', 'quicker uTP give-up')

patch('torrent.js',
  `    conn.on('close', () => {
      if (this.destroyed) return

      if (peer.retries >= RECONNECT_WAIT.length) {`,
  `    conn.on('close', () => {
      if (this.destroyed) return

      // Kotatsu: a failed uTP attempt goes straight to TCP instead of retrying uTP three times first.
      if (this.client.utp && peer.type === Peer.TYPE_UTP_OUTGOING && !peer.connected && !peer.kotatsuTcpTried) {
        const newPeer = this._addPeer(peer.addr, 'tcp', peer.source)
        if (newPeer) { newPeer.retries = 0; newPeer.kotatsuTcpTried = true }
        return
      }

      if (peer.retries >= RECONNECT_WAIT.length) {`,
  'uTP failure falls back to TCP at once')

// Older Kotatsu versions of the patches below, so an already-patched WebTorrent (the built app's) is upgraded in place.
const older = require('./webtorrent-patch-0.2.19.json')

patch('torrent.js',
  [`import VERSION from '../version.cjs'
`, older.helpers],
  `import VERSION from '../version.cjs'

// Kotatsu: every connection attempt takes a line in the home router's connection table, and one that nobody answers
// keeps it for a minute or two. So attempts are capped across all torrents: at most KOTATSU_DIALING at once, and at most
// KOTATSU_DIALS_PER_SECOND new ones a second. People waiting their turn stay in each torrent's queue.
// What you're playing or downloading goes first: warm-ups (torrent.peek) get at most KOTATSU_WARM_DIALING of the places,
// and none while a real torrent still has people to try. Freed places go round the torrents in turn, newest first, so an
// old torrent with hundreds of dead addresses can't take every one.
// Attempts are counted from the ones actually still open, and one older than KOTATSU_DIAL_GIVE_UP no longer counts. A
// running count that missed a single "done" crept up over a long session until nothing dialled at all (every film sat
// at 0 people, 2026-12-18).
const KOTATSU_DIALING = 48
const KOTATSU_DIALS_PER_SECOND = 16
const KOTATSU_WARM_DIALING = 12
const KOTATSU_DIAL_GIVE_UP = 30_000
function kotatsuDialing (client, torrent) {
  const pending = client.kotatsuPending
  let all = 0; let warm = 0; let mine = 0
  if (!pending) return { all, warm, mine }
  const now = Date.now()
  for (const [conn, a] of pending) {
    if (now - a.at > KOTATSU_DIAL_GIVE_UP || conn.destroyed || a.torrent.destroyed) { pending.delete(conn); continue }
    all++
    if (a.warm) warm++
    if (a.torrent === torrent) mine++
  }
  return { all, warm, mine }
}
const kotatsuWants = (t) => !t.destroyed && !t.paused && t._queue && t._queue.length > 0 &&
  t._numConns + kotatsuDialing(t.client, t).mine < t.client.maxConns
function kotatsuMayDial (client, torrent) {
  const n = kotatsuDialing(client, torrent)
  if (n.all >= KOTATSU_DIALING) { kotatsuDrainSoon(client); return false }
  if (torrent.peek) {
    if (n.warm >= KOTATSU_WARM_DIALING) { kotatsuDrainSoon(client); return false }
    if (client.torrents.some((t) => !t.peek && kotatsuWants(t))) { kotatsuDrainSoon(client); return false }
  }
  const now = Date.now()
  const b = client.kotatsuDials || (client.kotatsuDials = { tokens: KOTATSU_DIALS_PER_SECOND, at: now })
  b.tokens = Math.min(KOTATSU_DIALS_PER_SECOND, b.tokens + (now - b.at) * KOTATSU_DIALS_PER_SECOND / 1000)
  b.at = now
  if (b.tokens >= 1) { b.tokens -= 1; return true }
  kotatsuDrainSoon(client)
  return false
}
// While anyone is held back, look again shortly (also catches places freed by the 30-second give-up).
function kotatsuDrainSoon (client) {
  if (client.kotatsuWake || client.destroyed) return
  client.kotatsuWake = setTimeout(() => { client.kotatsuWake = null; kotatsuDrainAll(client) }, 250)
  if (client.kotatsuWake.unref) client.kotatsuWake.unref()
}
function kotatsuDrainAll (client) {
  if (client.destroyed || !client.torrents) return
  const list = client.torrents.filter(kotatsuWants).reverse()
  list.sort((x, y) => (x.peek ? 1 : 0) - (y.peek ? 1 : 0))
  // Each _drain dials at most one person: go round until a whole round dials nobody.
  for (let round = 0; round < 64; round++) {
    const before = client.kotatsuPending ? client.kotatsuPending.size : 0
    for (const t of list) if (!t.destroyed) t._drain()
    if ((client.kotatsuPending ? client.kotatsuPending.size : 0) === before) break
  }
}
`,
  'shared cap on connection attempts (helpers, v2)')

patch('torrent.js',
  [`this._numConns >= this.client.maxConns) {
      return
    }
`, older.check],
  `this._numConns >= this.client.maxConns) { // Kotatsu: attempts count too (in kotatsuWants)
      return
    }
    if (!kotatsuWants(this) || !kotatsuMayDial(this.client, this)) return // Kotatsu: shared cap on attempts
`,
  'shared cap on connection attempts (check, v2)')

patch('torrent.js',
  [`    peer.startConnectTimeout()
`, older.count],
  `    peer.startConnectTimeout()

    // Kotatsu: this attempt holds a place until it connects or fails, then the next one waiting (any torrent) goes.
    // The client is kept here: a closed torrent forgets it, and its connections can still finish after that.
    const kotatsuClient = this.client
    const kotatsuPending = kotatsuClient.kotatsuPending || (kotatsuClient.kotatsuPending = new Map())
    kotatsuPending.set(conn, { at: Date.now(), warm: Boolean(this.peek), torrent: this })
    const kotatsuDialOver = () => {
      if (kotatsuPending.delete(conn)) queueMicrotask(() => kotatsuDrainAll(kotatsuClient))
    }
    conn.once('connect', kotatsuDialOver)
    conn.once('close', kotatsuDialOver)
`,
  'shared cap on connection attempts (count, v2)')
