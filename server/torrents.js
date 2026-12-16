// Kotatsu's side of the torrent engine. The engine itself runs in its own process (server/engine.mjs), so downloading
// fast never holds up the pages or the player. This module keeps a copy of every job (updated twice a second) and
// passes requests through, so the rest of Kotatsu uses it the same way as before.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { app, utilityProcess, MessageChannelMain } from 'electron'
import { settings, downloads, saveDownloads } from './store.js'
import { addFile } from './anime.js'
import { note } from './log.js'

const CACHE = path.join(app.getPath('userData'), 'stream-cache')
const here = path.dirname(fileURLToPath(import.meta.url))

export const keyOf = (infoHash, fileIdx) => `${infoHash}-${fileIdx ?? 'x'}`

export function folderFor(kind) {
  if (kind === 'anime') return settings.folders.anime
  if (kind === 'manga') return settings.folders.manga
  return settings.folders.movies
}

// Other parts of Kotatsu that want to know when a download finishes (Japanese manga volumes).
export const whenFinished = []

// ----- The engine process -----

let engine = null
let started = null
const waiting = new Map() // call id -> { resolve, reject }
let nextId = 1
const jobs = new Map() // key -> the copy of a job (the same object every time, so its .ready promise can be awaited)
let liveTorrents = {}

function startEngine() {
  engine = utilityProcess.fork(path.join(here, 'engine.mjs'), [], { serviceName: 'Kotatsu torrents' })
  started = new Promise((resolve) => {
    const onMessage = (msg) => {
      if (msg.type === 'ready') resolve()
      else handle(msg)
    }
    engine.on('message', onMessage)
  })
  engine.on('exit', (code) => {
    if (stopping) return
    // It shouldn't stop on its own; if it does, start it again so downloads carry on.
    note(`torrent engine stopped (code ${code}); starting it again`)
    for (const { reject } of waiting.values()) reject(new Error('The torrent engine restarted. Try again.'))
    waiting.clear()
    setTimeout(startEngine, 1000)
  })
  engine.postMessage({ type: 'init', cache: CACHE, keepSeeding: Boolean(settings.keepSeeding), downloads: [...downloads] })
}
let stopping = false
startEngine()
// Keep sharing finished downloads can be changed in Settings; tell the engine now and then.
setInterval(() => engine?.postMessage({ type: 'settings', keepSeeding: Boolean(settings.keepSeeding) }), 2000)

function call(method, ...args) {
  return started.then(() => new Promise((resolve, reject) => {
    const id = nextId++
    waiting.set(id, { resolve, reject })
    engine.postMessage({ type: 'call', id, method, args })
  }))
}

// The copy of a job, with a .ready promise that settles when the engine has the torrent's details (or fails).
function mirror(snap) {
  let job = jobs.get(snap.key)
  if (!job) {
    job = { key: snap.key, readers: 0 }
    fresh(job)
    jobs.set(snap.key, job)
  }
  Object.assign(job, snap)
  if (snap.attached && !job.settled) settle(job)
  return job
}
function fresh(job) {
  job.settled = false
  job.ready = new Promise((resolve, reject) => { job.resolveReady = resolve; job.rejectReady = reject })
  job.ready.catch(() => {})
}
function settle(job, error) {
  if (job.settled) return
  job.settled = true
  if (error) job.rejectReady(error)
  else job.resolveReady(job)
}

function handle(msg) {
  if (msg.type === 'reply') {
    const w = waiting.get(msg.id)
    waiting.delete(msg.id)
    if (msg.error) w?.reject(new Error(msg.error))
    else w?.resolve(msg.result)
  } else if (msg.type === 'state') {
    liveTorrents = msg.torrents || {}
    const keys = new Set()
    for (const snap of msg.jobs) {
      mirror(snap)
      keys.add(snap.key)
    }
    // Jobs the engine no longer has (closed or removed), except files on your PC that never were the engine's.
    for (const [key, job] of jobs) if (!keys.has(key) && job.mode !== 'local' && !job.pending) jobs.delete(key)
  } else if (msg.type === 'event') {
    if (msg.name === 'note') return note(msg.message)
    if (msg.name === 'persist') {
      downloads.length = 0
      downloads.push(...msg.downloads)
      saveDownloads()
      return
    }
    const job = mirror(msg.job)
    if (msg.name === 'begin') {
      if (job.settled) fresh(job)
    } else if (msg.name === 'attached') settle(job)
    else if (msg.name === 'failed') settle(job, new Error(msg.message))
    else if (msg.name === 'finished') {
      // A downloaded anime episode joins your library, so it plays from your PC (and can be mined) from now on.
      if (job.kind === 'anime') addFile(job.filePath, job.meta?.anilistId, job.meta?.episode)
      for (const hook of whenFinished) hook(job)
    }
  }
}

// ----- What the rest of Kotatsu uses -----

export const get = (key) => jobs.get(key)
// For each [from, to] fraction of a playing file, whether all of it has downloaded (your own files: all of it).
export function have(key, parts) {
  const job = jobs.get(key)
  if (!job || job.mode === 'local' || job.done) return Promise.resolve(parts.map(() => Boolean(job)))
  return call('have', key, parts).catch(() => parts.map(() => false))
}

