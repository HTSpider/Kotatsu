// Makes WebTorrent connect to people much faster. Runs after every `npm install` (see package.json "postinstall").
//   1. A uTP connection attempt gives up after 1.5 seconds instead of 5.
//   2. A failed uTP attempt goes straight to TCP, instead of retrying uTP three times (1 + 5 + 15 seconds) first.
// Without this, a torrent with 200 people sharing it often connected to only 2-5 of them in the first 30 seconds.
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
