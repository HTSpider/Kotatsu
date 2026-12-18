// The torrent engine, in a process of its own (an Electron utility process). Downloading fast takes a lot of work, and
// here it can never hold up the rest of Kotatsu (the pages, the player's controls). server/torrents.js talks to it.
// Every Play and Download is a "job": one file inside one torrent. Play keeps the file in a cache folder that's emptied
// when you stop watching; Download saves it to your folders. Pressing Download while watching keeps the cached file
// and moves it to your folder once it's finished.
import WebTorrent from 'webtorrent'
import fs from 'node:fs'
import path from 'node:path'

const parent = process.parentPort
const TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.dler.org:6969/announce',
]
const VIDEO = /\.(mkv|mp4|m4v|avi|webm|mov|ts|m2ts|wmv|zip|cbz|rar|cbr|epub)$/i

let CACHE = ''
let keepSeeding = false
const send = (msg) => parent.postMessage(msg)
const note = (message) => send({ type: 'event', name: 'note', message })
const emit = (name, job, extra = {}) => send({ type: 'event', name, key: job.key, job: snapshot(job), ...extra })

// uTP and TCP both: tools/patch-webtorrent.cjs makes a failed uTP attempt switch to TCP at once.
// Every open connection takes a line in the home router's connection table, which only has room for a few thousand.
// 150 per torrent, with a dozen warm-ups open at once, filled it, and the router then dropped everyone else's new
// connections (Discord voice, web pages, Anki sync). 80 people at once is still plenty to stream from.
// maxConns alone wasn't enough: WebTorrent only counts people already connected, so it still dialled hundreds at once.
// tools/patch-webtorrent.cjs also caps attempts across all torrents (24 at once, 8 new a second).
const client = new WebTorrent({ maxConns: 80 })

// Warm-ups are guesses, so they're kept small: only the newest few are open (each list of streams warms its top 5),
// each one stops dialling new people once it has the torrent's details and keeps just a handful, and each closes after
// 2 minutes. The people it hears about are still noted, so Play gets the same head start.
const WARM_MAX = 5
const WARM_KEEP = 10
const WARM_LIFE = 2 * 60 * 1000
client.on('error', (error) => note(`torrent engine: ${error.message}`))

const jobs = new Map()
export const keyOf = (infoHash, fileIdx) => `${infoHash}-${fileIdx ?? 'x'}`

// What gets written to downloads.json (by the main process), so downloads carry on after a restart.
function saved(job) {
  const { key, infoHash, fileIdx, trackers, destination, title, kind, meta, added, done, filePath, fileName, size, paused } = job
  return { key, infoHash, fileIdx, trackers, destination, title, kind, meta, added, done, filePath, fileName, size, paused }
}
function persist() {
  send({ type: 'event', name: 'persist', downloads: [...jobs.values()].filter((j) => j.mode === 'download').map(saved) })
}

// What the main process mirrors of a job.
function snapshot(job) {
  const torrent = job.torrent
  const downloaded = job.done ? job.size : job.file ? job.file.downloaded : 0
  return {
    ...saved(job), mode: job.mode, error: job.error, attached: Boolean(job.file) || job.done,
    downloaded, speed: torrent && !job.done ? torrent.downloadSpeed : 0, peers: torrent ? torrent.numPeers : 0,
  }
}

// A torrent that's only being looked at or warmed up: in Kotatsu's own cache (never your folders), collecting the
// torrent's details and the people sharing it. When it's actually played or downloaded, begin() hands both over.
function peek(infoHash, trackers = []) {
  const existing = client.torrents.find((t) => t.infoHash === infoHash)
  if (existing) return existing
  // Make room: close the oldest warm-ups, but never one a pack's file list is waiting on.
  const warmOnes = client.torrents.filter((t) => t.peek && !t.destroyed && !t.listing)
  for (const old of warmOnes.slice(0, Math.max(0, warmOnes.length - WARM_MAX + 1))) old.destroy({ destroyStore: true })
  const magnet = `magnet:?xt=urn:btih:${infoHash}` + [...new Set([...(trackers || []), ...TRACKERS])].map((t) => '&tr=' + encodeURIComponent(t)).join('')
  const torrent = client.add(magnet, { path: path.join(CACHE, 'peek', infoHash), deselect: true })
  torrent.peek = true
  torrent.foundPeers = new Set()
  const remember = (addr) => { if (typeof addr === 'string') torrent.foundPeers.add(addr) }
  torrent.on('peer', remember)
  // Once paused, the people it hears about come as 'invalidPeer' instead: still worth remembering for Play.
  torrent.on('invalidPeer', (addr) => { if (torrent.paused) remember(addr) })
  torrent.once('ready', () => {
    if (torrent.destroyed || !torrent.peek) return
    torrent.pause()
    torrent.wires.slice(WARM_KEEP).forEach((wire) => wire.destroy())
  })
  torrent.on('error', () => {})
  setTimeout(() => {
    if (!torrent.destroyed && torrent.peek) torrent.destroy({ destroyStore: true })
  }, WARM_LIFE)
  return torrent
}

