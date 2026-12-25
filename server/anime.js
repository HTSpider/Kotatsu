// Anime episodes (titles and pictures from ani.zip), which of them are on your PC, and importing Seanime's matches.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { app } from 'electron'

const LIBRARY_FILE = path.join(app.getPath('userData'), 'anime-library.json')
const SEANIME_DB = path.join(app.getPath('appData'), 'Seanime', 'seanime.db')

// ----- Episode details and the IDs Torrentio needs -----

const zipCache = new Map()
const ZIP_FILE = path.join(app.getPath('userData'), 'anizip-last.json')
let zipSaved = {}
try {
  zipSaved = JSON.parse(fs.readFileSync(ZIP_FILE, 'utf8'))
} catch { /* first time */ }
let zipSaveLater = null

async function fetchZip(anilistId) {
  const response = await fetch(`https://api.ani.zip/mappings?anilist_id=${anilistId}`, { signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw new Error(`ani.zip answered ${response.status}`)
  const data = await response.json()
  const value = { kitsu: data.mappings?.kitsu_id || null, imdb: data.mappings?.imdb_id || null, episodes: data.episodes || {} }
  zipCache.set(anilistId, { at: Date.now(), value })
  zipSaved[anilistId] = { at: Date.now(), value }
  clearTimeout(zipSaveLater)
  zipSaveLater = setTimeout(() => fs.writeFile(ZIP_FILE, JSON.stringify(zipSaved), () => {}), 2000)
  return value
}

// Shown at once when Kotatsu has it from before (fetched fresh in the background after 6 hours).
export async function aniZip(anilistId) {
  const hit = zipCache.get(anilistId) || zipSaved[anilistId]
  if (hit) {
    if (Date.now() - hit.at > 6 * 3600 * 1000 && !zipCache.get(anilistId)?.refreshing) {
      zipCache.set(anilistId, { ...hit, refreshing: true })
      fetchZip(anilistId).catch(() => zipCache.set(anilistId, { ...hit, refreshing: false }))
    }
    return hit.value
  }
  // Episode pictures are a nice extra; carry on without them.
  return fetchZip(anilistId).catch(() => ({ kitsu: null, imdb: null, episodes: {} }))
}

// One entry per episode that has aired, with ani.zip's title and picture when it has them.
export function episodeList(media, zip) {
  const numbered = Object.keys(zip.episodes).filter((k) => /^\d+$/.test(k)).map(Number)
  const count = media.aired || media.episodes || (numbered.length ? Math.max(...numbered) : 0) || (media.format === 'MOVIE' ? 1 : 0)
  const list = []
  for (let n = 1; n <= count; n++) {
    const e = zip.episodes[String(n)] || {}
    list.push({
      episode: n,
      name: e.title?.en || e.title?.['x-jat'] || (media.format === 'MOVIE' ? media.name : `Episode ${n}`),
      japanese: e.title?.ja || '',
      overview: e.overview || e.summary || '',
      thumbnail: e.image || null,
      runtime: e.runtime || e.length || media.duration || null,
      aired: e.airDate || e.airdate || null,
    })
  }
  return list
}

// ----- Your anime files: { files: [{ path, mediaId, episode }] } -----

function loadLibrary() {
  try {
    return JSON.parse(fs.readFileSync(LIBRARY_FILE, 'utf8'))
  } catch {
    return { files: [] }
  }
}
const library = loadLibrary()
const saveLibrary = () => fs.writeFileSync(LIBRARY_FILE, JSON.stringify(library, null, 1))

export function addFile(filePath, mediaId, episode) {
  if (!mediaId || !episode) return
  library.files = library.files.filter((f) => f.path !== filePath)
  library.files.push({ path: filePath, mediaId: Number(mediaId), episode: Number(episode) })
  saveLibrary()
}

// Files still being written by a download (a season pack fills its episodes in bit by bit): told by server.js.
let stillWriting = () => false
export const setStillWriting = (check) => { stillWriting = check }

// Files that still exist and are finished, grouped by AniList ID: { [mediaId]: { [episode]: path } }
export function onDisk() {
  const out = {}
  const recap = (p) => /E\d+\.5\b/i.test(path.basename(p)) // 18.5-style recap episodes share a number with the real one
  for (const f of library.files) {
    if (!fs.existsSync(f.path) || stillWriting(f.path)) continue
    const eps = (out[f.mediaId] ||= {})
    if (eps[f.episode] && recap(f.path) && !recap(eps[f.episode])) continue
    eps[f.episode] = f.path
  }
  return out
}

// Every finished file of one anime (two copies of an episode are both in it).
export const filesOf = (mediaId) => library.files.filter((f) => f.mediaId === Number(mediaId) && fs.existsSync(f.path) && !stillWriting(f.path)).map((f) => f.path)

export const fileFor = (mediaId, episode) => onDisk()[mediaId]?.[episode] || null

// ----- Bringing things over from Seanime -----

export const seanimeFound = () => fs.existsSync(SEANIME_DB)

function readSeanime() {
  // Copied first, so it reads fine even while Seanime is open. Read by a separate process (read-seanime.cjs).
  const copy = path.join(os.tmpdir(), `kotatsu-seanime-${Date.now()}.db`)
  fs.copyFileSync(SEANIME_DB, copy)
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'read-seanime.cjs')
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [script, copy], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 256 * 1024 * 1024, timeout: 60000, windowsHide: true },
      (error, stdout) => {
        fs.rmSync(copy, { force: true })
        if (error) return reject(new Error("Couldn't read Seanime's library."))
        try {
          resolve(JSON.parse(stdout))
        } catch {
          reject(new Error("Couldn't read Seanime's library."))
        }
      })
  })
}

