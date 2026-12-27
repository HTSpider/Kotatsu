// Japanese manga (raws): volumes from Nyaa's "Literature - Raw" section, downloaded with the torrent engine,
// then opened and read in the same reader. Packs come in three shapes:
//   1. one file per volume (zip / cbz / epub / rar)        -> pick volumes one by one
//   2. one big archive holding every volume                -> download it once, Kotatsu takes volumes out one at a time
//   3. one volume as a folder of pictures                  -> download the whole torrent
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { app } from 'electron'
import { unzipSync, Unzip, UnzipInflate } from 'fflate'
import { createExtractorFromData } from 'node-unrar-js'
import * as torrents from './torrents.js'
import { note } from './log.js'

const LIBRARY_FILE = path.join(app.getPath('userData'), 'manga-raws.json')
const OPENED = path.join(app.getPath('userData'), 'raw-pages') // pictures taken out of downloaded volumes
const IMAGE = /\.(jpe?g|png|webp|gif|avif|bmp)$/i
const BOOK = /\.(zip|cbz|epub|rar|cbr)$/i
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}
const library = loadJson(LIBRARY_FILE, {}) // { anilistId: { volume: file or folder } }
const saveLibrary = () => fs.writeFileSync(LIBRARY_FILE, JSON.stringify(library, null, 1))

// ----- Reading volume numbers out of names -----

const plain = (name) => path.basename(String(name)).normalize('NFKC').replace(BOOK, '')

// 第05巻, 05巻, (12), v05, vol.05, 巻05, or a lone number.
export function volumeOf(name) {
  const base = plain(name)
  if (rangeOf(base)) return null
  const m = /第\s*0*(\d{1,3})\s*巻/.exec(base) || /0*(\d{1,3})\s*巻/.exec(base) || /[(（]\s*0*(\d{1,3})\s*[)）]/.exec(base) ||
    /(?<![a-z])v(?:ol)?\.?\s*0*(\d{1,3})(?!\d)/i.exec(base) || /巻\s*0*(\d{1,3})/.exec(base) || /(?:^|[\s_\-\[])0*(\d{1,3})(?=[\s_\-\]]|$)/.exec(base)
  return m ? Number(m[1]) : null
}

// "第01-15巻", "v01-14", "vol 01-15", "1-17巻": several volumes in one.
export function rangeOf(name) {
  const base = plain(name)
  const m = /0*(\d{1,3})\s*[-‐‑–~～]\s*0*(\d{1,3})\s*巻/.exec(base) || /(?<![a-z])v(?:ol)?\.?\s*0*(\d{1,3})\D{0,2}[-‐‑–~～]\s*0*(\d{1,3})(?!\d)/i.exec(base)
  return m && Number(m[2]) > Number(m[1]) ? [Number(m[1]), Number(m[2])] : null
}

// ----- Finding packs on Nyaa -----

// Nyaa's torrents announce to its own tracker first; without it a pack finds only a few people to get it from.
const NYAA_TRACKERS = ['http://nyaa.tracker.wf:7777/announce', 'udp://tracker.opentrackr.org:1337/announce', 'udp://open.stealth.si:80/announce', 'udp://exodus.desync.com:6969/announce']

const cache = new Map()
export async function search(media) {
  const queries = [...new Set([media.native, media.romaji, media.english].filter(Boolean))]
  const seen = new Map()
  for (const q of queries) {
    const url = `https://nyaa.si/?page=rss&c=3_3&f=0&q=${encodeURIComponent(q)}`
    let xml = cache.get(url)
    if (!xml || Date.now() - xml.at > 15 * 60 * 1000) {
      xml = { at: Date.now(), text: await fetch(url, { signal: AbortSignal.timeout(20000) }).then((r) => r.text()) }
      cache.set(url, xml)
    }
    for (const [, item] of xml.text.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const pick = (tag) => (new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(item) || [])[1] || ''
      const infoHash = pick('nyaa:infoHash').toLowerCase()
      if (!/^[0-9a-f]{40}$/.test(infoHash) || seen.has(infoHash)) continue
      const title = pick('title').replace(/&amp;/g, '&')
      seen.set(infoHash, { infoHash, title, seeders: Number(pick('nyaa:seeders')) || 0, size: pick('nyaa:size'), range: rangeOf(title), volume: volumeOf(title) })
    }
    if (seen.size >= 8) break
  }
  return [...seen.values()].filter((p) => p.seeders > 0).sort((a, b) => b.seeders - a.seeders).slice(0, 20)
}