function warm(infoHash, trackers) {
  if (!/^[0-9a-f]{40}$/.test(infoHash || '')) return
  if (opening.has(infoHash)) return // already being opened for real
  peek(infoHash, trackers)
}

// The list of files in a torrent, without downloading any of them. Used to see which volumes a pack holds.
async function filesIn(infoHash, trackers) {
  const torrent = peek(infoHash, trackers)
  if (!torrent.ready) {
    torrent.listing = true
    try {
      await Promise.race([
        new Promise((resolve) => torrent.once('ready', resolve)),
        new Promise((resolve, reject) => setTimeout(() => reject(new Error('Nobody is sharing this pack right now.')), 60000)),
      ])
    } finally {
      torrent.listing = false
    }
  }
  return torrent.files.map((f, idx) => ({ idx, name: f.name, path: f.path, length: f.length }))
}

// Opens (or reuses) the job for one file. mode is 'stream' for Play, 'download' for Download.
function open({ infoHash, fileIdx, trackers = [], title, kind, meta, mode, destination }) {
  const key = keyOf(infoHash, fileIdx)
  let job = jobs.get(key)
  if (job) {
    if (mode === 'download' && job.mode !== 'download') {
      job.mode = 'download'
      job.paused = false
      if (!job.torrent && !job.done) begin(job)
      persist()
    }
    return snapshot(job)
  }
  job = {
    key, infoHash, fileIdx, trackers, title, kind, meta, mode, destination,
    added: Date.now(), done: false, paused: false, readers: 0,
    filePath: null, fileName: null, size: 0, error: null,
  }
  jobs.set(key, job)
  begin(job)
  if (mode === 'download') persist()
  return snapshot(job)
}

// One torrent for everyone who wants it. Several jobs can ask at the same moment (a season pack's episodes all start
// together), and handing a warm-up over takes a moment, so they share the one being opened instead of each adding it.
const opening = new Map() // infoHash -> Promise of the torrent
function torrentFor(infoHash, magnet, folder, announce) {
  const existing = client.torrents.find((t) => t.infoHash === infoHash && !t.peek && !t.destroyed)
  if (existing) return Promise.resolve(existing)
  if (opening.has(infoHash)) return opening.get(infoHash)
  const pending = new Promise((resolve, reject) => {
    const add = (head = null) => {
      try {
        // With a head start, the torrent's details are already known and the people sharing it are dialled at once.
        const torrent = client.add(head?.torrentFile || magnet, { path: folder, deselect: true, announce })
        if (head?.peers.length) {
          const dial = () => head.peers.forEach((addr) => { try { torrent.addPeer(addr) } catch { /* already known */ } })
          if (torrent.infoHash) dial()
          else torrent.once('infoHash', dial)
        }
        resolve(torrent)
      } catch (error) {
        const there = client.torrents.find((t) => t.infoHash === infoHash && !t.destroyed)
        if (there) resolve(there)
        else reject(error)
      }
    }
    const warmOne = client.torrents.find((t) => t.infoHash === infoHash && t.peek)
    if (warmOne) {
      const head = {
        torrentFile: warmOne.ready ? warmOne.torrentFile : null,
        peers: [...new Set([...warmOne.foundPeers || [], ...warmOne.wires.map((w) => w.remoteAddress && `${w.remoteAddress}:${w.remotePort}`).filter(Boolean)])],
      }
      warmOne.destroy({ destroyStore: true }, () => add(head))
    } else add()
  }).finally(() => opening.delete(infoHash))
  opening.set(infoHash, pending)
  return pending
}