// How a torrent is doing right now, if it's open (warmed up or playing). Up to half a second old.
export function live(infoHash) {
  return liveTorrents[infoHash] || null
}

export function warm(infoHash, trackers) {
  if (!/^[0-9a-f]{40}$/.test(infoHash || '')) return
  call('warm', infoHash, trackers).catch(() => {})
}

export function filesIn(infoHash, trackers, kind) {
  return call('filesIn', infoHash, trackers, kind)
}

// Opens (or reuses) the job for one file. Returns its copy straight away; .ready settles when it's found.
export function open({ infoHash, fileIdx, trackers = [], title, kind, meta, mode }) {
  const key = keyOf(infoHash, fileIdx)
  const job = jobs.get(key) || mirror({ key, infoHash, fileIdx, trackers, title, kind, meta, mode, done: false, paused: false, size: 0, downloaded: 0 })
  if (mode === 'download') job.mode = 'download'
  job.pending = true // until the engine has it (so a state message from just before doesn't drop it)
  call('open', { infoHash, fileIdx, trackers, title, kind, meta, mode, destination: folderFor(kind) })
    .then((snap) => mirror(snap))
    .catch((error) => settle(job, error))
    .finally(() => { job.pending = false })
  return job
}

// A file that's already on your PC (an anime episode in your library). No torrent; it just plays.
export function openLocal({ filePath, title, kind, meta, forPhone = false }) {
  // From the whole path: episodes of one pack end the same way (Bloodhounds 7 and 8 both end "1080p.WEB-DL.DV.HDR10....mkv"),
  // and when they shared a key, closing one for Next episode closed the other. A phone carrying on from the PC gets its
  // own, so closing the PC's player doesn't cut the phone off.
  const key = (forPhone ? 'local-p' : 'local-') + crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 24)
  let job = jobs.get(key)
  if (!job) {
    const size = fs.statSync(filePath).size
    job = {
      key, title, kind, meta, mode: 'local', done: true, paused: false, readers: 0, error: null,
      filePath, fileName: path.basename(filePath), size, added: Date.now(), ready: Promise.resolve(), settled: true,
    }
    jobs.set(key, job)
  }
  return job
}

export function cachePathsInUse() {
  return call('cachePathsInUse').catch(() => [CACHE]) // if the engine can't answer, leave the whole cache alone
}

export function list() {
  return [...jobs.values()].map((job) => {
    const downloaded = job.done ? job.size : job.downloaded || 0
    const speed = job.done ? 0 : job.speed || 0
    return {
      key: job.key,
      infoHash: job.infoHash || null,
      title: job.title,
      kind: job.kind,
      mode: job.mode,
      meta: job.meta,
      fileName: job.fileName,
      filePath: job.done ? job.filePath : null,
      size: job.size,
      downloaded,
      progress: job.size ? downloaded / job.size : 0,
      speed,
      peers: job.peers || 0,
      timeLeft: speed > 0 ? (job.size - downloaded) / speed : null,
      done: job.done,
      paused: job.paused,
      ready: Boolean(job.attached) || job.done,
      error: job.error,
      added: job.added,
    }
  })
}

export async function close(key) {
  const job = jobs.get(key)
  if (!job || job.mode === 'download') return
  jobs.delete(key)
  if (job.mode === 'local') return // your own file; nothing to tidy
  await call('close', key).catch(() => {})
}

export async function pause(key) {
  const job = jobs.get(key)
  if (job && !job.done) job.paused = true
  await call('pause', key)
}

export function resume(key) {
  const job = jobs.get(key)
  if (job) {
    job.paused = false
    job.error = null
  }
  call('resume', key).catch(() => {})
}

export async function remove(key, deleteFile) {
  const job = jobs.get(key)
  jobs.delete(key)
  if (job?.mode === 'local') return
  await call('remove', key, deleteFile)
}

// A readable stream of part of the file: from your disk once it's finished, else from the engine, piece by piece.
export async function readStream(job, start, end) {
  if (job.done && job.filePath && fs.existsSync(job.filePath)) return fs.createReadStream(job.filePath, { start, end })
  await job.ready
  await started
  const { port1, port2 } = new MessageChannelMain()
  let closed = false
  const shut = () => {
    if (closed) return
    closed = true
    try { port1.postMessage({ type: 'stop' }) } catch { /* gone */ }
    try { port1.close() } catch { /* gone */ }
  }
  const stream = new Readable({
    read() { if (!closed) port1.postMessage({ type: 'more' }) },
    destroy(error, callback) { shut(); callback(error) },
  })
  port1.on('message', (e) => {
    const m = e.data
    if (m.type === 'data') stream.push(Buffer.from(m.chunk))
    else if (m.type === 'end') { stream.push(null); shut() }
    else if (m.type === 'error') { stream.destroy(new Error(m.message)) }
  })
  port1.on('close', () => { if (!stream.destroyed && !stream.readableEnded) stream.push(null) })
  port1.start()
  engine.postMessage({ type: 'read', key: job.key, start, end }, [port2])
  return stream
}

export async function stopAll() {
  stopping = true
  await Promise.race([call('stopAll').catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
  try { engine?.kill() } catch { /* already gone */ }
}