// Brings over the episode files Seanime matched, and optionally its AniList login.
export async function importSeanime(useLogin) {
  const { files, token } = await readSeanime()
  let added = 0
  for (const f of files) {
    if (!f.mediaId || f.ignored || f.metadata?.type !== 'main' || !f.metadata?.episode) continue
    if (!library.files.some((x) => x.path === f.path)) added++
    library.files = library.files.filter((x) => x.path !== f.path)
    library.files.push({ path: f.path, mediaId: f.mediaId, episode: f.metadata.episode })
  }
  await fixSeasonMixUps()
  saveLibrary()
  return { added, total: library.files.length, token: useLogin ? token : null }
}

// ----- Fixing seasons that were matched to the first season -----
// When two files claim the same episode of the same anime and their names say different seasons
// (S01E01 and S03E01), the later season belongs to a sequel: follow AniList's sequel links to find it.

const seasonIn = (filePath) => {
  const name = path.basename(filePath)
  const m = /\bS(\d{1,2})E\d{1,4}\b/i.exec(name) || /\bS(\d{1,2})\s*-\s*\d{1,4}\b/i.exec(name) || /Season\s*(\d{1,2})/i.exec(filePath)
  return m ? Number(m[1]) : null
}

async function sequelOf(id) {
  const response = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: 'query ($id: Int) { Media(id: $id) { relations { edges { relationType node { id type format } } } } }', variables: { id } }),
    signal: AbortSignal.timeout(15000),
  })
  const data = await response.json()
  const edges = data.data?.Media?.relations?.edges || []
  // A full TV season first; a short or a movie only if there's nothing else.
  const sequels = edges.filter((e) => e.relationType === 'SEQUEL' && e.node.type === 'ANIME')
  return (sequels.find((e) => ['TV', 'ONA'].includes(e.node.format)) || sequels[0])?.node.id || null
}

export async function fixSeasonMixUps() {
  const groups = new Map()
  for (const f of library.files) {
    const key = `${f.mediaId}:${f.episode}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(f)
  }
  const moves = new Map() // "mediaId:steps" -> files to move
  for (const files of groups.values()) {
    if (files.length < 2) continue
    const seasons = files.map((f) => seasonIn(f.path))
    if (seasons.some((s) => s === null)) continue
    const first = Math.min(...seasons)
    files.forEach((f, i) => {
      if (seasons[i] === first) return
      const key = `${f.mediaId}:${seasons[i] - first}`
      if (!moves.has(key)) moves.set(key, [])
      moves.get(key).push(f)
    })
  }
  let moved = 0
  for (const [key, files] of moves) {
    const [start, steps] = key.split(':').map(Number)
    let id = start
    try {
      for (let i = 0; i < steps && id; i++) id = await sequelOf(id)
    } catch {
      id = null
    }
    if (!id) continue
    for (const f of files) {
      f.mediaId = id
      moved++
    }
  }
  if (moved) saveLibrary()
  return moved
}