function begin(job) {
  job.error = null
  // Downloads go straight to your folder; Play goes to the cache.
  job.folder = job.mode === 'download' ? job.destination : CACHE
  fs.mkdirSync(job.folder, { recursive: true })
  emit('begin', job)
  const magnet = `magnet:?xt=urn:btih:${job.infoHash}` +
    [...new Set([...job.trackers, ...TRACKERS])].map((t) => '&tr=' + encodeURIComponent(t)).join('')
  const fail = (error) => {
    job.error = error.message
    emit('failed', job, { message: error.message })
  }
  const attach = (torrent) => {
    job.torrent = torrent
    // fileIdx 'all': the whole torrent (a manga volume that's a folder of pictures, for example).
    if (job.fileIdx === 'all') {
      job.file = {
        whole: true,
        name: torrent.name,
        length: torrent.length,
        get downloaded() { return torrent.files.reduce((n, f) => n + f.downloaded, 0) },
        get progress() { return torrent.length ? this.downloaded / torrent.length : 0 },
        select() { torrent.files.forEach((f) => f.select()) },
      }
      job.fileName = torrent.name
      job.size = torrent.length
      job.filePath = torrent.files.length === 1 ? path.join(torrent.path, torrent.files[0].path) : path.join(torrent.path, torrent.name)
    } else {
      const file = job.fileIdx != null && torrent.files[job.fileIdx]
        ? torrent.files[job.fileIdx]
        : [...torrent.files].filter((f) => VIDEO.test(f.name)).sort((a, b) => b.length - a.length)[0] || torrent.files[0]
      job.file = file
      job.fileName = file.name
      job.size = file.length
      job.filePath = path.join(torrent.path, file.path)
    }
    reselect(torrent)
    // Playing: the start and end of the file come first (the video's details are there, and the player needs them
    // before anything shows). Matters most for a season pack, where those pieces would otherwise wait their turn.
    if (job.mode === 'stream' && job.file && !job.file.whole && torrent.pieceLength) {
      const first = Math.floor(job.file.offset / torrent.pieceLength)
      const last = Math.floor((job.file.offset + job.file.length - 1) / torrent.pieceLength)
      const head = Math.ceil((6 * 1024 * 1024) / torrent.pieceLength)
      const tail = Math.ceil((8 * 1024 * 1024) / torrent.pieceLength) // long 1080p videos keep a big index at the end
      try {
        torrent.critical(first, Math.min(last, first + head))
        torrent.critical(Math.max(first, last - tail), last)
      } catch { /* an older torrent without .critical: carry on */ }
    }
    emit('attached', job)
  }
  const use = (torrent) => {
    if (torrent.ready) return attach(torrent)
    torrent.once('ready', () => attach(torrent))
    torrent.once('error', fail)
  }
  torrentFor(job.infoHash, magnet, job.folder, [...new Set([...job.trackers, ...TRACKERS])]).then(use, fail)
}

// Only the files someone wants from a torrent are downloaded; a season pack doesn't download every episode.
function reselect(torrent) {
  const wanted = [...jobs.values()].filter((j) => j.torrent === torrent && j.file && !j.paused).map((j) => j.file)
  torrent.deselect(0, torrent.pieces.length - 1)
  for (const file of wanted) file.select()
}

// Folders in the stream cache that a torrent open right now is using (so Clear cache leaves them alone).
function cachePathsInUse() {
  const out = []
  for (const t of client.torrents) {
    if (!t.path?.startsWith(CACHE)) continue
    out.push(t.peek ? t.path : path.join(t.path, t.name || ''))
  }
  for (const j of jobs.values()) if (j.filePath?.startsWith(CACHE)) out.push(j.filePath)
  return out
}

// Checks every couple of seconds for finished files.
setInterval(() => {
  for (const job of jobs.values()) {
    if (job.done || !job.file || job.file.progress < 1) continue
    finish(job).catch((error) => { job.error = `Couldn't move the finished file: ${error.message}` })
  }
}, 2000)

async function finish(job) {
  if (job.finishing) return
  job.finishing = true
  // Its file is in the cache: Download was pressed while it played, or it came from a torrent that was already open for
  // streaming (the next episode of a pack). Either way it's moved to your folder.
  if (job.mode === 'download' && (job.folder !== job.destination || job.filePath?.startsWith(CACHE))) {
    // Started as Play, then Download was pressed: move the finished file out of the cache once nobody is watching it.
    while (job.readers > 0) await new Promise((r) => setTimeout(r, 3000))
    const target = path.join(job.destination, job.file.path)
    await stopTorrent(job, false)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    try {
      fs.renameSync(job.filePath, target)
    } catch {
      fs.copyFileSync(job.filePath, target) // a different drive
      fs.rmSync(job.filePath, { force: true })
    }
    job.filePath = target
  }
  job.done = true
  job.finishing = false
  if (job.mode === 'download') {
    emit('finished', job) // the main process adds anime to your library and tells the manga volumes code
    persist()
    if (!keepSeeding) {
      while (job.readers > 0) await new Promise((r) => setTimeout(r, 3000))
      await stopTorrent(job, false)
    }
  }
}

