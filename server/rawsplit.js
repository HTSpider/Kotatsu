// Splits downloaded Japanese volumes into chapters, so they read like the English chapters.
// Which chapters a volume holds comes from MangaDex (when it knows), else "the chapters after the last volume's".
// Where each chapter starts is found by comparing the first page of the English chapter with every page of the
// Japanese volume: the drawings are the same, only the words differ, so the right page stands out clearly.
// Saved in user-data\raw-chapters.json: { anilistId: { chapter: { volume, from, to } } } (page numbers from 1).
import { spawn } from 'node:child_process'
import ffmpegStatic from 'ffmpeg-static'
import * as manga from './manga.js'
import * as raws from './raws.js'
import * as anilist from './anilist.js'
import { loadFile, saveFile } from './store.js'
import { note } from './log.js'

const FFMPEG = ffmpegStatic.replace('app.asar', 'app.asar.unpacked')
const W = 24
const H = 32

const saved = loadFile('raw-chapters.json', {})
const save = () => { try { saveFile('raw-chapters.json', saved) } catch { /* next time */ } }
export const splittingNow = new Set() // "anilistId:volume"
const failed = new Set() // "anilistId:volume" that couldn't be split this session (not retried until a new volume arrives)
const progress = new Map() // anilistId -> { total, done, volume, phase: 'pages' | 'chapters', step, steps }
const report = (id, change) => { const p = progress.get(String(id)); if (p) Object.assign(p, change) }

