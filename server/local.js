// Movies and shows already in your Movies & Shows folder that didn't come through Kotatsu (copied in, downloaded elsewhere).
// Each video file's name is read for a title, year and SxxEyy, then matched to Cinemeta so it gets its poster and episodes.
// Kept in user-data\local-library.json: { files: { [path]: { id, type, season, episode, videoId, size } | { unmatched: true } } }
import fs from 'node:fs'
import path from 'node:path'
import { settings, loadFile, saveFile } from './store.js'
import * as media from './media.js'

const VIDEO = /\.(mkv|mp4|avi|m4v|mov|webm)$/i
const SKIP_FOLDER = /^(featurettes?|extras?|bonus|samples?|behind the scenes|deleted scenes|trailers?)$/i
const QUALITY = /\b(2160p|1080p|720p|480p|4k|uhd|blu-?ray|brrip|bdrip|web-?dl|webrip|web|hdtv|dvdrip|x264|x265|h\.?264|h\.?265|hevc|10bit|remux|criterion|rm4k|proper|repack|extended|unrated|imax)\b/i

const saved = loadFile('local-library.json', { files: {} })
let scanning = null
let lastScan = 0

const plain = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/&/g, 'and').replace(/[^a-z0-9]/g, '')

// "The.Silence.Of.The.Lambs.1991.1080p.BluRay" → { title: 'The Silence Of The Lambs', year: 1991 }
// "The Expanse S01E09E10 Leviathan Wakes" → { title: 'The Expanse', season: 1, episode: 9 }
export function readName(fileName) {
  let base = fileName.replace(VIDEO, '').replace(/[._]/g, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim()
  const ep = base.match(/\bS(\d{1,2})\s?E(\d{1,3})/i) || base.match(/\b(\d{1,2})x(\d{2,3})\b/)
  if (ep) {
    const title = base.slice(0, ep.index).replace(/[-–(]\s*$/, '').trim()
    return { title, season: Number(ep[1]), episode: Number(ep[2]) }
  }
  // The last year that isn't the very start of the name ("2001 A Space Odyssey" keeps its 2001).
  let year = null
  for (const m of base.matchAll(/\(?\b(19\d\d|20\d\d)\b\)?/g)) {
    if (m.index > 0) {
      year = Number(m[1])
      base = base.slice(0, m.index)
      break
    }
  }
  const q = base.match(QUALITY)
  if (q && q.index > 0) base = base.slice(0, q.index)
  return { title: base.replace(/[-–(]\s*$/, '').trim(), year }
}

async function match({ title, year, season }) {
  const type = season != null ? 'series' : 'movie'
  const found = await media.catalog(type, { search: title })
  const want = plain(title)
  const yearOf = (m) => Number(String(m.year || '').slice(0, 4)) || null
  const same = found.filter((m) => plain(m.name) === want)
  const pick = (year && same.find((m) => !yearOf(m) || Math.abs(yearOf(m) - year) <= 1)) || (!year && same[0]) || null
  return pick ? { id: pick.id, type } : null
}

function videosIn(folder) {
  const out = []
  const walk = (dir) => {
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_FOLDER.test(e.name)) walk(p)
      } else if (VIDEO.test(e.name) && !/\bsample\b/i.test(e.name)) {
        try {
          const size = fs.statSync(p).size
          if (size > 50 * 1024 * 1024) out.push({ path: p, size })
        } catch { /* gone */ }
      }
    }
  }
  walk(folder)
  return out
}

// Looks through the folder again (new files only; ones already matched or tried are kept).
export function scan({ force = false } = {}) {
  if (scanning) return scanning
  if (!force && Date.now() - lastScan < 10 * 60 * 1000) return Promise.resolve()
  scanning = (async () => {
    const folder = settings.realMoviesFolder || settings.folders?.movies // (test copies download elsewhere but still read your folder)
    const files = folder ? videosIn(folder) : []
    const here = new Set(files.map((f) => f.path))
    let changed = false
    for (const p of Object.keys(saved.files)) {
      if (!here.has(p)) {
        delete saved.files[p]
        changed = true
      }
    }
    const lookups = new Map() // one Cinemeta search per title
    for (const f of files) {
      const known = saved.files[f.path]
      if (known && known.size === f.size) continue
      const name = readName(path.basename(f.path))
      if (!name.title) continue
      const key = JSON.stringify([plain(name.title), name.year, name.season != null])
      if (!lookups.has(key)) lookups.set(key, match(name).catch(() => undefined))
      const found = await lookups.get(key)
      if (found === undefined) continue // Cinemeta didn't answer; try again next scan
      saved.files[f.path] = found
        ? { ...found, size: f.size, season: name.season ?? null, episode: name.episode ?? null,
            videoId: found.type === 'series' ? `${found.id}:${name.season}:${name.episode}` : found.id }
        : { unmatched: true, size: f.size }
      changed = true
    }
    if (changed) saveFile('local-library.json', saved)
    lastScan = Date.now()
  })().finally(() => { scanning = null })
  return scanning
}

const existing = () => Object.entries(saved.files).filter(([p, f]) => !f.unmatched && fs.existsSync(p))

// The file for one movie or episode, if it's in your folder.
export function fileFor(videoId) {
  return existing().find(([, f]) => f.videoId === videoId)?.[0] || null
}

// Which videos of a title are on your PC: [videoId]
export function videosOf(id) {
  return existing().filter(([, f]) => f.id === id).map(([, f]) => f.videoId)
}

// Every file of a title in your folder.
export function filesOf(id) {
  return existing().filter(([, f]) => f.id === id).map(([p]) => p)
}

// One entry per title: [{ id, type }]
export function titles() {
  const seen = new Map()
  for (const [, f] of existing()) if (!seen.has(f.id)) seen.set(f.id, { id: f.id, type: f.type })
  return [...seen.values()]
}