function stopTorrent(job, deleteFiles) {
  const torrent = job.torrent
  const own = job.file
  job.torrent = null
  job.file = null
  if (!torrent) return Promise.resolve()
  // Another job may still need the same torrent (another episode from a season pack), including one that's still
  // starting and hasn't been handed the torrent yet (Next episode opens before the last one closes).
  // A download from it counts even when finished: its file is in this torrent's folder, and destroying the torrent's
  // store would delete it (episodes 2 and 3 of a pack, kept ready while episode 1 streamed, went when 1 closed).
  const others = [...jobs.values()].some((j) => j !== job && (j.torrent === torrent || (j.infoHash === job.infoHash && (!j.done || j.mode === 'download'))))
  if (others) {
    reselect(torrent)
    if (deleteFiles && job.filePath) fs.rmSync(job.filePath, { recursive: true, force: true })
    return Promise.resolve()
  }
  // Pieces overlap neighbouring files, so bits of files nobody asked for get written too. Remove those half-files.
  const strays = own?.whole ? [] : torrent.files
    .filter((f) => f !== own && f.progress < 1 && ![...jobs.values()].some((j) => j.filePath === path.join(torrent.path, f.path)))
    .map((f) => path.join(torrent.path, f.path))
  return new Promise((resolve) => torrent.destroy({ destroyStore: deleteFiles }, () => {
    for (const stray of strays) fs.rmSync(stray, { force: true })
    resolve()
  }))
}

// The player was closed. Play-only jobs are removed with their cached file.
async function close(key) {
  const job = jobs.get(key)
  if (!job || job.mode === 'download') return
  jobs.delete(key)
  await stopTorrent(job, true)
  if (job.filePath && job.filePath.startsWith(CACHE)) {
    fs.rmSync(job.filePath, { force: true })
    const top = path.join(CACHE, path.relative(CACHE, job.filePath).split(path.sep)[0])
    // The pack's folder goes too, unless another episode from it is open (or still starting).
    if (top !== job.filePath && ![...jobs.values()].some((j) => j.filePath?.startsWith(top) || j.infoHash === job.infoHash)) fs.rmSync(top, { recursive: true, force: true })
  }
}

async function pause(key) {
  const job = jobs.get(key)
  if (!job || job.done) return
  job.paused = true
  await stopTorrent(job, false)
  persist()
}

function resume(key) {
  const job = jobs.get(key)
  if (!job || job.done || (!job.paused && !job.error)) return
  job.paused = false
  if (job.torrent && !job.torrent.destroyed) job.torrent = null
  begin(job)
  persist()
}

async function remove(key, deleteFile) {
  const job = jobs.get(key)
  if (!job) return
  jobs.delete(key)
  await stopTorrent(job, deleteFile)
  if (deleteFile && job.filePath) fs.rmSync(job.filePath, { recursive: true, force: true })
  persist()
}

// Part of a file, sent to the main process in pieces through its own message port, one piece each time it asks
// (so a slow reader never fills memory).
function read({ key, start, end }, port) {
  const job = jobs.get(key)
  if (!job?.file?.createReadStream) {
    port.postMessage({ type: 'error', message: 'That video is no longer open.' })
    port.close()
    return
  }
  job.readers++
  let finished = false
  const done = () => {
    if (finished) return
    finished = true
    job.readers--
    try { port.close() } catch { /* already closed */ }
  }
  const stream = job.file.createReadStream({ start, end })
  // The torrent library only rushes the next piece or two of what's being read and spends the rest of the speed
  // anywhere in the file, so playback crawls along at about its own speed and stalls. Instead, the next 32 MB in
  // front of the reader (a few minutes of video) are always the most wanted pieces.
  const torrent = job.torrent
  const size = torrent?.pieceLength || 0
  const ahead = size ? Math.ceil((32 * 1024 * 1024) / size) : 0
  const lastPiece = size ? Math.floor((job.file.offset + job.file.length - 1) / size) : 0
  let sent = 0
  let rushedFrom = -1
  const rushAhead = () => {
    if (!ahead) return
    const piece = Math.floor((job.file.offset + (start || 0) + sent) / size)
    if (piece === rushedFrom) return
    rushedFrom = piece
    try { torrent.critical(piece, Math.min(lastPiece, piece + ahead)) } catch { /* torrent closed */ }
  }
  rushAhead()
  stream.pause()
  stream.on('data', (chunk) => {
    stream.pause()
    sent += chunk.length
    rushAhead()
    port.postMessage({ type: 'data', chunk })
  })
  stream.on('end', () => { port.postMessage({ type: 'end' }); done() })
  stream.on('error', (error) => { port.postMessage({ type: 'error', message: error.message }); done() })
  port.on('message', (e) => {
    if (e.data?.type === 'more') stream.resume()
    else if (e.data?.type === 'stop') { stream.destroy(); done() }
  })
  port.on('close', () => { stream.destroy(); done() })
  port.start()
}