// What a pack holds: { volumes: [{ volume, idx, size }], bundle: { idx, size, range } | null }
export async function contents(infoHash, packTitle = '') {
  const files = await torrents.filesIn(infoHash, NYAA_TRACKERS, 'manga')
  const books = files.filter((f) => BOOK.test(f.name))
  const total = files.reduce((n, f) => n + f.length, 0)
  if (books.length > 1) {
    const out = new Map()
    for (const f of books) {
      const n = volumeOf(f.name)
      if (n !== null && !out.has(n)) out.set(n, { volume: n, idx: f.idx, size: f.length })
    }
    return { volumes: [...out.values()].sort((a, b) => a.volume - b.volume), bundle: null }
  }
  if (books.length === 1) {
    const range = rangeOf(books[0].name) || rangeOf(packTitle)
    if (range) return { volumes: [], bundle: { idx: books[0].idx, size: books[0].length, range } }
    const n = volumeOf(books[0].name) ?? volumeOf(packTitle)
    return { volumes: n === null ? [] : [{ volume: n, idx: books[0].idx, size: books[0].length }], bundle: null }
  }
  // Pictures in folders: one folder is one volume.
  const folders = [...new Set(files.filter((f) => IMAGE.test(f.name)).map((f) => path.dirname(f.path)))]
  if (folders.length === 1) {
    const n = volumeOf(path.basename(folders[0])) ?? volumeOf(packTitle)
    return { volumes: n === null ? [] : [{ volume: n, idx: 'all', size: total }], bundle: null }
  }
  if (folders.length > 1) return { volumes: [], bundle: { idx: 'all', size: total, range: rangeOf(packTitle) } }
  return { volumes: [], bundle: null }
}

export function download(media, infoHash, item) {
  const meta = { id: `mgj${media.id}`, anilistId: media.id, name: media.name, poster: media.poster, japanese: true }
  return torrents.open({
    infoHash, fileIdx: item.idx, trackers: NYAA_TRACKERS, title: media.name, kind: 'manga', mode: 'download',
    meta: item.bundle ? { ...meta, type: 'manga-raw-bundle', range: item.range || null } : { ...meta, type: 'manga-raw', volume: item.volume },
  })
}

// ----- After a download finishes -----

const registered = []
export const onRegistered = (fn) => registered.push(fn)
const register = (anilistId, volume, place) => {
  ;(library[anilistId] ||= {})[volume] = place
  saveLibrary()
  for (const fn of registered) setTimeout(() => fn(String(anilistId), Number(volume)), 1000)
}
export const splitting = new Set() // anilist ids whose all-in-one archive is being split up

torrents.whenFinished.push((job) => {
  if (job.meta?.type === 'manga-raw') register(job.meta.anilistId, job.meta.volume, job.filePath)
  if (job.meta?.type === 'manga-raw-bundle') {
    openBundle(job)
  }
})

const openBundle = (job) => {
  const id = String(job.meta.anilistId)
  if (splitting.has(id)) return
  splitting.add(id)
  split(job).catch((error) => note(`couldn't open the all-in-one download of manga ${id}: ${error.message}`)).finally(() => splitting.delete(id))
}

// A rar's volumes come out one at a time, as you ask for them: every volume at once is slow and takes the space twice.
const BUNDLES_FILE = path.join(app.getPath('userData'), 'manga-bundles.json')
const bundles = loadJson(BUNDLES_FILE, {}) // anilist id -> { file, volumes: { volume: its place inside }, last: the last one taken out }

const unpack = (options) => new Promise((resolve, reject) => {
  const worker = new Worker(new URL('./raw-unpack.js', import.meta.url), { workerData: options })
  worker.once('message', resolve)
  worker.once('error', reject)
  worker.once('exit', () => reject(new Error('It stopped before it finished.')))
})

// Where each volume is, from the names in an archive: a folder of pictures, or a file of its own. With several versions of
// one: black and white first (the printed book, and what chapters are matched with), then one page to a picture, then the
// biggest pictures. Books about the manga are numbered from 1 too, so they're left out.
export function volumesInside(files) {
  const places = new Map()
  const pages = new Map()
  for (const f of files) {
    const place = IMAGE.test(f.name) ? path.posix.dirname(f.name) : BOOK.test(f.name) ? f.name : null
    if (!place || /starter.?book|fan.?book|guide.?book|art.?book|ファンブック|ガイドブック|画集|小説/i.test(path.posix.basename(place))) continue
    places.set(place, (places.get(place) || 0) + f.size)
    pages.set(place, (pages.get(place) || 0) + 1)
  }
  const best = {}
  for (const [place, size] of places) {
    const n = volumeOf(path.posix.basename(place))
    if (n === null) continue
    const it = { place, size, spreads: pages.get(place) > 1 && pages.get(place) < 130, color: /colou?r|カラー/i.test(path.posix.basename(place).replace(/\+colou?r/gi, '')) }
    const other = best[n]
    if (!other || (it.color !== other.color ? other.color : it.spreads !== other.spreads ? other.spreads : it.size > other.size)) best[n] = it
  }
  return Object.fromEntries(Object.entries(best).map(([n, it]) => [n, it.place]))
}