// A tiny grey thumbnail of a picture (a file, or bytes), as numbers scaled so brightness doesn't matter.
function signature(input) {
  return new Promise((resolve) => {
    const fromBytes = Buffer.isBuffer(input)
    const child = spawn(FFMPEG, ['-v', 'error', '-i', fromBytes ? 'pipe:0' : input, '-frames:v', '1',
      '-vf', `scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], { windowsHide: true })
    const chunks = []
    child.stdout.on('data', (d) => chunks.push(d))
    child.on('error', () => resolve(null))
    child.on('close', () => {
      const px = Buffer.concat(chunks)
      if (px.length < W * H) return resolve(null)
      const values = [...px.subarray(0, W * H)]
      const mean = values.reduce((a, b) => a + b, 0) / values.length
      const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length)
      if (sd < 5) return resolve(null) // a blank page
      resolve(values.map((v) => (v - mean) / sd))
    })
    if (fromBytes) {
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    }
  })
}
const likeness = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0) / a.length

async function inBatches(items, size, work) {
  const out = []
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(work))))
  return out
}

// MangaDex's list of which chapters are in which volume: { volume: [chapter numbers] }
const mapCache = new Map()
async function volumeMap(media) {
  if (mapCache.has(media.id)) return mapCache.get(media.id)
  let map = {}
  try {
    const found = await manga.search('mangadex', media.romaji || media.name)
    const pick = found.find((r) => Number(r.anilist) === media.id) || found[0]
    if (pick) {
      const data = await fetch(`https://api.mangadex.org/manga/${pick.id}/aggregate?translatedLanguage[]=en`, { signal: AbortSignal.timeout(15000) }).then((r) => r.json())
      for (const [v, x] of Object.entries(data.volumes || {})) {
        if (v === 'none') continue
        map[v] = Object.keys(x.chapters || {}).map(Number).filter(Number.isFinite).sort((a, b) => a - b)
      }
    }
  } catch { /* carry on without it */ }
  mapCache.set(media.id, map)
  return map
}

export function chaptersOf(anilistId) {
  return saved[anilistId] || {}
}

// A volume that went to the Recycle Bin: its chapters leave the list (they can't be opened any more).
export function forgetVolume(anilistId, volume) {
  const chapters = saved[String(anilistId)]
  if (!chapters) return
  for (const [n, c] of Object.entries(chapters)) if (Number(c.volume) === Number(volume)) delete chapters[n]
  save()
}

// One volume: find where each of its chapters starts.
export async function split(anilistId, volume) {
  const tag = `${anilistId}:${volume}`
  if (splittingNow.has(tag)) return
  splittingNow.add(tag)
  try {
    const media = await anilist.mangaMedia(anilistId)
    const english = await manga.match(media)
    if (!english) throw new Error('no English source to compare with')
    const chapters = await manga.chapters(english)
    const files = await raws.pages(anilistId, volume)
    const map = await volumeMap(media)
    const known = Object.values(saved[anilistId] || {})
    // Candidates: MangaDex's list for this volume, else the chapters after the ones earlier volumes hold.
    let wanted = map[volume]
    if (!wanted?.length) {
      const before = Math.max(0, ...Object.entries(saved[anilistId] || {}).filter(([, c]) => c.volume < volume).map(([n]) => Number(n)),
        ...Object.entries(map).filter(([v]) => Number(v) < volume).flatMap(([, list]) => list))
      wanted = chapters.map((c) => c.number).filter((n) => n > before && Number.isInteger(n)).slice(0, 14)
    }
    const candidates = chapters.filter((c) => wanted.includes(c.number))
    if (!candidates.length) throw new Error('no chapters to look for')
    report(anilistId, { phase: 'pages', step: 0, steps: files.length })
    let looked = 0
    const pageSigs = await inBatches(files, 6, async (f) => {
      const sig = await signature(f)
      report(anilistId, { step: ++looked })
      return sig
    })
    report(anilistId, { phase: 'chapters', step: 0, steps: candidates.length })
    const starts = []
    for (const c of candidates) {
      report(anilistId, { step: candidates.indexOf(c), chapter: c.number })
      const urls = await manga.pages(english.source, c.id).catch(() => [])
      if (!urls.length) continue
      // English scans often add pages the book doesn't have (a blank or credits page, a colour page), so the first few
      // pages are tried until one clearly matches. The chapter then starts that many real pages earlier.
      let found = null
      let realBefore = 0
      for (const url of urls.slice(0, 8)) {
        const { data } = await manga.image(english.source, url).catch(() => ({}))
        const sig = data && (await signature(Buffer.from(data)))
        if (!sig) continue // blank (or unreadable) page: not in the book
        // The best page, and the best one somewhere else: a dark or plain page can look like several pages,
        // so it only counts when it's clearly the best.
        const scored = pageSigs.map((p, i) => (p ? { score: likeness(sig, p), page: i + 1 } : null)).filter(Boolean).sort((a, b) => b.score - a.score)
        const best = scored[0]
        const other = scored.find((s) => Math.abs(s.page - best?.page) > 1)
        if (best && best.score > 0.8 && (!other || best.score - other.score > 0.15)) {
          found = { page: best.page - realBefore, score: best.score }
          break
        }
        realBefore++
      }
      if (found) starts.push({ chapter: c.number, page: Math.max(1, found.page), score: found.score })
      else if (!map[volume]?.length && starts.length) break // past the end of this volume
    }
    starts.sort((a, b) => a.page - b.page || a.chapter - b.chapter)
    // Keep them in order: each chapter starts after the one before, on a later page.
    const clean = []
    for (const s of starts) {
      const last = clean[clean.length - 1]
      if (!last || (s.chapter > last.chapter && s.page > last.page)) clean.push(s)
    }
    if (!clean.length) throw new Error('no chapter starts matched')
    // The volume's first chapter often isn't matched (its opening pages differ between editions). The pages before the
    // second one are it, so it's kept, from the front of the volume.
    const [first, second] = candidates.map((c) => c.number).sort((a, b) => a - b)
    if (clean[0].chapter === second && clean[0].page > 10) clean.unshift({ chapter: first, page: 1 })
    const out = (saved[anilistId] ||= {})
    for (const [n, c] of Object.entries(out)) if (c.volume === volume) delete out[n]
    clean.forEach((s, i) => {
      // Each chapter starts on its own title page (the volume's cover and contents pages are left out).
      out[s.chapter] = { volume, from: s.page, to: i + 1 < clean.length ? clean[i + 1].page - 1 : files.length }
    })
    save()
    note(`split volume ${volume} of ${media.name}: chapters ${clean.map((s) => `${s.chapter}@${s.page}`).join(', ')}`)
  } catch (error) {
    failed.add(tag)
    note(`couldn't split volume ${volume} of manga ${anilistId}: ${error.message}`)
  } finally {
    splittingNow.delete(tag)
  }
}

// Every volume on your PC that hasn't been split yet (in order, so "chapters after the last volume" works).
// One manga at a time, one volume after another, however many times this is asked for (each finished volume asks).
const queues = new Map()
export function splitAll(anilistId) {
  const id = String(anilistId)
  pending.set(id, (pending.get(id) || 0) + 1)
  const run = (queues.get(id) || Promise.resolve()).then(async () => {
    const volumes = Object.keys(raws.downloaded(id)).map(Number).sort((a, b) => a - b)
    const done = new Set(Object.values(saved[id] || {}).map((c) => c.volume))
    const todo = volumes.filter((v) => !done.has(v) && !failed.has(`${id}:${v}`))
    if (!todo.length) return
    progress.set(id, { total: todo.length, done: 0, volume: todo[0], phase: 'pages', step: 0, steps: 0 })
    for (const [i, v] of todo.entries()) {
      report(id, { done: i, volume: v, phase: 'pages', step: 0, steps: 0, chapter: null })
      await split(id, v)
    }
  }).catch(() => {}).finally(() => {
    pending.set(id, pending.get(id) - 1)
    if (!pending.get(id)) progress.delete(id)
  })
  queues.set(id, run)
  return run
}
const pending = new Map() // anilist id -> splitAll runs waiting or going (shown as "Splitting…")

// How far splitting has got, for the progress card on the manga page.
export function status(anilistId) {
  const id = String(anilistId)
  return { busy: busy(id), chapters: Object.keys(saved[id] || {}).length, ...(progress.get(id) || {}) }
}

// Whether there are volumes that still need splitting (failed ones aren't tried again this session).
export function needsSplit(anilistId) {
  const id = String(anilistId)
  const done = new Set(Object.values(saved[id] || {}).map((c) => c.volume))
  return Object.keys(raws.downloaded(id)).map(Number).some((v) => !done.has(v) && !failed.has(`${id}:${v}`))
}

export const busy = (anilistId) => (pending.get(String(anilistId)) || 0) > 0 || [...splittingNow].some((t) => t.startsWith(`${anilistId}:`))

// The pictures of one chapter cut from its volume.
export async function chapterPages(anilistId, chapter) {
  const c = saved[anilistId]?.[chapter]
  if (!c) return null
  const files = await raws.pages(anilistId, c.volume)
  return files.slice(c.from - 1, c.to)
}

// New volumes are split as soon as they finish downloading.
raws.onRegistered((anilistId) => {
  for (const t of [...failed]) if (t.startsWith(`${anilistId}:`)) failed.delete(t) // a new volume: try the others again too
  splitAll(anilistId).catch(() => {})
})