async function stopAll() {
  await new Promise((resolve) => client.destroy(() => resolve()))
}

// Which parts of a playing file are on the PC: for each [from, to] fraction of the file, whether every piece of it has
// arrived (subtitle timing is checked against the audio of those, server/subsync.js).
function have(key, parts) {
  const job = jobs.get(key)
  if (!job) return parts.map(() => false)
  if (job.done) return parts.map(() => true)
  const torrent = job.torrent, file = job.file
  if (!torrent?.bitfield || !file || file.whole || !torrent.pieceLength) return parts.map(() => false)
  return parts.map(([from, to]) => {
    const first = Math.floor((file.offset + Math.max(0, from) * file.length) / torrent.pieceLength)
    const last = Math.floor((file.offset + Math.min(1, to) * file.length - 1) / torrent.pieceLength)
    for (let i = first; i <= last; i++) if (!torrent.bitfield.get(i)) return false
    return true
  })
}
const methods = { open, warm, filesIn, close, pause, resume, remove, cachePathsInUse, stopAll, have }

parent.on('message', async (e) => {
  const msg = e.data
  if (msg.type === 'init') {
    CACHE = msg.cache
    keepSeeding = msg.keepSeeding
    try { fs.rmSync(CACHE, { recursive: true, force: true }) } catch { /* a file still open from last time; harmless */ }
    fs.mkdirSync(CACHE, { recursive: true })
    // Downloads from last time carry on.
    for (const entry of msg.downloads || []) {
      const job = { ...entry, mode: 'download', readers: 0, error: null }
      if (job.done && !(job.filePath && fs.existsSync(job.filePath))) continue // deleted outside Kotatsu
      jobs.set(job.key, job)
      if (!job.done && !job.paused) begin(job)
    }
    send({ type: 'ready' })
  } else if (msg.type === 'settings') {
    keepSeeding = msg.keepSeeding
  } else if (msg.type === 'read') {
    read(msg, e.ports[0])
  } else if (msg.type === 'call') {
    try {
      send({ type: 'reply', id: msg.id, result: await methods[msg.method](...(msg.args || [])) })
    } catch (error) {
      send({ type: 'reply', id: msg.id, error: error.message })
    }
  }
})

// How things stand, twice a second: every job, and the torrents that are open (for the Downloads tab and Play).
setInterval(() => {
  const torrents = {}
  for (const t of client.torrents) torrents[t.infoHash] = { ready: t.ready, peers: t.numPeers, found: t.foundPeers?.size || 0, since: t.kotatsuSince || 0 }
  send({ type: 'state', jobs: [...jobs.values()].map(snapshot), torrents })
}, 500)

// For the playback log: how each torrent is doing during its first minute.
setInterval(() => {
  for (const t of client.torrents) {
    t.kotatsuSince ||= Date.now()
    if (Date.now() - t.kotatsuSince > 60000) continue
    const kinds = t.wires.reduce((m, w) => ((m[w.type] = (m[w.type] || 0) + 1), m), {})
    note(`${t.peek ? 'warm-up' : 'playing'} ${t.infoHash.slice(0, 8)} ${Math.round((Date.now() - t.kotatsuSince) / 1000)}s: details=${t.ready} found=${t.foundPeers?.size ?? '-'} connected=${t.numPeers} waiting=${t._queue?.length ?? '-'} trying=${client.kotatsuPending?.size ?? '-'} ${JSON.stringify(kinds)} ${(t.downloadSpeed / 1e6).toFixed(1)} MB/s`)
  }
}, 4000)