// The volume to take out next, or null when there's none left (or the download has gone).
export function nextInBundle(anilistId) {
  const b = bundles[anilistId]
  if (!b || !fs.existsSync(b.file)) return null
  return Object.keys(b.volumes).map(Number).sort((x, y) => x - y).find((n) => n > (b.last ?? -1) && !library[anilistId]?.[n]) ?? null
}

async function takeNext(anilistId) {
  const n = nextInBundle(anilistId)
  if (n === null) return
  const b = bundles[anilistId]
  const out = path.join(OPENED, `bundle-${hash(b.file)}`)
  if (!(await unpack({ file: b.file, out, inside: b.volumes[n] }))) throw new Error(`volume ${n} has no pages`)
  b.last = n
  fs.writeFileSync(BUNDLES_FILE, JSON.stringify(bundles, null, 1))
  register(anilistId, n, path.join(out, b.volumes[n]))
}

export async function addNext(anilistId) {
  const id = String(anilistId)
  if (splitting.has(id)) return
  splitting.add(id)
  await takeNext(id).finally(() => splitting.delete(id))
}

// A download that finished but was never opened (Kotatsu closed first) is opened when Kotatsu starts.
setTimeout(() => {
  for (const job of torrents.list()) {
    const id = String(job.meta?.anilistId)
    if (job.meta?.type !== 'manga-raw-bundle' || !job.done || !job.filePath || bundles[id] || Object.keys(library[id] || {}).length || !fs.existsSync(job.filePath)) continue
    openBundle(job)
  }
}, 4000).unref?.()

// Takes an all-in-one download apart and finds each volume inside (nested archives, or folders of pictures).
async function split(job) {
  let root = job.filePath
  if (/\.(rar|cbr)$/i.test(root)) {
    const volumes = volumesInside(await unpack({ file: root }))
    if (Object.keys(volumes).length) {
      bundles[job.meta.anilistId] = { file: root, volumes }
      return takeNext(String(job.meta.anilistId))
    }
  }
  if (fs.statSync(root).isFile()) {
    const out = path.join(OPENED, `bundle-${hash(root)}`)
    await extractAll(root, out)
    root = out
  }
  const found = new Map()
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => natural(a.name, b.name))
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isFile() && BOOK.test(e.name)) {
        const n = volumeOf(e.name)
        if (n !== null && !found.has(n)) found.set(n, p)
      } else if (e.isDirectory()) {
        const hasPictures = fs.readdirSync(p).some((f) => IMAGE.test(f))
        const n = volumeOf(e.name)
        if (hasPictures && n !== null && !found.has(n)) found.set(n, p)
        else walk(p)
      }
    }
  }
  walk(root)
  for (const [n, place] of found) register(job.meta.anilistId, n, place)
}

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16)

async function extractAll(file, out) {
  fs.mkdirSync(out, { recursive: true })
  if (/\.(rar|cbr)$/i.test(file)) {
    await unpack({ file, out, inside: '' })
    return
  }
  // Big zips are read in pieces, so they never need to fit in memory.
  await new Promise((resolve, reject) => {
    const unzip = new Unzip()
    unzip.register(UnzipInflate)
    unzip.onfile = (entry) => {
      if (entry.name.endsWith('/')) return
      const target = path.join(out, entry.name)
      if (!target.startsWith(out)) return // a bad name trying to escape the folder
      fs.mkdirSync(path.dirname(target), { recursive: true })
      const fd = fs.openSync(target, 'w')
      entry.ondata = (error, data, final) => {
        if (error) return reject(error)
        fs.writeSync(fd, data)
        if (final) fs.closeSync(fd)
      }
      entry.start()
    }
    const stream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 })
    stream.on('data', (chunk) => unzip.push(new Uint8Array(chunk)))
    stream.on('end', () => { unzip.push(new Uint8Array(0), true); resolve() })
    stream.on('error', reject)
  })
}

// A volume taken off your shelf (after it went to the Recycle Bin). Returns where it was.
export function forget(anilistId, volume) {
  const place = library[anilistId]?.[volume]
  if (!place) return null
  delete library[anilistId][volume]
  saveLibrary()
  // Kotatsu's copy of its pictures goes a minute later (the page you're on is still showing them); if Kotatsu closes
  // before then, tidy() takes it next time.
  setTimeout(() => fs.rm(path.join(OPENED, hash(place)), { recursive: true, force: true }, () => {}), 60000)
  return place
}

