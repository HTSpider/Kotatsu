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

patch('torrent.js',
  `import VERSION from '../version.cjs'
`,
  `import VERSION from '../version.cjs'

// Kotatsu: every connection attempt takes a line in the home router's connection table, and one that nobody answers
// keeps it for a minute or two. So attempts are capped across all torrents: at most KOTATSU_DIALING at once, and at most
// KOTATSU_DIALS_PER_SECOND new ones a second. People waiting their turn stay in each torrent's queue.
const KOTATSU_DIALING = 24
const KOTATSU_DIALS_PER_SECOND = 8
function kotatsuMayDial (client) {
  if ((client.kotatsuDialing || 0) >= KOTATSU_DIALING) return false
  const now = Date.now()
  const b = client.kotatsuDials || (client.kotatsuDials = { tokens: KOTATSU_DIALS_PER_SECOND, at: now })
  b.tokens = Math.min(KOTATSU_DIALS_PER_SECOND, b.tokens + (now - b.at) * KOTATSU_DIALS_PER_SECOND / 1000)
  b.at = now
  if (b.tokens >= 1) { b.tokens -= 1; return true }
  kotatsuDrainSoon(client)
  return false
}
function kotatsuDrainSoon (client) {
  if (client.kotatsuWake || client.destroyed) return
  client.kotatsuWake = setTimeout(() => { client.kotatsuWake = null; kotatsuDrainAll(client) }, Math.ceil(1000 / KOTATSU_DIALS_PER_SECOND))
  if (client.kotatsuWake.unref) client.kotatsuWake.unref()
}
function kotatsuDrainAll (client) {
  if (client.destroyed || !client.torrents) return
  for (const t of client.torrents) if (!t.destroyed && t._queue.length) t._drain()
}
`,
  'shared cap on connection attempts (helpers)')

patch('torrent.js',
  `this._numConns >= this.client.maxConns) {
      return
    }
`,
  `this._numConns + (this._kotatsuDialing || 0) >= this.client.maxConns) { // Kotatsu: attempts count too
      return
    }
    if (!this._queue.length || !kotatsuMayDial(this.client)) return // Kotatsu: shared cap on attempts
`,
  'shared cap on connection attempts (check)')

patch('torrent.js',
  `    peer.startConnectTimeout()
`,
  `    peer.startConnectTimeout()

    // Kotatsu: this attempt holds a place until it connects or fails, then the next one waiting (any torrent) goes.
    // The timer is only a safety net in case a connection never reports either.
    // The client is kept here: a closed torrent forgets it, and its connections can still finish after that.
    const kotatsuClient = this.client
    this._kotatsuDialing = (this._kotatsuDialing || 0) + 1
    kotatsuClient.kotatsuDialing = (kotatsuClient.kotatsuDialing || 0) + 1
    let kotatsuDialDone = false
    const kotatsuDialOver = () => {
      if (kotatsuDialDone) return
      kotatsuDialDone = true
      clearTimeout(kotatsuDialNet)
      this._kotatsuDialing -= 1
      kotatsuClient.kotatsuDialing -= 1
      queueMicrotask(() => kotatsuDrainAll(kotatsuClient))
    }
    const kotatsuDialNet = setTimeout(kotatsuDialOver, 30_000)
    if (kotatsuDialNet.unref) kotatsuDialNet.unref()
    conn.once('connect', kotatsuDialOver)
    conn.once('close', kotatsuDialOver)
`,
  'shared cap on connection attempts (count)')
