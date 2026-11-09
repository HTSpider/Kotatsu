// Intros and recaps found by listening (server/introwork.mjs does the work in a worker thread), for any show or anime
// where a neighbouring episode is on your PC, or was (its fingerprint is kept when it goes to the Recycle Bin).
// The episode being watched can be on your PC or streaming.
// Results are kept in user-data\intro-times.json with the file's size, so each episode is only listened to once
// (a different release of it, with its intro somewhere else, is listened to again).
import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { app } from 'electron'
import ffmpegStatic from 'ffmpeg-static'
import { loadFile, saveFile } from './store.js'
import { note } from './log.js'

const FFMPEG = ffmpegStatic.replace('app.asar', 'app.asar.unpacked')
const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'introwork.mjs')
const PRINTS = path.join(app.getPath('userData'), 'prints')
const saved = loadFile('intro-times.json', {}) // "v2:" + episode id -> { parts: [{ type, start, end, detected }], size }
const working = new Map() // episode id -> Promise

// Results from an older way of listening are listened for again (v2: compares with several episodes).
const V = 'v2:'
export function known(id, size) {
  const entry = saved[V + id]
  if (!entry) return null
  if (Array.isArray(entry)) return entry // from before sizes were kept
  return !size || !entry.size || entry.size === size ? entry.parts : null
}
export const busy = (id) => working.has(id)
// Listening that went wrong isn't tried again for ten minutes (the player asks every couple of seconds).
const failedAt = new Map()
export const failed = (id) => Date.now() - (failedAt.get(id) || 0) < 10 * 60 * 1000

// Whether an episode's fingerprint was kept (so it can be compared with even when its file has gone).
const printName = (id) => String(id).replace(/[^\w]/g, '_')
export const hasPrint = (id) => fs.existsSync(path.join(PRINTS, `${printName(id)}.print`)) || fs.existsSync(path.join(PRINTS, `${printName(id)}.start.print`))

function work(data) {
  return new Promise((resolve) => {
    const worker = new Worker(WORKER, { workerData: { ...data, ffmpeg: FFMPEG, store: PRINTS } })
    const timer = setTimeout(() => worker.terminate(), 5 * 60 * 1000)
    worker.once('message', (msg) => { clearTimeout(timer); resolve(msg) })
    worker.once('error', (error) => { clearTimeout(timer); resolve({ error: error.message }) })
    worker.once('exit', () => { clearTimeout(timer); resolve({ error: 'stopped' }) })
  })
}

// id: "tt123:1:5" or "al456:5"; file: this episode (a path, or Kotatsu's link to the video when stream is true);
// size: its file size; others: [{ id, file }] neighbouring episodes (file null when only the fingerprint is left);
// previous: the episode before, the same way (for the recap).
export function detect(id, { file, size, stream, others, previous }) {
  const done = known(id, size)
  if (done) return Promise.resolve(done)
  if (working.has(id)) return working.get(id)
  const job = work({ task: 'listen', self: id, file, stream: Boolean(stream), others, previous }).then((msg) => {
    if (msg.parts) {
      saved[V + id] = { parts: msg.parts, size: size || null }
      try { saveFile('intro-times.json', saved) } catch { /* next time */ }
      note(`listened for the intro of ${id}: ${msg.parts.map((p) => `${p.type} ${Math.round(p.start)}-${Math.round(p.end)}s`).join(', ') || 'none found'}`)
    } else {
      failedAt.set(id, Date.now())
      note(`couldn't listen for the intro of ${id}: ${msg.error}`)
    }
    return msg.parts || []
  }).finally(() => working.delete(id))
  working.set(id, job)
  return job
}

// Before an episode goes to the Recycle Bin: its whole fingerprint is kept (a few KB), so the episodes either side of
// it can still be listened for, and the next one's recap found.
export async function remember(id, file) {
  if (fs.existsSync(path.join(PRINTS, `${printName(id)}.print`))) return
  const msg = await work({ task: 'remember', self: id, file })
  if (msg.error) note(`couldn't keep the fingerprint of ${id}: ${msg.error}`)
}