// Where an all-in-one download's volumes are: the folder Kotatsu unpacked it into, or the download itself (a folder).
export function bundleRoot(file) {
  const unpacked = path.join(OPENED, `bundle-${hash(file)}`)
  return fs.existsSync(unpacked) ? unpacked : file
}

// Pictures taken out of volumes that are no longer on your shelf (read and sent to the Recycle Bin). Only those:
// unpacked all-in-one downloads are never touched here, since volumes live inside them.
function tidy() {
  if (!fs.existsSync(LIBRARY_FILE)) return
  const shelf = new Set(Object.values(library).flatMap((v) => Object.values(v)).map((place) => hash(place)))
  let names = []
  try { names = fs.readdirSync(OPENED) } catch { return }
  for (const name of names) {
    if (name.startsWith('bundle-') || shelf.has(name) || !/^[0-9a-f]{16}$/.test(name)) continue
    fs.rm(path.join(OPENED, name), { recursive: true, force: true }, () => {})
  }
}
setTimeout(tidy, 30000).unref?.()

export function downloaded(anilistId) {
  const out = {}
  for (const [n, place] of Object.entries(library[anilistId] || {})) if (fs.existsSync(place)) out[n] = place
  return out
}

export const shelfIds = () => Object.keys(library).filter((id) => Object.keys(downloaded(id)).length)

// ----- Opening a volume -----

function picturesIn(dir) {
  const out = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (IMAGE.test(e.name) && fs.statSync(p).size > 8 * 1024) out.push(p) // leaves out tiny thumbnails
    }
  }
  walk(dir)
  return out.sort(natural)
}

// One volume's archive -> its pictures in reading order, written into a folder of their own.
async function extractVolume(file, folder) {
  const data = fs.readFileSync(file)
  const pictures = []
  if (/\.(rar|cbr)$/i.test(file)) {
    const extractor = await createExtractorFromData({ data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) })
    for (const f of extractor.extract({ files: (h) => IMAGE.test(h.name) && !h.flags.directory }).files) {
      if (f.extraction) pictures.push({ name: f.fileHeader.name, bytes: f.extraction })
    }
    pictures.sort((a, b) => natural(a.name, b.name))
  } else {
    const all = unzipSync(new Uint8Array(data), { filter: (f) => IMAGE.test(f.name) || /\.opf$/i.test(f.name) })
    for (const [name, bytes] of Object.entries(all)) if (IMAGE.test(name)) pictures.push({ name, bytes })
    pictures.sort((a, b) => natural(a.name, b.name))
    // An epub lists its pages in reading order in its .opf; use that when there is one.
    const opfName = Object.keys(all).find((n) => /\.opf$/i.test(n))
    if (opfName) {
      const opf = Buffer.from(all[opfName]).toString('utf8')
      const order = [...opf.matchAll(/<item[^>]+href="([^"]+)"[^>]+media-type="image\/[^"]+"/g)]
        .map((m) => path.posix.normalize(path.posix.join(path.posix.dirname(opfName), decodeURIComponent(m[1]))))
      if (order.length) {
        const rank = new Map(order.map((n, i) => [n, i]))
        pictures.sort((a, b) => (rank.get(a.name) ?? 1e9) - (rank.get(b.name) ?? 1e9))
      }
    }
  }
  const pages = pictures.filter((p) => p.bytes.length > 8 * 1024)
  if (!pages.length) throw new Error('No pages found in this volume.')
  fs.mkdirSync(folder, { recursive: true })
  pages.forEach((p, i) => fs.writeFileSync(path.join(folder, `${String(i + 1).padStart(4, '0')}${path.extname(p.name).toLowerCase()}`), p.bytes))
}

const opening = new Map()
export async function pages(anilistId, volume) {
  const place = downloaded(anilistId)[volume]
  if (!place) throw new Error("That volume isn't on your PC.")
  if (fs.statSync(place).isDirectory()) return picturesIn(place)
  const folder = path.join(OPENED, hash(place))
  if (!fs.existsSync(path.join(folder, '.done'))) {
    if (!opening.has(folder)) {
      opening.set(folder, extractVolume(place, folder).then(() => fs.writeFileSync(path.join(folder, '.done'), '')).finally(() => opening.delete(folder)))
    }
    await opening.get(folder)
  }
  return picturesIn(folder)
}

// Pictures Kotatsu may hand to the reader: the ones it opened, and the volume folders on your shelf.
export function isPageFile(file) {
  const full = path.resolve(file)
  if (full.startsWith(path.resolve(OPENED) + path.sep)) return true
  return Object.values(library).flatMap((v) => Object.values(v)).some((place) => full.startsWith(path.resolve(place) + path.sep))
}
